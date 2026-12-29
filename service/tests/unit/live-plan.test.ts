import { it, expect, vi } from "vitest";
import { setupProjects, tick } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { ProjectManager } from "../../src/project/manager";
import { TeamStore } from "../../src/project/teams";
import type { ExecutionPlan } from "../../../shared/execution-plan";
import { livePlan, remainingPlan, deliveryImpact, reviewAgain } from "../../../shared/live-plan";

const area = "plan-abcdefgh";
const id = (i: number) => area + "/t" + i;
const steps = [
  { id: "t1", text: "登录协议", role: "架构师", dependsOn: [] },
  { id: "t2", text: "登录界面", role: "开发", dependsOn: ["t1"] },
  { id: "t3", text: "接口", role: "后端", dependsOn: ["t1"] },
];
function fixture(automatic = true) {
  const h = setupProjects();
  const { project, lead } = h.create("plan");
  const send = (r: object) =>
    h.manager.changeTask(taskRequest.parse({ projectId: project.id, ...r }));
  const start = (planId = "abcdefgh") =>
    send({
      action: "startPlan",
      planId,
      automatic,
      requirement: "支持登录",
      plan: { title: "登录", steps },
    });
  const state = () => new TeamStore(h.base).get(project.id)!;
  const read = () => livePlan(area, state(), h.objectives());
  const step = (i: number) => h.objectives().find((o) => o.id === id(i))!;
  const save = (plan: ExecutionPlan, basis = read().basis) =>
    send({ action: "revisePlan", area, basis, requirement: "支持登录并记住账号", plan });
  const control = (operation: string) =>
    send({ action: "controlPlan", operation, area, basis: read().basis });
  const deliver = async () => {
    const w = h.workers()[0];
    await h.call(w, "finish_task", { summary: "完成", objective_id: id(1), task_id: "t1" });
    h.endTurn(w);
    const location = {
      projectId: project.id,
      objectiveId: id(1),
      taskId: "t1",
      updatedAt: step(1).updatedAt,
    };
    const { version } = await h.manager.reviews.handle({ ...location, action: "inspect" });
    await h.manager.reviews.handle({
      ...location,
      action: "accept",
      version: version!,
      manual: true,
    });
    await tick();
  };
  start();
  return { ...h, lead, send, step, start, save, control, read, state, deliver };
}

it("retains plan events in order across a restart, without seeding other projects", async () => {
  const h = fixture();
  const id = h.manager.list()[0].id;
  const other = h.create("other").project;
  h.control("pause");
  h.save({ ...h.read().plan, title: "登录优化" });
  h.control("cancel");
  const entries = (await h.manager.collaborate(id, { op: "timeline" })).timeline!;
  expect(entries.map((e) => e.kind)).toEqual(["cancelled", "revised", "paused", "planned"]);
  expect(entries[1]).toMatchObject({ title: "登录优化", area });
  expect((await h.manager.collaborate(other.id, { op: "timeline" })).timeline).toEqual([]);
  const next = new ProjectManager(h.base, h.host);
  try {
    expect((await next.collaborate(id, { op: "timeline" })).timeline).toEqual(entries);
    expect(next.list().find((p) => p.id === id)?.timelineVersion).toEqual(entries[0].id);
  } finally {
    next.close();
  }
});

it("pauses one plan across writes and resumes the edited queue in the chosen order", async () => {
  const h = fixture();
  h.control("pause");
  h.start("ijklmnop");
  await tick();
  expect(h.step(1).tasks[0].state).toBe("todo");
  expect(h.workers()).toHaveLength(1);
  const old = h.read();
  const newStep = { ...steps[2], id: "t4", text: "短信校验", role: "测试工程师", dependsOn: [] };
  const edited = { title: "登录", steps: [newStep, { ...steps[0], dependsOn: ["t4"] }, steps[1]] };
  h.save(edited);
  expect(h.read().plan.steps.map((s) => s.id)).toEqual(["t4", "t1", "t2"]);
  expect(h.step(3)?.status).toBe("dropped");
  expect(h.step(1).dependsOn).toEqual([id(4)]);
  expect(h.step(4).goal).toContain("记住账号");
  expect(() => h.save(edited, old.basis)).toThrow(/已变化/);
  expect(() => h.send({ action: "launchStep", objectiveId: id(4) })).toThrow();
  h.control("resume");
  await tick();
  expect(h.step(4).tasks[0].state).toBe("doing");
  expect(h.state().workers[h.step(4).tasks[0].session!].name).toBe("测试工程师");
  expect(h.step(1).tasks[0].state).toBe("todo");
});

it("won't rewrite delivered work, and makes a new verification step gate its consumers", async () => {
  const h = fixture();
  await tick();
  h.control("pause");
  const active = h.read();
  expect(() =>
    h.save({ title: "登录", steps: steps.slice(1).map((s) => ({ ...s, dependsOn: [] })) }),
  ).toThrow(/保留/);
  await h.deliver();
  const original = h.step(1);
  expect(original.status).toBe("done");
  expect(() => h.save(active.plan, active.basis)).toThrow(/已变化/);
  const live = h.read();
  expect(deliveryImpact(live, live.plan, "支持登录并记住账号").map((s) => s.id)).toEqual(["t1"]);
  const revised = reviewAgain(live, live.plan, "t1");
  expect(revised.steps.find((s) => s.id === "t2")?.dependsOn).toContain("t4");
  h.save(revised);
  expect(h.step(1)).toEqual(original);
  h.control("resume");
  await tick();
  expect(h.step(2).tasks[0].state).toBe("todo");
  expect(h.step(4).tasks[0].state).toBe("doing");
});

it("highlights changed requirement terms for the relevant deliveries first", () => {
  const h = fixture();
  const live = { ...h.read(), completed: ["t1", "t2"], requirement: "支持密码登录" };
  const plan = {
    title: "账号",
    steps: [
      { ...steps[0], text: "更新帮助页面" },
      { ...steps[1], text: "实现密码登录" },
    ],
  };
  const impact = deliveryImpact({ ...live, plan }, plan, "支持短信登录");
  expect(impact[0].id).toBe("t2");
  expect(impact[0].reason).toContain("密码");
});
it("gates remaining consumers even when an intermediate dependency has already shipped", () => {
  const h = fixture();
  const live = h.read();
  const chain = { ...live.plan, steps: [steps[0], steps[1], { ...steps[2], dependsOn: ["t2"] }] };
  const next = reviewAgain({ ...live, locked: { t1: "已完成", t2: "已完成" } }, chain, "t1");
  expect(next.steps[1].dependsOn).toEqual(["t1"]);
  expect(next.steps[2].dependsOn).toContain("t4");
});
it("cancels future work without discarding a running task or resurrecting the plan", async () => {
  const h = fixture();
  await tick();
  h.control("cancel");
  expect(h.state().runs[area].state).toBe("cancelled");
  expect(h.step(2).status).toBe("dropped");
  expect(h.step(1).tasks[0].state).toBe("doing");
  expect(() => h.send({ action: "planDispatch", area, automatic: true })).toThrow(/取消/);
  await h.deliver();
  expect(h.step(1).status).toBe("done");
  expect(h.workers()).toHaveLength(1);
});

it("turns an appended board task into a schedulable plan step after its parent", async () => {
  const h = fixture();
  await tick();
  h.send({
    action: "create",
    asStep: true,
    objectiveId: id(1),
    updatedAt: h.step(1).updatedAt,
    text: "检查协议",
  });
  expect(h.step(4).dependsOn).toEqual([id(1)]);
  expect(h.step(1).tasks).toHaveLength(1);
  expect(h.state().runs[area].roles[id(4)]).toBe(steps[0].role);
});

it("rolls back objective files and roles when a replacement cannot be written", () => {
  const h = fixture();
  h.control("pause");
  const live = h.read(),
    before = h.objectives();
  const spy = vi.spyOn(TeamStore.prototype, "update").mockImplementationOnce(() => {
    throw Error("write failure");
  });
  try {
    expect(() =>
      h.save({ ...live.plan, steps: [...live.plan.steps, { ...steps[0], id: "t4" }] }),
    ).toThrow(/未保存/);
  } finally {
    spy.mockRestore();
  }
  expect(h.objectives()).toEqual(before);
  expect(h.read().basis).toBe(live.basis);
});

it("checks dependencies for both Lead launch and Worker claim in manual shared plans", async () => {
  const h = fixture(false);
  h.save({ title: "登录", steps: [steps[0], { ...steps[1], dependsOn: ["t3"] }, steps[2]] });
  const task = { objective_id: id(2), task_id: "t1" };
  await expect(
    h.call(h.lead, "start_session", { title: "提前启动", task: "界面", cwd: ".", ...task }),
  ).rejects.toThrow(/依赖/);
  await expect(
    h.call(h.workers()[0], "update_item", { objective_id: id(2), item_id: "t1", state: "doing" }),
  ).rejects.toThrow(/依赖/);
  expect(h.step(2).tasks[0].state).toBe("todo");
});
it("checks external dependencies before cancelling any queued work", async () => {
  const h = fixture();
  h.control("pause");
  await h.call(h.lead, "write_objective", {
    id: "other/watch",
    title: "依赖方",
    goal: "联调",
    depends_on: [id(2)],
  });
  expect(() => h.control("cancel")).toThrow(/依赖/);
  expect(h.step(2).status).toBe("active");
  expect(h.state().runs[area].state).toBe("paused");
});
it("closes a failed assignment in a cancelled run instead of inviting a retry", async () => {
  const h = fixture();
  await tick();
  const w = h.workers()[0];
  h.control("cancel");
  h.session(w).isRunning = false;
  h.session(w).emit("event", { kind: "error", content: "build failed" });
  await tick();
  expect(h.step(1).status).toBe("dropped");
  expect(h.state().runs[area].held).toEqual({});
});
it("can replace a failed worker without blocking new steps on its unreported task", async () => {
  const h = fixture();
  await tick();
  const w = h.workers()[0];
  h.session(w).isRunning = false;
  h.session(w).emit("event", { kind: "error", content: "failed" });
  await tick();
  h.control("pause");
  const live = h.read();
  const next = remainingPlan(live, {
    title: "修复",
    steps: [{ ...steps[0], text: "重新设计登录" }],
  });
  h.save(next);
  expect(h.step(1).status).toBe("dropped");
  expect(h.step(4).dependsOn).toEqual([]);
});
it("adds a review gate to paused consumers without changing the Worker", async () => {
  const h = fixture();
  await tick();
  await h.deliver();
  const o = h.step(2),
    w = o.tasks[0].session;
  h.send({ action: "pause", objectiveId: o.id, taskId: "t1", updatedAt: o.updatedAt });
  h.control("pause");
  const live = h.read();
  h.save(reviewAgain(live, live.plan, "t1"));
  expect(h.step(2).dependsOn).toContain(id(4));
  expect(h.step(2).tasks[0].session).toBe(w);
});
it("asks the Lead for a draft with failure context and retains in-flight work", async () => {
  const h = fixture(false);
  await tick();
  const before = h.read();
  const config = h.state().config;
  h.send({
    action: "configureTeam",
    config: { ...config, roles: [{ ...config.roles[0], name: "新计划专属" }] },
  });
  h.send({
    action: "generatePlan",
    projectId: h.lead.projectLink!.projectId,
    planId: "newdraft",
    requirement: "接口改用独立服务",
    replan: { area, basis: before.basis, reason: "旧服务连接失败" },
  });
  expect(h.session(h.lead).sent.at(-1)).not.toContain("新计划专属");
  expect(h.session(h.lead).sent.at(-1)).toContain("旧服务连接失败");
  expect(h.session(h.lead).sent.at(-1)).toContain("登录协议");
  const replacement = remainingPlan(before, {
    title: "重试",
    steps: [{ ...steps[0], text: "切换服务" }],
  });
  expect(replacement.steps.map((t) => t.id)).toEqual(["t1", "t4"]);
  expect(replacement.steps[1].dependsOn).toEqual(["t1"]);
  expect(h.read().basis).toBe(before.basis);
  h.save(replacement);
  expect(h.step(1).tasks[0].state).toBe("doing");
  expect(h.step(4).tasks[0].text).toBe("切换服务");
});
