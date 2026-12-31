import type { ProjectEvent } from "../../../shared/collaboration";
import { isReviewRunning } from "../../../shared/review";
import type { Objective, Project, Workspace } from "../state/useServer";
import type { WorkItem } from "./work";

export const planArea = (area: string) => /^plan-[a-z0-9]{8,32}$/.test(area);
export const eventLabels = {
  planned: "启动计划",
  paused: "暂停计划",
  resumed: "恢复计划",
  cancelled: "取消计划",
  revised: "调整计划",
  held: "派发受阻",
  retry: "自动恢复",
  reassigned: "改派任务",
  stalled: "提醒 Lead",
  assistance: "角色协助",
  started: "开始执行",
  suspended: "暂停任务",
  submitted: "提交验收",
  rework: "退回修改",
  pending: "验收通过，待合并",
  merged: "合入本地分支",
  done: "任务验收完成",
  decision: "提出决策",
  resolved: "完成决策",
  report: "汇报进展",
  check: "运行检查",
  ai: "AI 审查",
};
export const filters = {
  all: "全部类型",
  plan: "计划与调度",
  work: "任务与汇报",
  delivery: "验收与交付",
  decision: "项目决策",
};
export function category(kind: ProjectEvent["kind"]) {
  if (["planned", "paused", "resumed", "cancelled", "revised", "held"].includes(kind))
    return "plan";
  if (["decision", "resolved"].includes(kind)) return "decision";
  if (["check", "ai", "rework", "pending", "merged", "done", "submitted"].includes(kind))
    return "delivery";
  return "work";
}
export const periods = { away: "离开期间", today: "今天", week: "本周", all: "全部动态" };
export type Period = keyof typeof periods;
export function periodEntries(
  events: ProjectEvent[],
  period: Period,
  now: number,
  cursor: number | null,
  through = Infinity,
) {
  if (period === "all") return events;
  if (period === "away")
    return cursor === null ? [] : events.filter((e) => e.id > cursor && e.id <= through);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return events.filter((e) => e.at >= start.getTime());
}
export function counts(events: ProjectEvent[]) {
  return {
    完成任务: events.filter((e) => e.kind === "done" || e.kind === "merged").length,
    提交验收: events.filter((e) => e.kind === "submitted").length,
    返工: events.filter((e) => e.kind === "rework").length,
    已决策: events.filter((e) => e.kind === "resolved").length,
  };
}
export function reportText(
  title: string,
  events: ProjectEvent[],
  blockers: string[],
  next: string[],
) {
  const section = (name: string, lines: string[]) => [
    "",
    "## " + name,
    ...(lines.length ? lines : ["暂无"]).map((line) => "- " + line),
  ];
  const delivery: string[] = [];
  const reports: string[] = [];
  const plans: string[] = [];
  const dispatch: string[] = [];
  const checks: string[] = [];
  for (const { agent, kind, title, detail } of events) {
    const line = [agent, eventLabels[kind], title, detail].filter(Boolean).join(" · ");
    const group = category(kind);
    if (kind === "submitted" || kind === "report") reports.push(line);
    else if (kind === "check" || kind === "ai") checks.push(line);
    else if (group === "delivery") delivery.push(line);
    else if (group === "work") dispatch.push(line);
    else plans.push(line);
  }
  return [
    "# " + title,
    Object.entries(counts(events))
      .map(([label, n]) => label + " " + n)
      .join(" · "),
    ...section("交付与验收", delivery),
    ...section("Agent 工作汇报", reports),
    ...section("计划与决策", plans),
    ...section("任务派发与协调", dispatch),
    ...section("检查与审查", checks),
    ...section("当前阻塞", blockers),
    ...section("下一步", next),
  ].join("\n");
}

export function overview(project: Project, items: WorkItem[], all: Objective[], team: Workspace[]) {
  const byId = new Map(all.map((o) => [o.id, o]));
  const workers = new Map(team.map((w) => [w.id, w]));
  const rows = items.map(({ objective: o, task: t, blockedBy }) => {
    const run = project.team?.runs[o.area];
    const role = t.id === "t1" && run?.roles[o.id];
    const w = t.session ? workers.get(t.session) : undefined;
    const agent = w?.agents.map((a) => a.name).join("、") || role || "待分配";
    const key = o.id + "/" + t.id;
    const held = role ? run?.held[o.id] : undefined;
    const pending = project.team?.trees?.[key]?.phase === "pending";
    const waiting = role ? o.dependsOn.filter((id) => byId.get(id)?.status !== "done") : blockedBy;
    const state =
      t.state === "done"
        ? "已完成"
        : t.state === "doing"
          ? "执行中"
          : t.state === "review"
            ? pending
              ? "待合并"
              : isReviewRunning(project.team?.reviews?.[key])
                ? "检查中"
                : "待验收"
            : run?.state === "cancelled"
              ? "已取消"
              : held
                ? "派发受阻"
                : waiting.length
                  ? "等待依赖"
                  : t.session
                    ? "任务暂停"
                    : run?.state === "paused"
                      ? "计划暂停"
                      : run?.automatic && project.team?.paused
                        ? "调度暂停"
                        : "待派发";
    const reason =
      state === "派发受阻"
        ? held
        : state === "等待依赖"
          ? "等待 " +
            waiting
              .map((id) => {
                const dep = byId.get(id);
                return dep
                  ? planArea(dep.area)
                    ? dep.tasks.find((t) => t.id === "t1")?.text || dep.title
                    : dep.title
                  : "缺失的前置目标";
              })
              .join("、")
          : undefined;
    return { o, t, agent, key, state, reason, waiting };
  });
  type Block = {
    reason: string;
    targets: { objectiveId: string; taskId?: string; title: string }[];
  };
  const grouped = new Map<string, Block>();
  for (const { o, t, reason, key, waiting, state } of rows) {
    if (!reason) continue;
    const group = state === "等待依赖" ? JSON.stringify([...waiting].sort()) : key;
    const block: Block = grouped.get(group) ?? { reason, targets: [] };
    block.targets.push({ objectiveId: o.id, taskId: t.id, title: t.text });
    grouped.set(group, block);
  }
  const blockers = [...grouped.values()];
  for (const o of all) {
    if (o.status !== "active" || o.archived) continue;
    for (const d of o.decisions)
      if (!d.outcome)
        blockers.push({ reason: "等待决策", targets: [{ objectiveId: o.id, title: d.question }] });
  }
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!planArea(r.o.area)) continue;
    const list = groups.get(r.o.area) ?? [];
    list.push(r);
    groups.set(r.o.area, list);
  }
  const plans = [...groups].map(([area, tasks]) => {
    const run = project.team?.runs[area];
    const order = Object.keys(run?.roles ?? {});
    const rank = (o: Objective) => {
      const n = order.indexOf(o.id);
      return n === -1 ? Number(o.id.split("/t")[1]) || 0 : n;
    };
    tasks.sort((a, b) => rank(a.o) - rank(b.o));
    const first = tasks[0].o;
    const title = run?.title || first.title.split(" · ").slice(0, -1).join(" · ") || first.title;
    const done = tasks.filter((r) => r.state === "已完成").length;
    const closed =
      tasks.every((r) => r.o.status === "done") ||
      (run?.state === "cancelled" && !tasks.some((r) => ["doing", "review"].includes(r.t.state)));
    const status =
      run?.state === "cancelled"
        ? "已取消"
        : closed
          ? "任务已完成"
          : run?.state === "paused"
            ? "已暂停"
            : run?.automatic && project.team?.paused
              ? "调度暂停"
              : tasks.some((r) => r.state === "派发受阻")
                ? "派发受阻"
                : tasks.some((r) => r.state === "执行中")
                  ? "执行中"
                  : (tasks.find((r) => r.t.state === "review")?.state ??
                    tasks.find((r) => r.t.state === "todo")?.state ??
                    "待决策");
    const next = ["派发受阻", "待合并", "待验收", "任务暂停", "待派发", "等待依赖"].flatMap(
      (state) => tasks.filter((r) => r.state === state),
    )[0];
    return { area, title, done, tasks, closed, status, next, run };
  });
  return { rows, plans, blockers };
}
export type Overview = ReturnType<typeof overview>;
