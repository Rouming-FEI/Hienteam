import type { Discussion } from "../../../shared/discussions";
import { afterEach, expect, it, vi } from "vitest";
import { setupProjects, tick, withTask } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { ProjectManager } from "../../src/project/manager";
import { MODEL_OPTIONS } from "../../src/config/presets";
import { builtInTeams } from "../../../shared/teams";

afterEach(() => vi.restoreAllMocks());
async function scenario(patch: object = {}, parallel = false) {
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects();
  const { project, lead } = h.create("sample");
  const send = (body: object) =>
    h.manager.changeTask(taskRequest.parse({ projectId: project.id, ...body }));
  const config = {
    ...builtInTeams[0],
    concurrency: 2,
    coordination: {
      enabled: true,
      retries: 1,
      reassign: true,
      stallMinutes: 5,
      fallbackModel: "",
      ...patch,
    },
  };
  send({ action: "configureTeam", config });
  send({
    action: "startPlan",
    planId: "abcdefgh",
    automatic: true,
    requirement: "注册验证",
    plan: {
      title: "账号",
      steps: [
        { id: "t1", role: "前端开发", text: "注册表单", dependsOn: [] },
        { id: "t2", role: "后端开发", text: "联调", dependsOn: parallel ? [] : ["t1"] },
      ],
    },
  });
  await tick();
  const worker = h.workers()[0];
  const oid = "plan-abcdefgh/t1";
  const objective = () => h.objectives().find((o) => o.id === oid)!;
  const team = () => h.manager.list()[0].team!;
  const fail = async (w = worker, error = "connection reset") => {
    h.session(w).isRunning = false;
    h.session(w).emit("event", { kind: "error", content: error });
    await tick();
  };
  return { ...h, project, lead, send, config, worker, oid, objective, team, fail };
}

it("retries once, hands over progress to a fresh matching worker, then releases its slot without looping", async () => {
  const h = await scenario();
  await h.call(h.worker, "report_progress", { text: "注册页已完成，待接入校验" });
  await h.fail();
  h.manager.workerIdle(h.worker);
  expect(h.session(h.worker).sent).toHaveLength(2);
  expect(h.team().recovery?.[h.oid]?.retries).toBe(1);
  await h.fail();
  const second = h.workers()[1];
  expect(h.objective().tasks[0]).toMatchObject({ session: second.id, state: "doing" });
  expect(h.session(second).sent[0]).toContain("注册页已完成");
  expect(h.session(second).sent[0]).toContain("connection reset");
  expect(h.team().workers[second.id].name).toBe("前端开发");
  expect(h.team().recovery?.[h.oid]?.previous).toBe(h.worker.id);
  await h.fail(second);
  expect(h.objective().tasks[0].state).toBe("todo");
  expect(h.team().runs["plan-abcdefgh"].held[h.oid]).toBeTruthy();
  expect(h.workers()).toHaveLength(2);
  expect(h.objectives().find((o) => o.id !== h.oid)?.tasks[0].state).toBe("todo");
  const events = await h.manager.collaborate(h.project.id, { op: "timeline" });
  expect(events.timeline?.some((e) => e.kind === "reassigned")).toBe(true);
  const { metrics } = await h.manager.collaborate(h.project.id, { op: "metrics" });
  expect(metrics?.resources?.filter((r) => r.recovery)).toMatchObject([
    {
      plan: "plan-abcdefgh",
      key: "plan-abcdefgh/t1/t1",
      role: "前端开发",
      sessionId: h.worker.id,
      retries: 1,
    },
  ]);
});

it("replaces a quota-paused worker on the fallback model and cancels its original retry", async () => {
  const fallback = MODEL_OPTIONS.find((m) => m.id.startsWith("claude"))!.id;
  const h = await scenario({ fallbackModel: fallback });
  const agent = h.worker.resolveAgent()!;
  expect(agent.info.model).not.toBe(fallback);
  h.worker.pauseAgent(agent.info.id, Date.now() + 600000, true);
  await h.fail(h.worker, "usage limit");
  expect(h.workers()).toHaveLength(2);
  expect(h.workers()[1].resolveAgent()!.info.model).toBe(fallback);
  expect(agent.retryPending).toBeFalsy();
  expect(h.worker.retryLast(agent.info.id)).toBe(false);
});

it("waits for an explicit handoff turn to end, keeps its notes and checks assignment before recovery", async () => {
  const h = await scenario();
  await h.call(h.worker, "request_handoff", { summary: "已完成表单，剩余验证码接入" });
  expect(h.workers()).toHaveLength(1);
  h.session(h.worker).emit("event", { kind: "text_delta", content: "已交接" });
  h.endTurn(h.worker);
  await tick();
  expect(h.workers()).toHaveLength(2);
  expect(h.session(h.workers()[1]).sent[0]).toContain("剩余验证码接入");
  expect(h.objective().tasks[0].session).toBe(h.workers()[1].id);
  h.manager.workerIdle(h.worker);
  expect(h.workers()).toHaveLength(2);
  expect(h.manager.awaitsUser(h.worker)).toBe(false);
  const back = h.restart(h.worker);
  expect(h.manager.awaitsUser(back)).toBe(false);
  await back.sendMessage("再检查一下");
  h.session(back).emit("event", { kind: "text_delta", content: "检查哪个文件？" });
  h.endTurn(back);
  expect(h.manager.awaitsUser(back)).toBe(true);
});

it("uses a free role for a consultation and returns its answer without transferring the task", async () => {
  const h = await scenario();
  const response = h.call(h.worker, "request_role_help", {
    role: "测试工程师",
    question: "如何验证重复提交？",
  });
  await tick();
  const helper = h.workers()[1];
  expect(helper.projectLink?.unreported).toBe(true);
  expect(h.session(helper).sent[0]).toContain("如何验证重复提交");
  expect(h.team().assistance?.[h.oid]?.state).toBe("working");
  h.session(helper).emit("event", { kind: "text_delta", content: "模拟两次点击" });
  h.session(helper).usage.input_tokens = 73;
  h.endTurn(helper);
  expect(await response).toContain("模拟两次点击");
  expect(h.objective().tasks[0].session).toBe(h.worker.id);
  expect(helper.isArchived).toBe(true);
  expect(h.team().assistance?.[h.oid]?.state).toBe("answered");
  const { metrics } = await h.manager.collaborate(h.project.id, { op: "metrics" });
  expect(metrics?.resources?.find((r) => r.sessionId === helper.id)).toMatchObject({
    key: "plan-abcdefgh/t1/t1",
    role: "测试工程师",
    input: 73,
  });
  await h.call(h.worker, "request_handoff", { summary: "继续验证" });
  h.endTurn(h.worker);
  await tick();
  expect(h.session(h.workers().at(-1)!).sent[0]).toContain("模拟两次点击");
});

it.each(["user", "lead"])(
  "never publishes a helper's reply to a queued %s follow-up as role assistance",
  async (sender) => {
    const h = await scenario();
    const response = h.call(h.worker, "request_role_help", {
      role: "测试工程师",
      question: "如何验证？",
    });
    await tick();
    const helper = h.workers()[1];
    if (sender === "user") await helper.sendMessage("另一个问题");
    else
      helper.deliver(
        "另一个问题",
        { role: "lead", workspaceId: h.lead.id, name: "Lead" },
        "另一个问题",
      );
    h.session(helper).emit("event", { kind: "text_delta", content: "验证表单" });
    h.endTurn(helper);
    await tick();
    expect(h.session(helper).sent.at(-1)).toContain("另一个问题");
    h.session(helper).emit("event", { kind: "text_delta", content: "私密回答" });
    h.endTurn(helper);
    await expect(response).rejects.toThrow(/中断/);
    expect(h.team().assistance?.[h.oid]?.state).toBe("failed");
    expect(h.team().assistance?.[h.oid]?.answer).not.toContain("私密回答");
    const { timeline } = await h.manager.collaborate(h.project.id, { op: "timeline" });
    expect(timeline?.some((event) => event.detail?.includes("私密回答"))).toBe(false);
  },
);

it("cancels a queued consultation on restart before its reserved start slot fires", async () => {
  const h = await scenario();
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockImplementationOnce((w) => {
    w.pauseAgent(w.resolveAgent()!.info.id, Date.now() + 60000);
    return 60000;
  });
  const response = h.call(h.worker, "request_role_help", {
    role: "测试工程师",
    question: "验证建议",
  });
  await tick();
  const helper = h.workers()[1];
  expect(helper.messages.some((m) => m.status === "queued")).toBe(true);
  const restored = h.restart(helper);
  h.manager.close();
  await expect(response).rejects.toThrow(/中断/);
  const back = new ProjectManager(h.base, h.host);
  try {
    back.recheckWorkers();
    expect(back.list()[0].team?.assistance?.[h.oid]?.state).toBe("failed");
    expect(restored.messages.some((m) => m.status === "queued")).toBe(false);
    expect(restored.isArchived).toBe(true);
    restored.endPause(restored.resolveAgent()!.info.id);
    expect(h.session(restored).sent).toHaveLength(0);
  } finally {
    back.close();
  }
});

it("keeps the concurrency limit and skips automatic handoff during pause or user input", async () => {
  const h = await scenario({}, true);
  await expect(
    h.call(h.worker, "request_role_help", { role: "测试工程师", question: "看看" }),
  ).rejects.toThrow(/并发/);
  h.send({ action: "pauseDispatch", paused: true });
  await h.fail();
  expect(h.session(h.worker).sent).toHaveLength(1);
  expect(h.workers()).toHaveLength(2);
  expect(h.objective().tasks[0].state).toBe("todo");
});

it("warns the lead once per stale assignment and reconciles a restart without duplicate delivery", async () => {
  const h = await scenario();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 360000);
  h.manager.recheckWorkers();
  h.manager.recheckWorkers();
  expect(h.session(h.lead).sent.filter((x) => x.includes("长时间未汇报"))).toHaveLength(1);
  clock.mockRestore();
  const w = h.restart(h.worker);
  h.manager.recheckWorkers();
  h.manager.recheckWorkers();
  await tick();
  expect(h.session(w).sent).toHaveLength(1);
  expect(h.team().recovery?.[h.oid]?.retries).toBe(1);
  const back = new ProjectManager(h.base, h.host);
  try {
    back.recheckWorkers();
    expect(back.list()[0].team?.recovery?.[h.oid]?.retries).toBe(1);
  } finally {
    back.close();
  }
});

it("allows a worker to request a handoff in a later user turn", async () => {
  const h = await scenario();
  h.endTurn(h.worker);
  await h.worker.sendMessage("交接给同事");
  await h.call(h.worker, "request_handoff", { summary: "剩余工作是联调" });
  h.endTurn(h.worker);
  await tick();
  expect(h.workers()).toHaveLength(2);
  expect(h.session(h.workers()[1]).sent[0]).toContain("剩余工作是联调");
});
it("reconciles a missing workspace once on restart and keeps its task in the same plan", async () => {
  const h = await scenario();
  h.host.removeWorkspace(h.worker.id);
  h.manager.recheckWorkers();
  h.manager.recheckWorkers();
  await tick();
  expect(h.workers()).toHaveLength(1);
  expect(h.objective().tasks[0]).toMatchObject({ state: "doing", session: h.workers()[0].id });
  expect(h.team().recovery?.[h.oid]?.previous).toBe(h.worker.id);
});
it("does not let the generic restart timer bypass an exhausted recovery policy", async () => {
  const h = await scenario({ retries: 0, reassign: false });
  const w = h.restart(h.worker);
  vi.useFakeTimers();
  try {
    h.manager.recheckWorkers();
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.session(w).sent).toHaveLength(0);
    expect(h.objective().tasks[0].state).toBe("todo");
  } finally {
    vi.useRealTimers();
  }
});
it("retries a failed start on a later scan only while dispatch is enabled", async () => {
  const h = await scenario();
  const launch = vi.spyOn(h.host, "addAgent").mockImplementationOnce(() => {
    throw Error("offline");
  });
  h.send({
    action: "startPlan",
    planId: "otherjob",
    automatic: true,
    requirement: "工具",
    plan: { title: "工具", steps: [{ id: "t1", role: "后端开发", text: "导入", dependsOn: [] }] },
  });
  await tick();
  const oid = "plan-otherjob/t1";
  expect(h.team().runs["plan-otherjob"].held[oid]).toContain("自动重试");
  h.manager.recheckWorkers();
  expect(launch).toHaveBeenCalledTimes(1);
  h.send({ action: "pauseDispatch", paused: true });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 65000);
  h.manager.recheckWorkers();
  await tick();
  expect(launch).toHaveBeenCalledTimes(1);
  h.send({ action: "pauseDispatch", paused: false });
  h.manager.recheckWorkers();
  await tick();
  clock.mockRestore();
  expect(launch).toHaveBeenCalledTimes(2);
  expect(h.team().runs["plan-otherjob"].held[oid]).toBeUndefined();
  expect(h.objectives().find((o) => o.id === oid)?.tasks[0].state).toBe("doing");
});

it("keeps a single automatic assignment paused across restart until dispatch resumes", async () => {
  const h = await scenario();
  h.send({ action: "pauseDispatch", paused: true });
  const back = h.restart(h.worker);
  vi.useFakeTimers();
  try {
    h.manager.recheckWorkers();
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.session(back).sent).toHaveLength(0);
    h.send({ action: "pauseDispatch", paused: false });
    h.manager.recheckWorkers();
    expect(h.team().recovery?.[h.oid]?.retries).toBe(1);
    expect(h.session(back).sent).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("resumes a worker owning both an automatic and an ordinary t1 exactly once", async () => {
  const h = await scenario();
  await withTask(h.call, h.lead);
  await h.call(h.worker, "update_item", {
    objective_id: "core/modules",
    item_id: "t1",
    state: "doing",
  });
  const back = h.restart(h.worker);
  vi.useFakeTimers();
  try {
    h.manager.recheckWorkers();
    h.manager.recheckWorkers();
    await vi.advanceTimersByTimeAsync(45000);
    expect(h.session(back).sent).toHaveLength(1);
    expect(h.session(back).sent[0]).toContain("Carry on");
  } finally {
    vi.useRealTimers();
  }
});

it("recovers an ordinary assignment after a completed automatic step on the same worker", async () => {
  const h = await scenario();
  await h.call(h.worker, "finish_task", { summary: "完成", objective_id: h.oid, task_id: "t1" });
  h.endTurn(h.worker);
  const location = {
    projectId: h.project.id,
    objectiveId: h.oid,
    taskId: "t1",
    updatedAt: h.objective().updatedAt,
  };
  const { version } = await h.manager.reviews.handle({ ...location, action: "inspect" });
  await h.manager.reviews.handle({
    ...location,
    action: "accept",
    version: version!,
    manual: true,
  });
  await tick();
  expect(h.objective().tasks[0].state).toBe("done");
  await withTask(h.call, h.lead);
  const ordinary = h.objectives().find((o) => o.id === "core/modules")!;
  h.send({
    action: "assign",
    objectiveId: ordinary.id,
    taskId: "t1",
    sessionId: h.worker.id,
    updatedAt: ordinary.updatedAt,
  });
  const back = h.restart(h.worker);
  vi.useFakeTimers();
  try {
    h.manager.recheckWorkers();
    await vi.advanceTimersByTimeAsync(45000);
    expect(h.session(back).sent).toHaveLength(1);
    expect(h.session(back).sent[0]).toContain("Carry on");
  } finally {
    vi.useRealTimers();
  }
});

it("waits for the next process before consuming a restart retry", async () => {
  const h = await scenario({ retries: 1, reassign: false });
  const old = h.session(h.worker);
  vi.spyOn(old, "abort").mockImplementation(() => {
    old.isRunning = false;
  });
  h.worker.abortAll("restart");
  await tick();
  expect(old.sent).toHaveLength(1);
  expect(h.team().recovery?.[h.oid]).toBeUndefined();
  const back = h.restart(h.worker);
  h.manager.recheckWorkers();
  await tick();
  expect(h.session(back).sent).toHaveLength(1);
  expect(h.team().recovery?.[h.oid]?.retries).toBe(1);
});

it("discards a stopped handoff so the next turn can ask again", async () => {
  const h = await scenario();
  await h.call(h.worker, "request_handoff", { summary: "旧交接" });
  vi.spyOn(h.session(h.worker), "abort").mockImplementation(() => {
    h.session(h.worker).isRunning = false;
  });
  h.worker.abortAll();
  await tick();
  expect(h.workers()).toHaveLength(1);
  await h.worker.sendMessage("按新要求交接");
  await h.call(h.worker, "request_handoff", { summary: "新交接" });
  h.endTurn(h.worker);
  await tick();
  expect(h.session(h.workers()[1]).sent[0]).toContain("新交接");
});

it("preserves a user question and never retries a failed user follow-up", async () => {
  const h = await scenario();
  h.session(h.worker).emit("event", { kind: "text_delta", content: "请选择登录渠道？" });
  h.endTurn(h.worker);
  await tick();
  h.manager.recheckWorkers();
  expect(h.manager.awaitsUser(h.worker)).toBe(true);
  expect(h.session(h.worker).sent).toHaveLength(1);
  await h.worker.sendMessage("先等我回复");
  await h.fail();
  expect(h.session(h.worker).sent).toHaveLength(2);
  expect(h.workers()).toHaveLength(1);
});

it("ordinary t2 failure must not hand off the unrelated automatic step", async () => {
  const h = await scenario({ retries: 0 });
  h.session(h.worker).emit("event", { kind: "text_delta", content: "Which login method?" });
  h.endTurn(h.worker);
  await tick();
  await withTask(h.call, h.lead);
  await h.call(h.lead, "add_items", { objective_id: "core/modules", tasks: ["ordinary step two"] });
  const ordinary = () => h.objectives().find((o) => o.id === "core/modules")!;
  h.send({
    action: "assign",
    objectiveId: ordinary().id,
    taskId: "t2",
    sessionId: h.worker.id,
    updatedAt: ordinary().updatedAt,
  });
  expect(h.session(h.worker).sent.at(-1)).toContain("ordinary step two");
  await h.fail(h.worker, "ordinary failure");
  expect(h.objective().tasks[0]).toMatchObject({ session: h.worker.id, state: "doing" });
});
it("replacement should receive the rework note", async () => {
  const h = await scenario({ retries: 0 });
  await h.call(h.worker, "finish_task", { summary: "ok", objective_id: h.oid, task_id: "t1" });
  h.endTurn(h.worker);
  const loc = {
    projectId: h.project.id,
    objectiveId: h.oid,
    taskId: "t1",
    updatedAt: h.objective().updatedAt,
  };
  const { version } = await h.manager.reviews.handle({ ...loc, action: "inspect" });
  const feedback = "Verify expired code R204";
  await h.manager.reviews.handle({ ...loc, action: "return", version: version!, feedback });
  expect(h.session(h.worker).sent.at(-1)).toContain(feedback);
  await h.fail();
  const next = h.workers()[1];
  expect(next).toBeDefined();
  expect(h.session(next).sent[0]).toContain(feedback);
  const dossier = (
    await h.manager.collaborate(h.project.id, { op: "task", objectiveId: h.oid, taskId: "t1" })
  ).task!;
  expect(dossier.rounds[0]).toMatchObject({ feedback, report: "ok" });
  expect(dossier.events.some((e) => e.kind === "rework" && e.detail === feedback)).toBe(true);
  expect(dossier.metrics?.reworks).toBe(1);
});

it("surfaces a held step and lets a developer choose a fresh worker exactly once", async () => {
  const h = await scenario({ retries: 0, reassign: false });
  await h.fail();
  const report = await h.manager.collaborate(h.project.id, { op: "incidents" });
  expect(report.incidents?.[0]).toMatchObject({
    kind: "派发受阻",
    objectiveId: h.oid,
    taskId: "t1",
  });
  const action = {
    op: "takeover" as const,
    objectiveId: h.oid,
    updatedAt: h.objective().updatedAt,
    model: h.worker.resolveAgent()!.info.model,
  };
  await h.manager.collaborate(h.project.id, action);
  expect(h.objective().tasks[0]).toMatchObject({ state: "doing", session: h.workers()[1].id });
  await expect(h.manager.collaborate(h.project.id, action)).rejects.toThrow();
  expect((await h.manager.collaborate(h.project.id, { op: "incidents" })).incidents).toEqual([]);
});

it("lead inspection keeps approvals versioned, adds verification after the whole plan and survives restart", async () => {
  const h = await scenario();
  const pid = h.project.id;
  const inspect = async () =>
    (await h.manager.collaborate(pid, { op: "inspectProject" })).management!;
  const report = await inspect();
  expect(report.mode).toBe("manual");
  expect(report.proposals[0]).toMatchObject({ state: "pending", role: "测试工程师" });
  expect((await inspect()).proposals).toHaveLength(1);
  expect(h.objectives()).toHaveLength(2);
  const id = report.proposals[0].id;
  await h.manager.collaborate(pid, { op: "resolveProposal", id, apply: true });
  expect(h.objectives().find((o) => o.id.endsWith("/t3"))?.dependsOn).toEqual([
    h.oid,
    "plan-abcdefgh/t2",
  ]);
  await expect(
    h.manager.collaborate(pid, { op: "resolveProposal", id, apply: true }),
  ).rejects.toThrow();
  const next = new ProjectManager(h.base, h.host);
  try {
    expect((await next.collaborate(pid, { op: "management" })).management!.proposals[0].state).toBe(
      "applied",
    );
  } finally {
    next.close();
  }
});
it("lead inspection separates assisted from autonomous mode, respects pauses and avoids repeat nudges", async () => {
  const h = await scenario();
  const pid = h.project.id;
  await h.manager.collaborate(pid, { op: "managePolicy", mode: "assisted", minutes: 5 });
  await h.manager.collaborate(pid, { op: "inspectProject" });
  expect(h.objectives()).toHaveLength(2);
  expect(h.session(h.lead).sent.at(-1)).toContain("巡检");
  const sent = h.session(h.lead).sent.length;
  h.endTurn(h.lead);
  await h.manager.collaborate(pid, { op: "inspectProject" });
  expect(h.session(h.lead).sent).toHaveLength(sent);
  await h.manager.collaborate(pid, { op: "managePolicy", mode: "autonomous", minutes: 5 });
  await h.manager.collaborate(pid, { op: "inspectProject" });
  expect(h.objectives()).toHaveLength(3);
  await h.manager.collaborate(pid, { op: "inspectProject" });
  expect(h.objectives()).toHaveLength(3);
});
it("lead inspection rejects stale adjustments after a change in plan state", async () => {
  const h = await scenario();
  const pid = h.project.id;
  const { management } = await h.manager.collaborate(pid, { op: "inspectProject" });
  const { livePlan } = await import("../../../shared/live-plan");
  const area = "plan-abcdefgh";
  h.send({
    action: "controlPlan",
    operation: "pause",
    area,
    basis: livePlan(area, h.team(), h.objectives()).basis,
  });
  await expect(
    h.manager.collaborate(pid, {
      op: "resolveProposal",
      id: management!.proposals[0].id,
      apply: true,
    }),
  ).rejects.toThrow(/暂停|变化/);
  expect(h.objectives()).toHaveLength(2);
});

it("lead inspection applies an approved Lead role adjustment only to unstarted steps", async () => {
  const h = await scenario();
  expect(await h.call(h.lead, "read_project_management", {})).toContain("注册表单");
  const a = {
    objective_id: "plan-abcdefgh/t2",
    kind: "changeRole",
    role: "全栈开发",
    text: "联调",
    reason: "需要同时验证两个端",
  };
  const suggestion = JSON.parse(await h.call(h.lead, "propose_plan_change", a)) as { id: string };
  expect(h.team().runs["plan-abcdefgh"].roles[a.objective_id]).toBe("后端开发");
  await h.manager.collaborate(h.project.id, {
    op: "resolveProposal",
    id: suggestion.id,
    apply: true,
  });
  expect(h.team().runs["plan-abcdefgh"].roles[a.objective_id]).toBe("全栈开发");
  await expect(
    h.call(h.lead, "propose_plan_change", { ...a, objective_id: h.oid }),
  ).rejects.toThrow(/未开工/);
});
it("lead inspection timer only runs after opt-in and respects the inspection cadence", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const h = await scenario();
    const read = async () =>
      (await h.manager.collaborate(h.project.id, { op: "management" })).management!;
    vi.advanceTimersByTime(30000);
    expect((await read()).reports).toHaveLength(0);
    await h.manager.collaborate(h.project.id, {
      op: "managePolicy",
      mode: "assisted",
      minutes: 15,
    });
    vi.advanceTimersByTime(30000);
    await vi.waitFor(async () => expect((await read()).reports).toHaveLength(1), { timeout: 3000 });
    vi.advanceTimersByTime(30000);
    await tick();
    expect((await read()).reports).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

const parseDiscussion = (value: string) => JSON.parse(value) as Discussion;
it("team discussions consult two roles sequentially and keep the replies on the task", async () => {
  const h = await scenario();
  const pid = h.project.id;
  const thread = parseDiscussion(
    await h.call(h.worker, "open_task_discussion", {
      objectiveId: h.oid,
      taskId: "t1",
      topic: "方案评审",
      body: "如何防止重复提交？",
    }),
  );
  await h.manager.collaborate(pid, {
    op: "discussions",
    command: { action: "review", id: thread.id, roles: ["架构师", "测试工程师"] },
  });
  for (const [i, text] of ["使用一次性令牌", "补测连续点击两次"].entries()) {
    await vi.waitFor(() => expect(h.workers()).toHaveLength(2 + i), { timeout: 2500 });
    const helper = h.workers()[1 + i];
    expect(h.session(helper).sent[0]).toContain("如何防止重复提交");
    h.session(helper).emit("event", { kind: "text_delta", content: text });
    h.endTurn(helper);
  }
  await vi.waitFor(
    async () => {
      const thread = (await h.manager.collaborate(pid, { op: "discussions" })).threads![0];
      expect(thread.posts.map((p) => p.body)).toEqual([
        "如何防止重复提交？",
        "使用一次性令牌",
        "补测连续点击两次",
      ]);
      expect(thread.reviewing).toBeFalsy();
    },
    { timeout: 2500 },
  );
  expect(h.objective().tasks[0].session).toBe(h.worker.id);
  expect(
    (await h.manager.collaborate(pid, { op: "task", objectiveId: h.oid, taskId: "t1" })).threads,
  ).toHaveLength(1);
});
it("team discussions record peer replies, save a pinned API contract and propose a dependent test", async () => {
  const h = await scenario({}, true);
  const pid = h.project.id;
  const peer = h.workers()[1];
  const thread = parseDiscussion(
    await h.call(h.worker, "open_task_discussion", {
      objectiveId: h.oid,
      taskId: "t1",
      topic: "接口约定",
      body: "请求字段应如何命名？",
    }),
  );
  const reply = parseDiscussion(
    await h.call(peer, "reply_task_discussion", { id: thread.id, body: "统一为 user_id" }),
  );
  expect(reply.posts.at(-1)!.author).toContain("后端开发");
  expect(await h.call(h.lead, "read_team_discussions", {})).toContain("统一为 user_id");
  const delegated = parseDiscussion(
    await h.call(peer, "propose_subtask", {
      id: thread.id,
      role: "测试工程师",
      text: "补测空 user_id",
    }),
  );
  expect(h.objectives()).toHaveLength(2);
  const proposal = (await h.manager.collaborate(pid, { op: "management" })).management!
    .proposals[0];
  expect(proposal.dependsOn).toEqual(["t1"]);
  await h.manager.collaborate(pid, { op: "resolveProposal", id: proposal.id, apply: true });
  expect(h.objectives().find((o) => o.id.endsWith("t3"))?.dependsOn).toEqual([h.oid]);
  const pin = {
    action: "conclude" as const,
    id: thread.id,
    body: "登录参数使用 user_id",
    last: delegated.posts.at(-1)!.id,
  };
  await expect(
    h.manager.collaborate(pid, {
      op: "discussions",
      command: { ...pin, last: reply.posts.at(-1)!.id },
    }),
  ).rejects.toThrow(/变化/);
  await h.manager.collaborate(pid, { op: "discussions", command: pin });
  expect((await h.manager.collaborate(pid, { op: "memory" })).items![0]).toMatchObject({
    pinned: true,
    category: "接口",
    body: pin.body,
  });
  await expect(
    h.call(h.worker, "reply_task_discussion", { id: thread.id, body: "还没完" }),
  ).rejects.toThrow(/结论/);
});

it("keeps user-requested quota retries out of automatic model takeover", async () => {
  const h = await scenario();
  h.endTurn(h.worker);
  await h.worker.sendMessage("继续修改注册逻辑");
  const agent = h.worker.resolveAgent()!;
  h.worker.pauseAgent(agent.info.id, Date.now() + 600000, true);
  await h.fail(h.worker, "usage limit");
  expect(agent.retryPending).toBe(true);
  await expect(
    h.manager.collaborate(h.project.id, {
      op: "takeover",
      objectiveId: h.oid,
      updatedAt: h.objective().updatedAt,
      model: agent.info.model,
    }),
  ).rejects.toThrow(/会话/);
  expect(h.workers()).toHaveLength(1);
  expect(
    (await h.manager.collaborate(h.project.id, { op: "incidents" })).incidents![0].canReplace,
  ).toBe(false);
});
it("lead inspection reports a new dispatch block even without an objective write", async () => {
  const h = await scenario();
  const pid = h.project.id;
  await h.manager.collaborate(pid, { op: "managePolicy", mode: "assisted", minutes: 5 });
  await h.manager.collaborate(pid, { op: "inspectProject" });
  h.endTurn(h.lead);
  h.team().runs["plan-abcdefgh"].held["plan-abcdefgh/t2"] = "模型暂不可用";
  await h.manager.collaborate(pid, { op: "inspectProject" });
  expect(h.session(h.lead).sent.at(-1)).toContain("模型暂不可用");
});
it("resubmits a previously dismissed explicit subtask proposal", async () => {
  const h = await scenario();
  const pid = h.project.id;
  const command = {
    action: "open" as const,
    topic: "测试补充" as const,
    objectiveId: h.oid,
    taskId: "t1",
    body: "补测验证码",
  };
  const t = (await h.manager.collaborate(pid, { op: "discussions", command })).threads![0];
  const add = () =>
    h.manager.collaborate(pid, {
      op: "discussions",
      command: { action: "delegate", id: t.id, role: "测试工程师", text: "测试验证码" },
    });
  const first = (await add()).threads![0].proposals![0];
  await h.manager.collaborate(pid, { op: "resolveProposal", id: first, apply: false });
  await add();
  const data = (await h.manager.collaborate(pid, { op: "management" })).management!;
  expect(data.proposals.filter((p) => p.state === "pending")).toHaveLength(1);
});
