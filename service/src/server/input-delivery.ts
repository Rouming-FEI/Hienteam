import { execFile } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import type { WebSocket } from "ws";
import type { ClientMessage, SendMessage } from "../../../shared/protocol/client";
import type { Admission, MessageReceipt, ServerMessage } from "../../../shared/protocol/server";
import type { Workspace } from "../workspace/workspace";

const execFileAsync = promisify(execFile);
const MAX_PENDING = 128;
const MAX_RECEIPTS = 2048;

type Input = Extract<
  ClientMessage,
  { type: "send_message" | "lookup_message" | "forward_message" }
>;
type Image = NonNullable<SendMessage["images"]>[number] & { path: string };

export interface InputHost {
  workspaces: ReadonlyMap<string, Workspace>;
  uploadsDir: string;
  remoteUploads(): string | undefined;
  ensureLoaded(workspace: Workspace, notify?: boolean): boolean;
  persist(id: string): void;
  reply(ws: WebSocket, msg: ServerMessage): void;
}

export class InputDelivery {
  private readonly pending = new Map<string, Set<WebSocket>>();
  private readonly recent = new Map<string, MessageReceipt>();
  private readonly order = new Map<string, Promise<void>>();
  private waiting = 0;

  constructor(private readonly host: InputHost) {}

  disconnect(ws: WebSocket) {
    for (const clients of this.pending.values()) clients.delete(ws);
  }

  submit(ws: WebSocket, input: Input) {
    const { host } = this;
    const { workspaceId } = input;
    const clientMessageId = input.type === "forward_message" ? undefined : input.clientMessageId;
    const key = clientMessageId && JSON.stringify([workspaceId, clientMessageId]);
    if (key) {
      const previous = this.recent.get(key);
      if (previous) return host.reply(ws, previous);
      const listeners = this.pending.get(key);
      if (listeners) {
        listeners.add(ws);
        return;
      }
      this.pending.set(key, new Set([ws]));
    }
    let settled = false;
    const finish = (result: Admission) => {
      if (settled) return;
      settled = true;
      if (!key || !clientMessageId) {
        if (result.status === "rejected") host.reply(ws, { type: "error", message: result.reason });
        return;
      }
      const listeners = this.pending.get(key);
      if (!listeners) return;
      this.pending.delete(key);
      const receipt: MessageReceipt = {
        type: "message_receipt",
        workspaceId,
        clientMessageId,
        ...result,
      };
      if (this.recent.size >= MAX_RECEIPTS) this.recent.delete(this.recent.keys().next().value!);
      this.recent.set(key, receipt);
      for (const listener of listeners) host.reply(listener, receipt);
    };
    const reject = (error: unknown) => {
      finish({
        status: "rejected",
        reason: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      if (clientMessageId) {
        const workspace = host.workspaces.get(workspaceId);
        if (!workspace) return reject("Workspace not found");
        if (!host.ensureLoaded(workspace, false)) return reject("Workspace history unavailable");
        const messageId = workspace.findInput(clientMessageId);
        if (messageId) return finish({ status: "accepted", messageId });
      }
    } catch (error) {
      return reject(error);
    }
    if (input.type === "lookup_message")
      return reject("Message not found. Check the conversation before resending.");
    if (this.waiting >= MAX_PENDING || this.pending.size > MAX_PENDING)
      return reject("Too many pending messages");

    const images =
      input.type === "send_message" && input.images?.length
        ? input.images.map((img) => ({
            ...img,
            path: path.join(host.uploadsDir, path.basename(img.url)),
          }))
        : undefined;
    const post = () => {
      const workspace = host.workspaces.get(workspaceId);
      if (!workspace) return reject("Workspace not found");
      if (!host.ensureLoaded(workspace, false)) {
        return reject("Workspace history unavailable");
      }
      const turn =
        input.type === "forward_message"
          ? workspace.forwardMessage(input.messageId, input.targetAgentId)
          : workspace.sendMessage(
              input.content,
              input.target,
              images,
              input.quote,
              clientMessageId
                ? {
                    clientMessageId,
                    accepted: (messageId) => {
                      finish({ status: "accepted", messageId });
                      host.persist(workspaceId);
                    },
                  }
                : undefined,
            );
      void turn.catch(reject).then(() => host.persist(workspaceId));
    };

    // Only downloads and admission are ordered. A running turn must not block queueing.
    const prior = this.order.get(workspaceId);
    const missing = images?.filter((img) => !fs.existsSync(img.path));
    if (!prior && !missing?.length) {
      try {
        post();
      } catch (error) {
        reject(error);
      }
      return;
    }
    this.waiting++;
    const next = (prior ?? Promise.resolve()).then(async () => {
      try {
        if (missing?.length) await this.fetchImages(missing);
        post();
      } catch (error) {
        reject(error);
      } finally {
        this.waiting--;
        if (this.order.get(workspaceId) === next) this.order.delete(workspaceId);
      }
    });
    this.order.set(workspaceId, next);
  }

  private async fetchImages(images: Image[]) {
    const base = this.host.remoteUploads();
    if (!base) throw new Error("Attachment not found");
    await Promise.all(
      images.map(async (img) => {
        const filename = path.basename(img.path);
        if (!/^[\w.-]+$/.test(filename) || fs.existsSync(img.path)) return;
        const partial = path.join(this.host.uploadsDir, `.partial-${randomUUID()}`);
        try {
          await execFileAsync(
            "curl",
            [
              "-sfL",
              "--connect-timeout",
              "10",
              "--max-time",
              "30",
              "-o",
              partial,
              `${base}/${filename}`,
            ],
            { timeout: 35000 },
          );
          fs.renameSync(partial, img.path);
        } catch (error) {
          console.error(`[fetchRemoteImages] failed to download ${filename}:`, error);
          fs.rmSync(partial, { force: true });
        }
      }),
    );
    if (images.some((img) => !fs.existsSync(img.path)))
      throw new Error("Attachment could not be downloaded");
  }
}
