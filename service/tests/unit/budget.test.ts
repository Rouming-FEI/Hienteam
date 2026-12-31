import { expect, it } from "vitest";
import { ProjectManager } from "../../src/project/manager";
import { taskRequest } from "../../src/project/task-board";
import { setupProjects, tick } from "./projectHarness";

const plan = {
  action: "startPlan",
  planId: "abcdefgh",
  requirement: "回归",
  automatic: true,
  plan: {
    title: "登录",
    steps: [
      { id: "t1", role: "开发", text: "开发", dependsOn: [] },
      { id: "t2", role: "审查", text: "审查", dependsOn: [] },
    ],
  },
};
function setup() {
  const h = setupProjects();
  const { project, lead } = h.create("a");
  const send = (data: object, projectId = project.id) =>
    h.manager.changeTask(taskRequest.parse({ projectId, ...data }));
  return { ...h, send, project, lead };
}

it("does not stop active work, and wakes another project when a global slot frees", async () => {
  const h = setup();
  h.send(plan);
  await tick();
  const other = h.create("b").project.id;
  h.send(
    { action: "configureBudget", version: 0, rules: { mode: "block", concurrency: 2 } },
    other,
  );
  h.send(plan, other);
  await tick();
  expect(h.workers()).toHaveLength(2);
  const status = h.manager.list().find((p) => p.id === other)!.team!;
  expect(status.budgetAlerts).toMatchObject([{ code: "concurrency", blocked: true }]);
  expect(status.runs["plan-abcdefgh"].held).toEqual({});
  const first = h.workers()[0];
  h.endTurn(first);
  const o = h.manager
    .list()
    .find((p) => p.id === h.project.id)!
    .objectives.find((item) => !("error" in item) && item.tasks[0].session === first.id)!;
  if ("error" in o) throw Error(o.error);
  h.send({ action: "pause", objectiveId: o.id, taskId: "t1", updatedAt: o.updatedAt });
  await tick();
  expect(h.workers().filter((w) => w.projectLink?.projectId === other)).toHaveLength(1);
});

it("uses measured deltas, checks both manual and automatic starts, and spends a grant only once", async () => {
  const h = setup();
  await h.call(h.lead, "start_session", { title: "a", cwd: ".", task: "a" });
  const w = h.workers()[0];
  h.session(w).usage.input_tokens = 7;
  h.session(w).usage.output_tokens = 3;
  h.endTurn(w);
  const rules = { mode: "block", tokens: 10 };
  h.send({ action: "configureBudget", version: 0, rules });
  h.send(plan);
  await tick();
  const target = h.objectives()[0];
  expect(target.tasks[0].state).toBe("todo");
  expect(() =>
    h.send({
      action: "assign",
      sessionId: w.id,
      objectiveId: target.id,
      taskId: "t1",
      updatedAt: target.updatedAt,
    }),
  ).toThrow(/Token/);
  await expect(h.call(h.lead, "start_session", { title: "b", cwd: "." })).rejects.toThrow(/Token/);
  expect(() => h.send({ action: "authorizeBudget", version: 0 })).toThrow(/变化/);
  h.send({ action: "authorizeBudget", version: 1 });
  await tick();
  expect(
    h
      .objectives()
      .map((o) => o.tasks[0].state)
      .sort(),
  ).toEqual(["doing", "todo"]);
  const back = new ProjectManager(h.base, h.host);
  try {
    back.recheckWorkers();
    await tick();
    expect(back.list()[0].team?.budgetAlerts).toMatchObject([{ code: "tokens", blocked: true }]);
    expect(h.workers()).toHaveLength(2);
  } finally {
    back.close();
  }
});

it("enforces the actual model for a plan only, skips blocked candidates, and rejects stale plan edits", async () => {
  const h = setup();
  const model = h.lead.resolveAgent()!.info.model;
  h.send({ action: "pauseDispatch", paused: true });
  h.send(plan);
  const request = {
    action: "configureBudget",
    version: 0,
    revision: 0,
    area: "plan-abcdefgh",
    rules: { mode: "block", models: [model], roles: ["审查"] },
  };
  expect(() => h.send({ ...request, revision: 1 })).toThrow(/变化/);
  h.send(request);
  h.send({ action: "pauseDispatch", paused: false });
  await tick();
  const states = () => h.objectives().map((o) => [o.id, o.tasks[0].state]);
  expect(states()).toContainEqual(["plan-abcdefgh/t1", "todo"]);
  expect(states()).toContainEqual(["plan-abcdefgh/t2", "doing"]);
  h.send({ ...request, version: 1, rules: { ...request.rules, mode: "alert" } });
  await tick();
  expect(states()).toContainEqual(["plan-abcdefgh/t1", "doing"]);
  expect(h.manager.list()[0].team?.budgetAlerts).toMatchObject([
    { area: "plan-abcdefgh", code: "model", blocked: false },
  ]);
});

it("keeps an archived project read-only and rejects invalid scope and fabricated usage", () => {
  const h = setup();
  const rules = { mode: "block", minutes: 12 };
  const command = { action: "configureBudget", version: 0, rules };
  expect(() => h.send({ ...command, area: "plan-abcdefgh", revision: 0 })).toThrow(/不存在/);
  expect(() => h.send({ ...command, rules: { ...rules, rework: 101 } })).toThrow();
  expect(() => h.send({ ...command, usage: { tokens: 0 } })).toThrow();
  h.send(command);
  h.manager.setArchived(h.project.id, true);
  expect(() => h.send({ ...command, version: 1 })).toThrow(/归档/);
  expect(() => h.send({ action: "authorizeBudget", version: 1 })).toThrow(/归档/);
  expect(h.manager.list()[0].team?.budgets?.project).toEqual({ version: 1, rules });
});
