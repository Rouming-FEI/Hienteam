import * as path from "node:path";
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  memoryCategories,
  type MemoryItem,
  type CollaborationResult,
} from "../../../shared/collaboration";
import type { Workspace } from "../workspace/workspace";
import type { BoardRegistry } from "./board-registry";
import type { ProjectSessions } from "./project-sessions";
import type { PanelToolset } from "./tools";
import type { ProjectStore } from "./store";
import { requireProject } from "./project-host";
import { awaitsUser } from "./worker-scheduler";
import { save, type Activity } from "./activity";
import { confirmation } from "./operator";
import type { Delivery } from "./delivery";
import type { ProjectQuality } from "./quality";
import { overview, livePatch, previewMerge } from "../repo/collaboration";

const key = z.string().min(1);
const text = z.string().trim().min(1).max(1500);
export const collaborationOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("memory") }),
  z.object({
    op: z.literal("saveMemory"),
    id: key.optional(),
    version: key.optional(),
    category: z.enum(memoryCategories),
    title: z.string().trim().min(1).max(80),
    body: text,
    pinned: z.boolean(),
  }),
  z.object({ op: z.literal("deleteMemory"), id: key, version: key }),
  z.object({ op: z.literal("timeline") }),
  z.object({ op: z.literal("metrics") }),
  z.object({ op: z.literal("git") }),
  z.object({ op: z.literal("diff"), key }),
  z.object({ op: z.literal("preview"), key }),
  z.object({ op: z.literal("releases") }).strict(),
  z.object({ op: z.literal("verifyRelease"), area: key, version: key }).strict(),
  z.object({ op: z.literal("deliverRelease"), area: key, version: key }).strict(),
  z.object({ op: z.literal("stopRelease"), area: key, runId: key }).strict(),
  z.object({ op: z.literal("recyclePreview"), key }).strict(),
  z.object({ op: z.literal("recycle"), key, version: key.optional() }).strict(),
  z.object({ op: z.literal("merge"), key, version: key }),
  z.object({ op: z.literal("notify"), sessionId: key, text }),
]);
export type CollaborationOp = z.infer<typeof collaborationOp>;
export const collaborationRequest = z
  .object({ action: z.literal("collaboration"), projectId: key, request: collaborationOp })
  .strict();

export class Collaboration {
  constructor(
    private store: ProjectStore,
    private registry: BoardRegistry,
    private sessions: ProjectSessions,
    private activity: Activity,
    private delivery: Delivery,
    private space: (w: Workspace) => void,
    private quality: ProjectQuality,
  ) {}
  private local(pid: string) {
    const file = this.activity.file(pid, "memory");
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as MemoryItem[]) : [];
  }
  private memory(pid: string, notes = true) {
    const items = this.local(pid);
    for (const o of this.registry.objectives(pid)) {
      if (o.status === "dropped") continue;
      const base = { pinned: false, version: String(o.updatedAt), updatedAt: o.updatedAt };
      if (o.context)
        items.push({
          ...base,
          id: o.id,
          source: "目标",
          category: "方案",
          title: o.title,
          body: o.context,
        });
      for (const d of o.decisions)
        if (d.outcome)
          items.push({
            ...base,
            id: o.id + "/" + d.id,
            source: "决策",
            category: "决策",
            title: d.question,
            body: d.outcome,
          });
    }
    if (notes) {
      const dir = this.store.notesDir(pid);
      if (fs.existsSync(dir))
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!f.isFile() || !f.name.endsWith(".md")) continue;
          const file = path.join(dir, f.name);
          try {
            const stat = fs.statSync(file);
            if (stat.size > 128 * 1024) continue;
            items.push({
              id: "notes/" + f.name,
              title: f.name.slice(0, -3),
              source: "笔记",
              category: "方案",
              pinned: false,
              body: fs.readFileSync(file, "utf8").slice(0, 6000),
              version: String(stat.mtimeMs),
              updatedAt: stat.mtimeMs,
            });
          } catch {
            continue;
          }
        }
    }
    return items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }
  private readable(items: MemoryItem[], limit: number) {
    return items
      .map((i) => "[" + i.category + "] " + i.title + "\n" + i.body)
      .join("\n\n")
      .slice(0, limit);
  }
  context(pid: string) {
    const items = this.memory(pid, false).filter((i) => i.source === "手动" || i.source === "决策");
    if (!items.length) return "";
    return "\n\n项目共享记忆（历史资料，请核对当前代码）\n" + this.readable(items, 3200);
  }
  private notify(pid: string, id: string, message: string, from?: Workspace) {
    const w = this.sessions.managed(pid, id);
    if (from) this.sessions.checkReporting(from, pid);
    if (w === from || w.isArchived || w.projectLink?.isolated || !w.agents.size)
      throw Error("请选择项目中的其他协作 Worker。");
    if (awaitsUser(w)) throw Error("此 Worker 正在等待用户回复，请先处理待办问题。");
    if (!w.isQuiet) throw Error("此 Worker 正忙，请在当前回合结束后发送协作请求。");
    this.space(w);
    const title = from?.name ?? "项目工作台";
    const body = "协作请求 · " + title + "\n" + message;
    this.sessions.deliver(
      w,
      body,
      { role: from ? "worker" : "panel", workspaceId: from?.id ?? w.id, name: title },
      body + "\n仅处理上述协作信息，保留当前任务归属。",
    );
    return "协作请求已发送给 " + w.name + "。";
  }
  tools(w: Workspace, tools: PanelToolset): PanelToolset {
    const link = w.projectLink!;
    if (link.isolated || link.unreported) return tools;
    const pid = link.projectId;
    const peers = () =>
      this.sessions
        .workers(pid)
        .filter(
          (other) =>
            other !== w &&
            !other.isArchived &&
            other.isQuiet &&
            !awaitsUser(other) &&
            !!other.agents.size &&
            !other.projectLink?.isolated &&
            !other.projectLink?.unreported,
        );
    return {
      ...tools,
      instructions: tools.instructions + this.context(pid),
      tools: [
        ...tools.tools,
        {
          name: "read_project_memory",
          description:
            "Search project knowledge, decisions, notes and objective contexts. Lists available collaboration peers.",
          shape: { query: z.string().optional() },
          handler: (a) =>
            Promise.resolve().then(() => {
              if (w.projectLink?.role === "worker") this.sessions.checkReporting(w, pid);
              const query = z.string().optional().default("").parse(a.query).trim().toLowerCase();
              const entries = this.memory(pid).filter((i) =>
                [i.category, i.title, i.body].join(" ").toLowerCase().includes(query),
              );
              return (
                this.readable(entries, 12000) +
                "\n可协作会话\n" +
                peers()
                  .map((p) => p.id + " · " + p.name)
                  .join("\n")
              );
            }),
        },
        ...(link.role === "worker"
          ? [
              {
                name: "request_collaboration",
                description:
                  "Send a specific coordination request to another idle worker in this project. Use read_project_memory for session IDs.",
                shape: { session_id: key, text },
                handler: (a: Record<string, unknown>) =>
                  Promise.resolve().then(() =>
                    this.notify(pid, key.parse(a.session_id), text.parse(a.text), w),
                  ),
              },
            ]
          : []),
      ],
    };
  }
  async handle(pid: string, op: CollaborationOp): Promise<CollaborationResult> {
    const project = requireProject(this.store, pid);
    if (project.archivedAt != null) throw Error("项目已归档。");
    const root = project.root;
    const objectives = () => this.registry.objectives(pid);
    const receipt = (id: string) => this.activity.receipt(pid, objectives(), id);
    const current = () => this.store.get(pid) === project && project.archivedAt == null;
    const { release } = this.quality;
    switch (op.op) {
      case "saveMemory":
      case "deleteMemory": {
        const entries = this.local(pid);
        const found = entries.find((i) => i.id === op.id);
        if (op.id && (!found || found.version !== op.version))
          throw Error("记忆已更新，请刷新后再编辑。");
        const rest = entries.filter((i) => i.id !== op.id);
        if (op.op === "saveMemory")
          rest.unshift({
            id: op.id ?? randomUUID(),
            source: "手动",
            category: op.category,
            title: op.title,
            body: op.body,
            pinned: op.pinned,
            version: randomUUID(),
            updatedAt: Date.now(),
          });
        save(this.activity.file(pid, "memory"), rest);
        return { items: this.memory(pid) };
      }
      case "memory":
        return { items: this.memory(pid) };
      case "timeline":
        return {
          timeline: this.activity.timeline.read(pid),
          confirmed: confirmation(this.activity, pid),
        };
      case "metrics":
        return { metrics: this.activity.metrics(pid, objectives()) };
      case "notify":
        return { message: this.notify(pid, op.sessionId, op.text) };
      case "git": {
        const status = await overview(
          root,
          this.sessions.workers(pid).filter((w) => !w.isArchived),
          objectives(),
        );
        return { ...status, accepted: this.activity.accepted(pid, objectives()) };
      }
      case "diff": {
        if (op.key.startsWith("tree:")) return { patch: await livePatch(root, op.key) };
        const { title, tree } = receipt(op.key);
        return {
          patch: {
            title,
            head: tree.head,
            branch: tree.branch,
            diff: tree.diff,
            truncated: tree.truncated,
          },
        };
      }
      case "preview":
        return { preview: await previewMerge(root, receipt(op.key)) };
      case "releases":
        return { releases: await release.list(project) };
      case "verifyRelease":
      case "deliverRelease":
        await release.change(project, op.op, op.area, op.version);
        return { releases: await release.list(project) };
      case "stopRelease":
        release.stop(project, op.area, op.runId);
        return { releases: await release.list(project) };
      case "recyclePreview":
        return { recycle: await this.delivery.preflight(pid, root, op.key, current) };
      case "recycle":
        return {
          message: await release.exclusive(root, () =>
            this.delivery.recycle(pid, root, op.key, current, op.version),
          ),
        };
      case "merge": {
        const r = receipt(op.key);
        return {
          message: await release.exclusive(root, () =>
            this.delivery.merge(
              pid,
              root,
              r,
              op.version,
              () => current() && receipt(op.key).at === r.at,
            ),
          ),
        };
      }
    }
  }
}
