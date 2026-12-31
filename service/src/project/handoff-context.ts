import type { ProjectEvent } from "../../../shared/collaboration";
import type { ProjectTeam } from "../../../shared/teams";
import type { Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import { handoffPrompt, type Transfer } from "./handoff";
import { brief, checkoutScope } from "./handoff-scope";
import { linkedObjectives, locate } from "./issues";
import type { Objective, Task } from "./objectives";
import type { ProjectHost } from "./project-host";

export function transferContext(
  pid: string,
  o: Objective,
  task: Task,
  team: ProjectTeam | undefined,
  activity: Activity,
  registry: BoardRegistry,
  host: ProjectHost,
  kind: Transfer["kind"],
  reason: string,
) {
  const key = o.id + "/" + task.id;
  const from = task.session!;
  const worker = host.workspace(from);
  const tree = team?.trees?.[key];
  const cwd =
    tree?.cwd ??
    (worker?.projectLink?.projectId === pid && !worker.projectLink.unreported
      ? worker.cwd
      : undefined);
  let base = tree?.base;
  if (!base && cwd) {
    try {
      base = activity.baseline(pid, key, cwd);
    } catch {
      console.error("[handoff] Cannot read checkout baseline", pid, key);
    }
  }
  let events: ProjectEvent[] = [];
  try {
    events = activity.timeline
      .read(pid)
      .filter((e) => e.objectiveId === o.id && e.taskId === task.id);
  } catch {
    console.error("[handoff] Cannot read project timeline", pid, key);
  }
  const issues: string[] = [];
  const decisions: Transfer["decisions"] = [];
  for (const d of o.decisions) {
    if (d.outcome) decisions.push({ question: brief(d.question), outcome: brief(d.outcome) });
    else issues.push("待决策：" + brief(d.question));
  }
  try {
    for (const at of locate(registry.issues(pid).list()).byId.values()) {
      if (at.issue.state !== "accepted" && linkedObjectives(at).includes(o.id))
        issues.push(brief(`${at.issue.id} · ${at.issue.text}`));
    }
  } catch {
    console.error("[handoff] Cannot read linked issues", pid, key);
  }
  const review = team?.reviews?.[key];
  const taskIssues: string[] = [];
  if (review?.ai?.verdict === "changes") {
    for (const issue of review.ai.issues) taskIssues.push("审查意见：" + brief(issue));
    issues.push(...taskIssues);
  }
  const attempts: string[] = [];
  const progress: string[] = [];
  const evidence: Transfer["evidence"] = [];
  const reportLimit = o.context ? 5 : 6;
  const actions = {
    started: "开始执行",
    retry: "恢复",
    rework: "返工",
    submitted: "提交验收",
    reassigned: "改派",
  };
  for (const event of events) {
    const detail = typeof event.detail === "string" ? brief(event.detail) : "";
    if (
      (event.kind === "report" || event.kind === "submitted") &&
      detail &&
      progress.length < reportLimit
    )
      progress.push((event.sessionId === from ? "原会话" : "此前记录") + "：" + detail);
    if (event.kind === "check" && detail && evidence.length < 12)
      evidence.push({ at: event.at, detail });
    if (Object.hasOwn(actions, event.kind) && attempts.length < 10)
      attempts.push(
        [actions[event.kind as keyof typeof actions], event.agent && brief(event.agent), detail]
          .filter(Boolean)
          .join(" · "),
      );
  }
  const advice: string[] = [];
  const help = task.id === "t1" ? team?.assistance?.[o.id] : undefined;
  if (help?.session === from && help.state === "answered" && help.answer)
    advice.push(brief(`${help.role}建议：${help.answer}`));
  const feedback = review?.history.at(-1)?.feedback;
  if (feedback) advice.push("最近返工要求：" + brief(feedback));
  const record: Transfer = {
    objectiveId: o.id,
    taskId: task.id,
    from: brief(from),
    at: Date.now(),
    kind,
    reason: brief(reason),
    title: brief(o.title),
    goal: brief(o.goal),
    task: brief(task.text),
    scope: checkoutScope(cwd, tree, base),
    progress: o.context ? [brief(o.context), ...progress] : progress,
    evidence,
    issues,
    attempts,
    decisions,
    advice,
  };
  return {
    record,
    prompt(isolated: boolean) {
      if (!isolated) return handoffPrompt(record);
      return handoffPrompt({
        ...record,
        progress,
        issues: taskIssues,
        decisions: [],
        scope: tree ? record.scope : { files: null },
      });
    },
  };
}
