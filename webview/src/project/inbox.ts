import { isReviewRunning } from "../../../shared/review";
import type { Project, Workspace } from "../state/useServer";
import { isBroken } from "./board";

interface Entry {
  key: string;
  project: string;
  projectId: string;
  text: string;
  updatedAt?: number;
  priority?: number;
  impact?: number;
  detail?: string;
}
interface Reply extends Entry {
  workspaceId: string;
}
interface BoardItem extends Entry {
  objectiveId: string;
  objective: string;
  worker?: string;
  session?: string;
  taskId?: string;
  decisionId?: string;
  view?: "tasks" | "budget";
}
export type InboxItem = Reply | BoardItem;
export interface Inbox {
  count: number;
  unreadable: number;
  alert: BoardItem[];
  reply: Reply[];
  decide: BoardItem[];
  review: BoardItem[];
  merge: BoardItem[];
}
export function priorityOrder(a: Entry, b: Entry) {
  return (
    (b.impact ?? 0) - (a.impact ?? 0) ||
    (b.priority ?? 0) - (a.priority ?? 0) ||
    (a.updatedAt ?? Infinity) - (b.updatedAt ?? Infinity) ||
    a.key.localeCompare(b.key)
  );
}

export function createInboxSelector(projects: Project[]) {
  const live = new Map(projects.filter((p) => p.archivedAt == null).map((p) => [p.id, p]));
  const alert: BoardItem[] = [],
    decide: BoardItem[] = [],
    review: BoardItem[] = [],
    merge: BoardItem[] = [];
  let unreadable = 0;
  for (const { id, name, team, objectives, missedDecisions } of live.values()) {
    const project = { projectId: id, project: name };
    for (const a of team?.budgetAlerts ?? []) {
      alert.push({
        ...project,
        key: JSON.stringify([id, "budget", a.area, a.code]),
        objectiveId: "",
        objective: (a.area && team?.runs[a.area]?.title) || "资源预算",
        view: "budget",
        text: a.message,
        detail: a.blocked ? "暂停新派发" : "查看用量",
      });
    }
    const impact = new Map<string, number>();
    for (const o of objectives) {
      if (o.archived || isBroken(o) || o.status !== "active") continue;
      const waiting = o.tasks.filter((t) => t.state === "todo").length;
      for (const dep of o.dependsOn) impact.set(dep, (impact.get(dep) ?? 0) + waiting);
    }
    for (const o of objectives) {
      if (o.archived) continue;
      const key = (kind: string, item?: string) => JSON.stringify([kind, id, o.id, item]);
      if (isBroken(o)) {
        unreadable++;
        alert.push({
          ...project,
          objectiveId: o.id,
          objective: o.id,
          key: key("read"),
          text: "目标读取失败 · " + o.error,
        });
        continue;
      }
      const base = {
        ...project,
        objectiveId: o.id,
        objective: o.title,
        updatedAt: o.updatedAt,
        priority: o.priority === "high" ? 1 : o.priority === "low" ? -1 : 0,
        impact: impact.get(o.id),
      };
      for (const d of o.decisions) {
        const row = { ...base, key: key("decide", d.id), text: d.question, decisionId: d.id };
        if (
          d.outcome &&
          missedDecisions?.some((m) => m.objectiveId === o.id && m.decisionId === d.id)
        )
          alert.push({ ...row, detail: "决策通知失败或状态未知 · 核对或补发" });
        else if (!d.outcome && o.status === "active")
          decide.push({
            ...row,
            detail: `关联 ${o.tasks.filter((t) => !["done", "dropped"].includes(t.state)).length} 项未完成任务`,
          });
      }
      if (o.status !== "active") continue;
      for (const t of o.tasks) {
        const target = { ...base, taskId: t.id, text: t.text, session: t.session };
        const run = team?.runs[o.area];
        const held =
          t.id === "t1" && t.state === "todo" && run?.state !== "cancelled" && run?.held[o.id];
        if (held) alert.push({ ...target, key: key("held", t.id), view: "tasks", detail: held });
        const ref = o.id + "/" + t.id;
        const progress = team?.reviews?.[ref];
        if (t.state !== "review" || isReviewRunning(progress)) continue;
        const tree = team?.trees?.[ref];
        if (tree?.phase === "pending")
          merge.push({
            ...target,
            key: key("merge", t.id),
            detail: `${tree.branch} → ${tree.target}`,
          });
        else
          review.push({
            ...target,
            key: key("review", t.id),
            detail:
              progress && [progress.message, progress.ai?.summary].filter(Boolean).join(" · "),
          });
      }
    }
  }
  for (const group of [alert, decide, review, merge]) group.sort(priorityOrder);
  return (workspaces: Workspace[]): Inbox => {
    const workers = new Map<string, Workspace>();
    const reply: Reply[] = [];
    for (const w of workspaces) {
      const link = w.projectLink;
      if (w.archivedAt != null || link?.role !== "worker" || link.unreported) continue;
      const project = live.get(link.projectId);
      if (!project || workers.has(w.id)) continue;
      workers.set(w.id, w);
      if (!w.awaitsUser) continue;
      reply.push({
        key: w.id,
        workspaceId: w.id,
        projectId: project.id,
        project: project.name,
        text: w.name,
        detail: w.pendingQuestion?.text,
        updatedAt: w.pendingQuestion?.at ?? w.lastMessageAt ?? w.createdAt,
      });
    }
    function owner(item: BoardItem) {
      const w = item.session && workers.get(item.session);
      return w && w.projectLink?.projectId === item.projectId ? { ...item, worker: w.name } : item;
    }
    return {
      count: reply.length + decide.length + review.length + alert.length + merge.length,
      unreadable,
      reply: reply.sort(priorityOrder),
      decide,
      review: review.map(owner),
      merge: merge.map(owner),
      alert: alert.map(owner),
    };
  };
}
