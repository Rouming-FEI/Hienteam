import type { RawData, WebSocket } from "ws";
import { clientMessage, receiptKey, type ClientMessage } from "../../../shared/protocol/client";
import type { ServerMessage } from "../../../shared/protocol/server";
import type { SearchHit } from "../../../shared/protocol/messages";
import type { ProjectManager } from "../project/manager";
import { completeDirs } from "../repo/dirs";
import type { StreamEvent } from "../session/claude";
import { summarizeMessages } from "../workspace/summary";
import type { Workspace } from "../workspace/workspace";
import { InputDelivery, type InputHost } from "./input-delivery";

const DEMO_MESSAGES: Partial<Record<ClientMessage["type"], true>> = {
  view_workspace: true,
  load_messages: true,
  load_message_details: true,
  load_subagent_events: true,
  mark_seen: true,
  send_message: true,
  lookup_message: true,
  cancel_queued: true,
  interrupt: true,
  search: true,
  ping: true,
};

type Command<T extends ClientMessage["type"]> = Extract<ClientMessage, { type: T }>;
interface SocketHost extends InputHost {
  demo?: boolean;
  projects: Pick<ProjectManager, "rename" | "delete" | "setArchived" | "setReporting" | "get">;
  broadcast(msg: ServerMessage): void;
  viewWorkspace(ws: WebSocket, id: string | null, refresh?: boolean): void;
  createWorkspace(ws: WebSocket, msg: Command<"create_workspace">): void;
  createProject(ws: WebSocket, msg: Command<"create_project">): void;
  deleteWorkspace(id: string): void;
  archiveWorkspace(id: string): void;
  unarchive(workspace: Workspace): boolean;
  addAgent(ws: WebSocket, msg: Command<"add_agent">): void;
  removeAgent(id: string, agentId: string): void;
  abortAgent(id: string, agentId?: string): void;
  setDefaultAccount(ws: WebSocket, account: string | null): void;
  search(query: string, filters?: Command<"search">["filters"]): Promise<SearchHit[]>;
  restartServer(): void;
}

export function stripEventsInnerEvents(events: StreamEvent[]): StreamEvent[] {
  return events.map((e) => {
    if (!e.subagent?.events?.length) return e;
    return {
      ...e,
      subagent: { ...e.subagent, eventCount: e.subagent.events.length, events: undefined },
    };
  });
}

export class SocketRouter {
  readonly inputs: InputDelivery;

  constructor(private readonly host: SocketHost) {
    this.inputs = new InputDelivery(host);
  }

  receive(ws: WebSocket, raw: RawData) {
    const { host } = this;
    let value: unknown;
    try {
      const buf = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw);
      value = JSON.parse(buf.toString());
    } catch {
      host.reply(ws, { type: "error", message: "Invalid message: expected JSON" });
      return;
    }
    const parsed = clientMessage.safeParse(value);
    if (!parsed.success) {
      const key = receiptKey.safeParse(value);
      const reason = `Invalid message: ${parsed.error.issues[0].message}`;
      if (key.success) {
        const { workspaceId, clientMessageId } = key.data;
        host.reply(ws, {
          type: "message_receipt",
          status: "rejected",
          workspaceId,
          clientMessageId,
          reason,
        });
      } else host.reply(ws, { type: "error", message: reason });
      return;
    }
    const msg = parsed.data;
    if (
      host.demo &&
      (!DEMO_MESSAGES[msg.type] || (msg.type === "send_message" && msg.images?.length))
    ) {
      const reason = "本地演示仅支持浏览项目和文字会话。";
      if (msg.type === "send_message" && msg.clientMessageId) {
        host.reply(ws, {
          type: "message_receipt",
          status: "rejected",
          workspaceId: msg.workspaceId,
          clientMessageId: msg.clientMessageId,
          reason,
        });
      } else host.reply(ws, { type: "error", message: reason });
      return;
    }
    try {
      this.handleMessage(ws, msg);
    } catch (error) {
      host.reply(ws, {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private handleMessage(ws: WebSocket, msg: ClientMessage): void {
    const h = this.host;
    switch (msg.type) {
      case "view_workspace":
        return h.viewWorkspace(ws, msg.workspaceId, msg.refresh);
      case "load_messages": {
        const w = h.workspaces.get(msg.workspaceId);
        if (!w || !h.ensureLoaded(w)) return;
        const page = w.historyPage(msg.before ?? Infinity, Math.min(msg.limit ?? 50, 200));
        return h.reply(ws, {
          type: "workspace_messages",
          workspaceId: w.id,
          ...page,
          messages: summarizeMessages(page.messages),
          before: msg.before ?? null,
        });
      }
      case "load_message_details":
      case "load_subagent_events": {
        const w = h.workspaces.get(msg.workspaceId);
        if (!w || !h.ensureLoaded(w)) return;
        const message = w.getMessages().find((m) => m.id === msg.messageId);
        if (msg.type === "load_message_details") {
          if (!message) return;
          return h.reply(ws, {
            type: "message_details",
            workspaceId: w.id,
            messageId: message.id,
            events: stripEventsInnerEvents(message.events ?? []),
          });
        }
        const ev = message?.events?.find((e) => e.subagent?.taskId === msg.taskId);
        return h.reply(ws, {
          type: "subagent_events",
          workspaceId: w.id,
          messageId: msg.messageId,
          taskId: msg.taskId,
          events: ev?.subagent?.events ?? [],
        });
      }
      case "create_workspace":
        return h.createWorkspace(ws, msg);
      case "create_project":
        return h.createProject(ws, msg);
      case "rename_project":
        h.projects.rename(msg.projectId, msg.name);
        return;
      case "delete_project":
        h.projects.delete(msg.projectId);
        return;
      case "list_dirs":
        return h.reply(ws, { type: "dirs", prefix: msg.prefix, dirs: completeDirs(msg.prefix) });
      case "search": {
        const { query, filters, requestId } = msg;
        void h
          .search(query, filters)
          .catch((error: unknown) => {
            console.error("[search]", error);
            return [];
          })
          .then((hits) => h.reply(ws, { type: "search_results", query, requestId, hits }));
        return;
      }
      case "delete_workspace":
        return h.deleteWorkspace(msg.workspaceId);
      case "add_agent":
        return h.addAgent(ws, msg);
      case "remove_agent":
        return h.removeAgent(msg.workspaceId, msg.agentId);
      case "send_message":
      case "lookup_message":
      case "forward_message":
        return this.inputs.submit(ws, msg);
      case "abort":
        return h.abortAgent(msg.workspaceId, msg.agentId);
      case "interrupt": {
        const w = h.workspaces.get(msg.workspaceId);
        if (!w) return;
        void (msg.agentId ? w.interruptAgent(msg.agentId) : w.interruptAll()).catch(
          (error: unknown) =>
            h.reply(ws, {
              type: "error",
              message: `Stop failed: ${error instanceof Error ? error.message : String(error)}`,
            }),
        );
        return;
      }
      case "cancel_wakeup": {
        const w = h.workspaces.get(msg.workspaceId);
        const refused = w ? w.cancelWake(msg.agentId) : "No wake-up to cancel";
        if (refused) h.reply(ws, { type: "error", message: refused });
        return;
      }
      case "mark_seen": {
        const w = h.workspaces.get(msg.workspaceId);
        if (!w) return;
        if (w.unseen) {
          w.unseen = 0;
          h.persist(w.id);
        }
        return h.broadcast({ type: "workspace_seen", workspaceId: w.id });
      }
      case "set_default_account":
        return h.setDefaultAccount(ws, msg.account);
      case "archive_workspace":
        return h.archiveWorkspace(msg.workspaceId);
      case "unarchive_workspace": {
        const w = h.workspaces.get(msg.workspaceId);
        if (w) h.unarchive(w);
        return;
      }
      case "purge_archived": {
        for (const w of [...h.workspaces.values()]) {
          if (!w.isArchived) continue;
          const link = w.projectLink && h.projects.get(w.projectLink.projectId) && w.projectLink;
          if (msg.projectId === null && link) continue;
          if (msg.projectId && link?.projectId !== msg.projectId) continue;
          if (link?.role !== "lead") h.deleteWorkspace(w.id);
        }
        return;
      }
      case "archive_project":
        h.projects.setArchived(msg.projectId, msg.archived !== false);
        return;
      case "set_reporting":
        h.projects.setReporting(msg.workspaceId, msg.reports);
        return;
      case "cancel_queued": {
        const w = h.workspaces.get(msg.workspaceId);
        if (w && h.ensureLoaded(w) && w.cancelQueued(msg.messageId)) {
          h.persist(w.id);
          h.broadcast({ type: "message_removed", workspaceId: w.id, messageId: msg.messageId });
        }
        return;
      }
      case "debug_rate_limit": {
        if (process.env.AGENT_TEAM_DEBUG !== "1") return;
        h.workspaces.get(msg.workspaceId)?.agents.get(msg.agentId)?.session.simulateRateLimit?.({
          rateLimitType: msg.rateLimitType,
          resetsAt: msg.resetsAt,
        });
        return;
      }
      case "cancel_subagent": {
        const w = h.workspaces.get(msg.workspaceId);
        if (!w) throw new Error("Workspace not found");
        w.cancelSubagent(msg.agentId, msg.taskId);
        return;
      }
      case "clear_context": {
        const w = h.workspaces.get(msg.workspaceId);
        if (w) {
          w.clearContext(msg.agentId);
          h.persist(w.id);
        }
        return;
      }
      case "restart_server":
        return h.restartServer();
      case "ping":
        return h.reply(ws, { type: "pong" });
      default:
        return msg satisfies never;
    }
  }
}
