import { it, expect, vi } from "vitest";
import { setupProjects, tick } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { ProjectManager } from "../../src/project/manager";
import { MODEL_OPTIONS, effortLevelsForModel } from "../../src/config/presets";
import { ObjectiveStore } from "../../src/project/objectives";
import { ProjectStore } from "../../src/project/store";

const model = MODEL_OPTIONS.find((m) => effortLevelsForModel(m.id).length)!;
const role = {
  name: "开发",
  model: model.id,
  effort: effortLevelsForModel(model.id)[0],
  prompt: "提交前验证移动布局",
  tools: "read",
};
const config = { name: "移动端", concurrency: 2, roles: [role] };
const steps = [
  { id: "t1", role: "开发", text: "界面", dependsOn: [] },
  { id: "t2", role: "开发", text: "接口", dependsOn: [] },
  { id: "t3", role: "开发", text: "联调", dependsOn: ["t1", "t2"] },
];

function demo() {
  const h = setupProjects();
  const { project, lead } = h.create("demo");
  const projectId = project.id;
  const send = (request: object) =>
    h.manager.changeTask(taskRequest.parse({ projectId, ...request }));
  const start = (list = steps, id = "abcdefgh") =>
    send({
      action: "startPlan",
      planId: id,
      requirement: "实现登录",
      plan: { title: "登录", steps: list },
      automatic: true,
    });
  const get = (step: string) => h.objectives().find((o) => o.id === "plan-abcdefgh/" + step)!;
  const accept = async (step: string) => {
    const o = get(step);
    const board = new ObjectiveStore(new ProjectStore(h.base).objectivesDir(projectId));
    board.write({ ...o, status: "done", tasks: o.tasks.map((t) => ({ ...t, state: "done" })) });
    board.close();
    h.manager.recheckWorkers();
    await tick();
  };
  return { ...h, send, start, get, lead, projectId, accept };
}

it("shares templates across projects and keeps the applied role, model, effort and tools on restore", async () => {
  const h = demo();
  h.send({ action: "saveTemplate", config });
  const other = h.create("other");
  expect(
    h.manager.changeTask(taskRequest.parse({ action: "teamCatalog", projectId: other.project.id })),
  ).toMatchObject({ templates: [config] });
  h.send({ action: "configureTeam", config });
  h.send({ action: "deleteTemplate", name: config.name });
  h.start(steps.slice(0, 1));
  await tick();
  const w = h.workers()[0];
  expect(w.agentInfo(w.resolveAgent()!)).toMatchObject({ model: role.model, effort: role.effort });
  expect(h.session(w).sent[0]).toContain(role.prompt);
  const names = h.session(w).panelTools!.tools.map((t) => t.name);
  expect(names).toContain("finish_task");
  expect(names).toContain("list_objectives");
  expect(names).not.toContain("write_objective");
  const restored = new ProjectManager(h.base, h.host);
  try {
    expect(restored.list().find((p) => p.id === h.projectId)?.team?.config).toEqual(config);
    expect(restored.toolsFor(w)?.tools.map((t) => t.name)).toEqual(names);
    restored.recheckWorkers();
    await tick();
    expect(h.workers()).toHaveLength(1);
  } finally {
    restored.close();
  }
});

it("requires an available fallback only for automatic reassignment", () => {
  const h = demo();
  const coordination = {
    enabled: true,
    retries: 1,
    reassign: false,
    stallMinutes: 5,
    fallbackModel: "removed-model",
  };
  const team = { ...config, coordination };
  h.send({ action: "configureTeam", config: team });
  expect(h.manager.list()[0].team?.config).toEqual(team);
  expect(h.send({ action: "saveTemplate", config: team })).toMatchObject({ templates: [team] });
  const active = { ...config, coordination: { ...coordination, reassign: true } };
  const disabled = { ...config, coordination: { ...active.coordination, enabled: false } };
  h.send({ action: "configureTeam", config: disabled });
  expect(h.manager.list()[0].team?.config).toEqual(disabled);
  expect(() => h.send({ action: "configureTeam", config: active })).toThrow(/备用模型/);
  expect(() => h.send({ action: "saveTemplate", config: active, replace: true })).toThrow(
    /备用模型/,
  );
});

it("respects the project cap, waits for acceptance, pauses dispatch and reuses an idle matching worker", async () => {
  const h = demo();
  h.send({ action: "configureTeam", config });
  h.start();
  await tick();
  expect(h.workers()).toHaveLength(2);
  expect(h.get("t3").tasks[0].state).toBe("todo");
  const first = h.workers()[0];
  await h.call(first, "finish_task", {
    summary: "done",
    objective_id: h.get("t1").id,
    task_id: "t1",
  });
  h.session(first).emit("event", {
    kind: "tool_use",
    toolName: "mcp__panel__finish_task",
    toolResult: "Reported",
    content: "done",
  });
  h.endTurn(first);
  expect(h.manager.awaitsUser(first)).toBe(false);
  expect(h.get("t1").tasks[0].state).toBe("review");
  await h.accept("t2");
  expect(h.get("t3").tasks[0].state).toBe("todo");
  h.send({ action: "pauseDispatch", paused: true });
  await h.accept("t1");
  expect(h.get("t3").tasks[0].state).toBe("todo");
  h.send({ action: "pauseDispatch", paused: false });
  await tick();
  expect(h.get("t3").tasks[0]).toMatchObject({ state: "doing", session: first.id });
  expect(h.workers()).toHaveLength(2);
  h.manager.recheckWorkers();
  await tick();
  expect(
    first.messages.filter((m) => m.kind === "user" && m.content.includes("联调")),
  ).toHaveLength(1);
});

it("applies the automatic plan limit to manual dispatch and to the Lead", async () => {
  const h = demo();
  await h.call(h.lead, "start_session", { title: "idle", cwd: "." });
  const idle = h.workers()[0];
  h.endTurn(idle);
  h.send({ action: "configureTeam", config: { ...config, concurrency: 1 } });
  h.start();
  await tick();
  const o = h.get("t2");
  expect(() =>
    h.send({
      action: "assign",
      sessionId: idle.id,
      objectiveId: o.id,
      taskId: "t1",
      updatedAt: o.updatedAt,
    }),
  ).toThrow(/并发上限/);
  await expect(
    h.call(h.lead, "start_session", {
      title: "api",
      cwd: ".",
      task: "接口",
      objective_id: o.id,
      task_id: "t1",
    }),
  ).rejects.toThrow("并发上限");
  expect(h.get("t2").tasks[0].state).toBe("todo");
});
it("keeps the project context untouched when a read-only Worker submits for review", async () => {
  const h = demo();
  h.send({ action: "configureTeam", config });
  h.start(steps.slice(0, 1));
  await tick();
  const w = h.workers()[0];
  const o = h.get("t1");
  await h.call(w, "finish_task", {
    summary: "done",
    objective_id: o.id,
    task_id: "t1",
    context: "overwrite",
  });
  const after = h.get("t1");
  expect(after.tasks[0].state).toBe("review");
  expect(after.context).toBe(o.context);
  expect(
    h.session(w).panelTools!.tools.find((t) => t.name === "finish_task")!.shape,
  ).not.toHaveProperty("context");
});

it("does not reuse a Worker after its effort was changed during a session", async () => {
  const h = demo();
  h.send({ action: "configureTeam", config });
  h.start([steps[0], { ...steps[1], dependsOn: ["t1"] }]);
  await tick();
  const w = h.workers()[0];
  await h.call(w, "finish_task", { summary: "done", objective_id: h.get("t1").id, task_id: "t1" });
  h.session(w).emit("event", {
    kind: "tool_use",
    toolName: "mcp__panel__finish_task",
    toolResult: "Reported",
    content: "done",
  });
  h.endTurn(w);
  h.session(w).setModel(role.model, undefined, false);
  await h.accept("t1");
  expect(h.get("t2").tasks[0].state).toBe("doing");
  expect(h.get("t2").tasks[0].session).not.toBe(w.id);
});

it("limits concurrent starts across plans and does not auto-resume a task paused by its owner", async () => {
  const h = demo();
  h.send({ action: "configureTeam", config: { ...config, concurrency: 1 } });
  h.start();
  h.start(steps, "ijklmnop");
  await tick();
  expect(h.workers()).toHaveLength(1);
  const objective = h.get("t1");
  h.send({
    action: "pause",
    objectiveId: objective.id,
    taskId: "t1",
    updatedAt: objective.updatedAt,
  });
  await tick();
  expect(h.get("t1").tasks[0]).toMatchObject({ state: "todo", session: h.workers()[0].id });
  expect(h.get("t2").tasks[0].state).toBe("doing");
  expect(h.get("t3").tasks[0].state).toBe("todo");
  expect(h.objectives().filter((o) => o.tasks[0].state === "doing")).toHaveLength(1);
});

it("pauses a failed worker task, releases its slot and keeps downstream work blocked", async () => {
  const h = demo();
  h.send({ action: "configureTeam", config: { ...config, concurrency: 1 } });
  h.start();
  await tick();
  const w = h.workers()[0];
  h.session(w).isRunning = false;
  h.session(w).emit("event", { kind: "error", content: "build failed" });
  await tick();
  expect(h.get("t1").tasks[0]).toMatchObject({ state: "todo", session: w.id });
  expect(h.get("t2").tasks[0].state).toBe("doing");
  expect(h.get("t3").tasks[0].state).toBe("todo");
});

it("holds a failed assignment, keeps unrelated work moving and only retries on request", async () => {
  const h = demo();
  const failed = vi.spyOn(h.host, "addAgent").mockImplementationOnce(() => {
    throw Error("offline");
  });
  h.start();
  await tick();
  expect(h.get("t1").tasks[0].state).toBe("todo");
  expect(h.get("t2").tasks[0].state).toBe("doing");
  h.manager.recheckWorkers();
  await tick();
  expect(failed).toHaveBeenCalledTimes(2);
  h.send({ action: "retryDispatch", objectiveId: h.get("t1").id });
  await tick();
  expect(h.get("t1").tasks[0].state).toBe("doing");
  expect(h.get("t3").tasks[0].state).toBe("todo");
});
