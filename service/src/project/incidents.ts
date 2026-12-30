import type { CollaborationResult, Incident, ProjectEvent } from "../../../shared/collaboration";
import type { ProjectTeam } from "../../../shared/teams";
import type { Workspace } from "../workspace/workspace";
import type { ProjectHost } from "./project-host";
import type { ReviewService } from "./review";
import type { Objective } from "./objectives";

export function transferableRetry(w: Workspace) {
  const agent = w.resolveAgent();
  if (
    !agent?.retryPending ||
    agent.retryTaskIds ||
    !w.isIdle ||
    w.agents.size !== 1 ||
    w.agentInfo(agent).state !== "idle"
  )
    return false;
  const from = w.messages.find((m) => m.id === agent.input?.id)?.from?.role;
  return from === "lead" || from === "panel";
}

// Only inspect pending merges on explicit visits. A failed preview must not hide other incidents.
export async function incidents(
  projectId: string,
  objectives: Objective[],
  team: ProjectTeam | undefined,
  host: ProjectHost,
  reviews: ReviewService,
  failed: (loc: {
    projectId: string;
    objectiveId: string;
    taskId: string;
    updatedAt: number;
  }) => string[],
  events: ProjectEvent[],
  preview: (key: string) => Promise<CollaborationResult>,
) {
  const rows: Incident[] = [];
  for (const o of objectives) {
    if (o.archived || !["active", "done"].includes(o.status)) continue;
    const objectiveId = o.id;
    for (const d of o.decisions) {
      if (!d.outcome) continue;
      const item = { kind: "决策通知" as const, objectiveId, decisionId: d.id, title: d.question };
      try {
        const r = await reviews.handle({
          action: "decisionReceipt",
          projectId,
          objectiveId,
          decisionId: d.id,
        });
        if ("missed" in r && r.missed)
          rows.push({ ...item, detail: r.missed + " 个会话未确认 · 请核对回执" });
      } catch {
        rows.push({ ...item, detail: "无法读取回执，请核对原会话。" });
      }
    }
    if (o.status !== "active") continue;
    for (const t of o.tasks) {
      const key = o.id + "/" + t.id;
      const item = { objectiveId, taskId: t.id, session: t.session, title: t.text };
      const w = t.session ? host.workspace(t.session) : undefined;
      const run = t.id === "t1" ? team?.runs[o.area] : undefined;
      const canReplace = !!(run?.automatic && !run.state && !team?.paused && t.session);
      if (t.state === "todo" && run?.held[o.id])
        rows.push({ ...item, kind: "派发受阻", detail: run.held[o.id], canReplace });
      if (t.state === "doing" && w) {
        const r = team?.recovery?.[o.id],
          a = team?.assistance?.[o.id];
        if (w.resolveAgent()?.retryPending)
          rows.push({
            ...item,
            kind: "额度不足",
            detail:
              w.name + (transferableRetry(w) ? " · 等待原模型恢复" : " · 请在原会话处理自动重试"),
            canReplace: canReplace && transferableRetry(w),
          });
        if (
          run &&
          r?.session === w.id &&
          r.warnedAt &&
          !w.isQuiet &&
          Math.max(
            w.lastActivityAt,
            o.updatedAt,
            events.find((e) => e.kind === "report" && e.sessionId === w.id)?.at ?? 0,
          ) <= r.warnedAt
        )
          rows.push({ ...item, kind: "进度停滞", detail: r.message });
        if (run && a?.session === w.id && a.state === "failed")
          rows.push({ ...item, kind: "协助中断", detail: a.answer || a.question });
      }
      if (t.state !== "review") continue;
      if (team?.trees?.[key]?.phase === "pending") {
        try {
          const info = (await preview(key)).preview;
          if (info && !info.canMerge)
            rows.push({
              ...item,
              kind: "合并冲突",
              detail: [info.message, ...info.conflicts.slice(0, 4)].join(" · "),
            });
        } catch (e) {
          rows.push({
            ...item,
            kind: "合并冲突",
            detail: e instanceof Error ? e.message : "无法预览合并",
          });
        }
        continue;
      }
      const progress = team?.reviews?.[key];
      try {
        const names = failed({ projectId, objectiveId, taskId: t.id, updatedAt: o.updatedAt });
        if (names.length || progress?.phase === "manual")
          rows.push({
            ...item,
            kind: "验收异常",
            detail: [progress?.message, ...names].filter(Boolean).join(" · "),
          });
      } catch {
        rows.push({ ...item, kind: "验收异常", detail: "检查记录无法读取" });
      }
    }
  }
  return rows;
}
