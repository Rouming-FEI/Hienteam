import { planLimits, type ExecutionPlan, type PlanStep } from "./execution-plan";
import type { ProjectTeam } from "./teams";

interface PlanObjective {
  id: string;
  area: string;
  title: string;
  goal: string;
  updatedAt: number;
  status: string;
  tasks: { id: string; state: string; text: string; session?: string }[];
  dependsOn: string[];
  decisions: unknown[];
  sessions: string[];
  archived?: boolean;
}
export function livePlan(area: string, team: ProjectTeam, all: PlanObjective[]) {
  const run = team.runs[area];
  const byId = new Map(all.filter((o) => o.area === area).map((o) => [o.id, o]));
  const locked: Record<string, string> = {},
    held: Record<string, string> = {};
  const steps: PlanStep[] = [];
  const revision: unknown[] = [run.revision ?? 0, run.automatic, run.state];
  const completed: string[] = [],
    suspended: string[] = [],
    failed: string[] = [];
  const prefix = area + "/";
  let next = run.next ?? 1;
  for (const o of byId.values()) {
    const n = Number(o.id.slice(prefix.length + 1));
    if (Number.isInteger(n)) next = Math.max(next, n + 1);
  }
  const members = Object.keys(run.roles);
  for (const key of members) {
    const o = byId.get(key);
    const task = o?.tasks.find((t) => t.id === "t1");
    const tree = team.trees?.[key + "/t1"];
    revision.push([key, o?.updatedAt, task?.state, task?.session, run.held[key], tree?.phase]);
    if (!o || !task || o.status === "dropped") continue;
    const id = key.slice(prefix.length);
    steps.push({
      id,
      text: task.text,
      role: run.roles[key],
      direct: !!run.code && !run.code.includes(key),
      dependsOn: o.dependsOn
        .filter(
          (d) =>
            d.startsWith(prefix) &&
            members.includes(d) &&
            byId.get(d)?.status !== "dropped" &&
            byId.has(d),
        )
        .map((d) => d.slice(prefix.length)),
    });
    if (o.status === "done") completed.push(id);
    if (run.held[key]) held[id] = run.held[key];
    if (
      o.status === "active" &&
      !o.archived &&
      task.state === "todo" &&
      o.tasks.length === 1 &&
      !o.decisions.length
    ) {
      if (task.session) suspended.push(id);
      if (run.held[key]) failed.push(id);
    }
    if (
      o.archived ||
      o.status !== "active" ||
      task.state !== "todo" ||
      task.session ||
      tree ||
      o.tasks.length !== 1 ||
      o.decisions.length ||
      o.sessions.length
    ) {
      locked[id] =
        o.status === "done"
          ? "已完成"
          : tree?.phase === "pending"
            ? "待合并"
            : task.state === "review"
              ? "待验收"
              : task.state === "doing"
                ? "执行中"
                : task.session
                  ? "已暂停"
                  : tree
                    ? "已建分支"
                    : "保留";
    }
  }
  const first = members.map((key) => byId.get(key)).find((o) => o?.goal);
  const title = run.title ?? first?.title.split(" · ").slice(0, -1).join(" · ") ?? "执行计划";
  return {
    area,
    plan: { title, steps },
    basis: JSON.stringify(revision),
    locked,
    held,
    completed,
    suspended,
    failed,
    next,
    requirement: run.requirement ?? first?.goal ?? "",
    worktrees: !!run.code,
  };
}
export type LivePlan = ReturnType<typeof livePlan>;
export function nextStep(live: LivePlan, plan: ExecutionPlan) {
  return "t" + Math.max(live.next, ...plan.steps.map((s) => Number(s.id.slice(1)) + 1));
}
export function retained(live: LivePlan, id: string) {
  return !!live.locked[id] && !live.failed.includes(id);
}
export function remainingPlan(live: LivePlan, suggestion: ExecutionPlan): ExecutionPlan {
  const fixed = live.plan.steps.filter((s) => retained(live, s.id));
  if (fixed.length + suggestion.steps.length > planLimits.steps)
    throw Error("建议任务过多，请减少拆分数量后重试。");
  const ids = new Map(suggestion.steps.map((t, i) => [t.id, "t" + (live.next + i)]));
  const steps = suggestion.steps.map((t) => ({
    ...t,
    id: ids.get(t.id)!,
    dependsOn: t.dependsOn.length ? t.dependsOn.map((id) => ids.get(id)!) : fixed.map((s) => s.id),
  }));
  return { title: live.plan.title, steps: [...fixed, ...steps] };
}
function consumers(steps: PlanStep[], id: string) {
  const found = new Set([id]);
  for (let i = 0; i < steps.length; i++) {
    const count = found.size;
    for (const t of steps) if (t.dependsOn.some((d) => found.has(d))) found.add(t.id);
    if (count === found.size) break;
  }
  return found;
}
function changedTerms(before: string, after: string) {
  if (before === after || typeof Intl.Segmenter !== "function") return [];
  const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  const terms = (value: string) =>
    new Set(
      [...segmenter.segment(value)]
        .filter((t) => t.isWordLike && t.segment.length > 1)
        .map((t) => t.segment.toLowerCase()),
    );
  const a = terms(before),
    b = terms(after);
  return [...a, ...b].filter((word) => a.has(word) !== b.has(word));
}
export function deliveryImpact(live: LivePlan, plan: ExecutionPlan, requirement: string) {
  const before = live.plan.steps;
  const changed = new Set<string>();
  for (const s of [...before, ...plan.steps]) {
    const a = before.find((t) => t.id === s.id),
      b = plan.steps.find((t) => t.id === s.id);
    if (
      !a ||
      !b ||
      a.text !== b.text ||
      !!a.direct !== !!b.direct ||
      a.dependsOn.join() !== b.dependsOn.join()
    )
      changed.add(s.id);
  }
  const revised = requirement.trim() !== live.requirement.trim();
  const words = changedTerms(live.requirement, requirement);
  return before
    .filter((s) => live.completed.includes(s.id))
    .flatMap((s) => {
      const downstream = new Set([...consumers(before, s.id), ...consumers(plan.steps, s.id)]);
      const related = [...changed].filter((id) => downstream.has(id));
      if (!related.length && !revised) return [];
      const keyword = words.find((w) => s.text.toLowerCase().includes(w));
      const reason = keyword
        ? "需求中「" + keyword + "」有变化"
        : related.length
          ? related.length + " 项下游任务有变更"
          : "需求已变化，请核对原交付是否仍满足要求";
      return [{ ...s, reason, priority: keyword ? 2 : related.length ? 1 : 0 }];
    })
    .sort((a, b) => b.priority - a.priority);
}
export function reviewAgain(live: LivePlan, plan: ExecutionPlan, id: string): ExecutionPlan {
  const source = plan.steps.find((t) => t.id === id)!;
  const deliveredPath = consumers(
    plan.steps.filter((t) => live.locked[t.id]),
    id,
  );
  const check = {
    ...source,
    id: nextStep(live, plan),
    text: ("按新需求复查并修正：" + source.text).slice(0, planLimits.text),
    dependsOn: [id],
  };
  return {
    ...plan,
    steps: [
      ...plan.steps.map((s) =>
        (live.locked[s.id] && !live.suspended.includes(s.id)) ||
        !s.dependsOn.some((d) => deliveredPath.has(d))
          ? s
          : { ...s, dependsOn: [...s.dependsOn, check.id] },
      ),
      check,
    ],
  };
}
