import type { CycleMetric } from "../../../shared/budget";
import type { ProjectEvent, ResourceUsage, TaskMetric } from "../../../shared/collaboration";

type Sample = Pick<TaskMetric, "key" | "durationMs" | "submissions" | "reworks" | "accepted"> & {
  createdAt?: number;
  dependsOn: string[];
};

function decisions(events: ProjectEvent[], start: number, end: number) {
  const open = new Set<string>();
  let since = 0;
  let total = 0;
  for (const e of events) {
    if (e.at > end) break;
    if (e.kind === "decision") {
      if (open.has(e.title)) return null;
      if (!open.size) since = e.at;
      open.add(e.title);
    } else {
      if (!open.delete(e.title) && e.at >= start) return null;
      if (!open.size && e.at >= start) total += e.at - Math.max(since, start);
    }
  }
  return total + (open.size ? end - Math.max(since, start) : 0);
}

export function cycleMetrics(samples: Sample[], newest: ProjectEvent[], rows: ResourceUsage[]) {
  const tasks = new Map<string, ProjectEvent[]>();
  const decisionsByObjective = new Map<string, ProjectEvent[]>();
  const completed = new Map<string, number>();
  const recovery = new Map<string, number>();
  for (const row of rows) {
    if (!row.key) continue;
    recovery.set(row.key, (recovery.get(row.key) ?? 0) + (row.recovery ? row.durationMs : 0));
  }
  for (let i = newest.length - 1; i >= 0; i--) {
    const e = newest[i];
    if (!e.objectiveId) continue;
    if (e.kind === "done" || e.kind === "merged" || e.kind === "resolved")
      completed.set(e.objectiveId, e.at);
    const decision = e.kind === "decision" || e.kind === "resolved";
    if (!decision && !e.taskId) continue;
    const map = decision ? decisionsByObjective : tasks;
    const key = decision ? e.objectiveId : e.objectiveId + "/" + e.taskId;
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  const result: Record<string, CycleMetric> = {};
  const oldest = newest.at(-1);
  for (const task of samples) {
    const { createdAt, key, accepted, durationMs, submissions, reworks } = task;
    if (!accepted) continue;
    const cycle: CycleMetric = {
      execution: durationMs,
      total: null,
      dispatch: null,
      dependency: null,
      review: null,
      merge: null,
      decision: null,
      recovery: recovery.get(key) ?? null,
      rework: null,
      firstPass: submissions ? submissions === 1 && !reworks : null,
    };
    result[key] = cycle;
    if (createdAt === undefined || !oldest || (oldest.id > 1 && oldest.at >= createdAt)) continue;
    const events = tasks.get(key)?.filter((e) => e.at >= createdAt);
    const start = events?.find((e) => e.kind === "started");
    let finish: ProjectEvent | undefined;
    if (events)
      for (const event of events)
        if (event.kind === "merged" || event.kind === "done") finish = event;
    if (!events || !start || !finish || start.at > finish.at) continue;
    cycle.total = finish.at - createdAt;
    const id = key.slice(0, key.lastIndexOf("/"));
    cycle.decision = decisions(decisionsByObjective.get(id) ?? [], createdAt, finish.at);
    let ready = createdAt;
    for (const dep of task.dependsOn) ready = Math.max(ready, completed.get(dep) ?? NaN);
    if (ready <= start.at) {
      cycle.dispatch = start.at - ready;
      cycle.dependency = ready - createdAt;
    }
    let review = 0,
      merge = 0,
      rework = 0,
      attempts = 0,
      returns = 0;
    let since = start.at;
    let stage: "doing" | "review" | "merge" | "paused" = "doing";
    for (const e of events) {
      if (e.id <= start.id || e.id > finish.id) continue;
      const ms = e.at - since;
      if (ms < 0) break;
      if (stage === "review") review += ms;
      if (stage === "merge") merge += ms;
      if (stage === "doing" && returns > 0) rework += ms;
      since = e.at;
      if (e.kind === "submitted") {
        attempts++;
        stage = "review";
      } else if (e.kind === "pending") stage = "merge";
      else if (e.kind === "suspended") stage = "paused";
      else if (e.kind === "started" || e.kind === "rework") {
        if (e.kind === "rework") returns++;
        stage = "doing";
      }
    }
    if (attempts !== submissions || returns !== reworks || !attempts || since !== finish.at)
      continue;
    if (finish.kind === "merged" && stage !== "merge") continue;
    Object.assign(cycle, { review, merge, rework });
  }
  return result;
}
