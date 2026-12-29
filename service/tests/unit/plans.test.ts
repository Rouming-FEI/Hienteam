import { it, expect, vi } from "vitest";
import { setupProjects, tick } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { Workspace } from "../../src/workspace/workspace";
import { ProjectStore } from "../../src/project/store";
import * as fs from "node:fs";
import * as path from "node:path";

const plan = {
  title: "登录",
  steps: [
    { id: "t1", text: "设计流程", role: "架构师", dependsOn: [] },
    { id: "t2", text: "实现接口", role: "后端", dependsOn: ["t1"] },
    { id: "t3", text: "登录页面", role: "前端", dependsOn: ["t1"] },
    { id: "t4", text: "集成测试", role: "测试", dependsOn: ["t2", "t3"] },
  ],
};
function prepare() {
  const h = setupProjects();
  const { project, lead } = h.create("demo");
  const base = { projectId: project.id, planId: "abcdef123456", requirement: "支持邮箱登录和退出" };
  const start = { ...base, action: "startPlan" as const, plan };
  return {
    ...h,
    lead,
    base,
    start,
    run: (data: unknown) => h.manager.changeTask(taskRequest.parse(data)),
  };
}

it("requests a Lead proposal without writing tasks or starting workers and binds replies to the request", async () => {
  const { run, base, lead, workers, objectives, session, endTurn } = prepare();
  run({ ...base, action: "generatePlan" });
  await tick();
  expect(session(lead).sent[0]).toContain(base.requirement);
  const poll = { action: "readPlan", projectId: base.projectId, planId: base.planId };
  expect(run(poll)).toMatchObject({ pending: true });
  expect(() => run({ ...poll, planId: "different123" })).toThrow();
  session(lead).emit("event", {
    kind: "text_delta",
    content: "\x60\x60\x60json\n" + JSON.stringify(plan) + "\n\x60\x60\x60",
  });
  endTurn(lead);
  expect(run(poll)).toMatchObject({ plan });
  expect(workers()).toHaveLength(0);
  expect(objectives()).toHaveLength(0);
});

it("retains a finished proposal when another worker reports before the next poll", async () => {
  const { lead, run, base, session, endTurn } = prepare();
  run({ ...base, action: "generatePlan" });
  await tick();
  session(lead).emit("event", { kind: "text_delta", content: JSON.stringify(plan) });
  endTurn(lead);
  lead.deliver("test result", { role: "worker", name: "worker", workspaceId: "w" }, "test result");
  await tick();
  expect(run({ action: "readPlan", projectId: base.projectId, planId: base.planId })).toMatchObject(
    { plan },
  );
});
it("distinguishes steps that have the same role after launch", () => {
  const { run, start, objectives } = prepare();
  run({ ...start, plan: { ...plan, steps: plan.steps.map((t) => ({ ...t, role: "开发" })) } });
  expect(new Set(objectives().map((o) => o.title)).size).toBe(plan.steps.length);
});

it("starts only the first ready step, keeps the edited roles and dependency graph, and prevents repeat runs", async () => {
  const { run, start, workers, objectives, session } = prepare();
  const ids = plan.steps.map((t) => "plan-" + start.planId + "/" + t.id);
  run({
    ...start,
    plan: { ...plan, steps: [plan.steps[1], plan.steps[0], ...plan.steps.slice(2)] },
  });
  await tick();
  expect(workers()).toHaveLength(1);
  expect(session(workers()[0]).sent[0]).toContain("架构师");
  expect(objectives()).toHaveLength(4);
  const byId = (id: string) => objectives().find((o) => o.id === id)!;
  expect(byId(ids[0]).tasks[0]).toMatchObject({
    text: "设计流程",
    state: "doing",
    session: workers()[0].id,
  });
  expect(byId(ids[1]).tasks[0].state).toBe("todo");
  expect(byId(ids[3]).dependsOn).toEqual([ids[1], ids[2]]);
  expect(() => run(start)).toThrow(/已/);
  expect(workers()).toHaveLength(1);
  expect(() =>
    run({
      action: "assign",
      projectId: start.projectId,
      objectiveId: ids[1],
      taskId: "t1",
      sessionId: workers()[0].id,
      updatedAt: byId(ids[1]).updatedAt,
    }),
  ).toThrow(/依赖/);
});

it("keeps a retryable unassigned board task when a new worker cannot receive its first message", async () => {
  const { run, start, workers, objectives, manager } = prepare();
  const fault = vi.spyOn(Workspace.prototype, "deliver").mockImplementationOnce(() => {
    throw Error("unavailable");
  });
  try {
    expect(run(start)).toHaveProperty(
      "warning",
      "计划已写入，首项启动失败。请在任务看板中手动分配。",
    );
  } finally {
    fault.mockRestore();
  }
  expect(workers()).toHaveLength(0);
  expect(objectives().every((o) => o.tasks[0].state === "todo" && !o.tasks[0].session)).toBe(true);
  const feed = (await manager.collaborate(start.projectId, { op: "timeline" })).timeline!;
  expect(feed.map((e) => e.kind)).toEqual(["planned"]);
});
it("rejects duplicate, dangling and cyclic plan steps before any board write", () => {
  const { run, start, objectives, workers } = prepare();
  for (const patch of [{ id: "t2" }, { dependsOn: ["t9"] }, { dependsOn: ["t4"] }]) {
    expect(() =>
      run({
        ...start,
        plan: { ...plan, steps: [{ ...plan.steps[0], ...patch }, ...plan.steps.slice(1)] },
      }),
    ).toThrow();
  }
  expect(objectives()).toEqual([]);
  expect(workers()).toEqual([]);
});

it("removes partial plan files after a failed write and lets the same draft retry", () => {
  const { run, start, objectives, workers, base: request, root } = prepare();
  const store = new ProjectStore(path.dirname(root));
  const dir = path.join(store.objectivesDir(request.projectId), "plan-" + start.planId);
  const blocked = path.join(dir, `t2.toml.${process.pid}.tmp`);
  fs.mkdirSync(blocked, { recursive: true });
  expect(() => run(start)).toThrow(/写入失败/);
  fs.rmdirSync(blocked);
  expect(objectives()).toHaveLength(0);
  expect(workers()).toHaveLength(0);
  run(start);
  expect(workers()).toHaveLength(1);
});
