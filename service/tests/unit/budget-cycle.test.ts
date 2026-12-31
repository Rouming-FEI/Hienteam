import { expect, it } from "vitest";
import { cycleMetrics } from "../../src/project/budget-cycle";
import { measure } from "../../src/project/budget-usage";
import type { ProjectEvent, ResourceUsage } from "../../../shared/collaboration";

const key = "plan-abcdefgh/t2/t1";
const base = { objectiveId: "plan-abcdefgh/t2", taskId: "t1", title: "交付" };
const resource: ResourceUsage = {
  key,
  plan: "plan-abcdefgh",
  sessionId: "w",
  agent: "a",
  role: "开发",
  model: "m",
  input: 12,
  output: 8,
  cacheRead: 800,
  cacheWrite: 0,
  durationMs: 8,
  tools: 0,
  retries: 4,
};

it("splits dependency, dispatch, review and merge waits; excludes concurrent decisions from execution accounting", () => {
  const history: ProjectEvent[] = [
    { ...base, id: 1, at: 20, objectiveId: "plan-abcdefgh/t1", kind: "done" },
    { ...base, id: 2, at: 30, kind: "started" },
    { ...base, id: 3, at: 32, kind: "decision", title: "A", taskId: undefined },
    { ...base, id: 4, at: 35, kind: "resolved", title: "A", taskId: undefined },
    { ...base, id: 5, at: 40, kind: "submitted" },
    { ...base, id: 6, at: 50, kind: "rework" },
    { ...base, id: 7, at: 70, kind: "submitted" },
    { ...base, id: 8, at: 75, kind: "pending" },
    { ...base, id: 9, at: 100, kind: "merged" },
  ];
  const task = {
    key,
    createdAt: 10,
    dependsOn: ["plan-abcdefgh/t1"],
    submissions: 2,
    reworks: 1,
    durationMs: 30,
    accepted: true,
  };
  const cycles = cycleMetrics([task], history.reverse(), [{ ...resource, recovery: true }]);
  expect(cycles[key]).toEqual({
    total: 90,
    dependency: 10,
    dispatch: 10,
    decision: 3,
    review: 15,
    merge: 25,
    execution: 30,
    recovery: 8,
    rework: 20,
    firstPass: false,
  });
  expect(cycleMetrics([{ ...task, createdAt: undefined }], [], [])[key]).toMatchObject({
    total: null,
    dependency: null,
    dispatch: null,
    decision: null,
    review: null,
    merge: null,
    recovery: null,
  });
});

it("does not infer failures from retries or spread unassigned usage across plans", () => {
  const rows = [
    resource,
    { ...resource, rework: true, failures: 2 },
    { ...resource, key: undefined, plan: undefined, shared: true },
  ];
  const tasks = [{ key, durationMs: 90000 }];
  expect(measure(rows, tasks, 2, "plan-abcdefgh")).toMatchObject({
    tokens: 40,
    failures: 2,
    rework: 50,
    minutes: 1.5,
    concurrency: 2,
  });
  expect(measure(rows, tasks, 2).tokens).toBe(60);
  expect(measure(rows, tasks, 2, "plan-other")).toMatchObject({
    tokens: null,
    failures: null,
    rework: null,
    minutes: null,
  });
});
