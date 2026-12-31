import { afterEach, expect, it, vi } from "vitest";
import { builtInTeams } from "../../../shared/teams";
import { MODEL_OPTIONS } from "../../src/config/presets";
import { ProjectManager } from "../../src/project/manager";
import { taskRequest } from "../../src/project/task-board";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { setupProjects, tick } from "./projectHarness";

afterEach(() => vi.restoreAllMocks());
async function scenario(isolated = false) {
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects();
  const { project, lead } = h.create("sample");
  const projectId = project.id;
  const send = (body: object) => h.manager.changeTask(taskRequest.parse({ projectId, ...body }));
  send({
    action: "configureTeam",
    config: {
      ...builtInTeams[0],
      roles: builtInTeams[0].roles.map((r) =>
        isolated && r.name === "前端开发" ? { ...r, tools: "isolated" } : r,
      ),
      concurrency: 2,
      coordination: {
        enabled: true,
        retries: 0,
        reassign: true,
        stallMinutes: 5,
        fallbackModel: MODEL_OPTIONS.find((m) => m.id.startsWith("claude"))!.id,
      },
    },
  });
  send({
    action: "startPlan",
    planId: "abcdefgh",
    automatic: true,
    requirement: "修复重复提交",
    plan: {
      title: "登录",
      steps: [{ id: "t1", role: "前端开发", text: "禁止连续点击", dependsOn: [] }],
    },
  });
  await tick();
  const worker = h.workers()[0];
  const history = (manager = h.manager) =>
    manager.changeTask({
      action: "handoffHistory",
      projectId,
      objectiveId: "plan-abcdefgh/t1",
      taskId: "t1",
    });
  return { ...h, worker, history, lead };
}

it("scopes automatic recovery to the isolated role's task", async () => {
  const h = await scenario(true);
  const id = "plan-abcdefgh/t1";
  await h.call(h.lead, "write_objective", { id, context: "另一项开发中" });
  await h.call(h.lead, "add_items", { objective_id: id, decisions: ["使用哪个框架？"] });
  await h.call(h.worker, "report_progress", { text: "已添加提交锁" });
  h.session(h.worker).isRunning = false;
  h.session(h.worker).emit("event", { kind: "error", content: "offline" });
  await tick();
  const receiver = h.workers()[1];
  expect(receiver.projectLink?.isolated).toBe(true);
  const prompt = h.session(receiver).sent[0];
  expect(prompt).toContain("已添加提交锁");
  expect(prompt).not.toMatch(/另一项开发中|使用哪个框架/);
  expect(await h.call(receiver, "current_task")).not.toMatch(/另一项开发中|使用哪个框架/);
});

it.each(["failure", "context", "quota", "missing"])(
  "retains %s handoff scope without copying credentials or private replies",
  async (kind) => {
    const h = await scenario();
    const { worker } = h;
    await h.call(worker, "report_progress", { text: "已加锁 token=topsecret" });
    if (kind === "missing") {
      h.host.removeWorkspace(worker.id);
      h.manager.recheckWorkers();
    } else {
      if (kind === "quota")
        worker.pauseAgent(worker.resolveAgent()!.info.id, Date.now() + 600000, true);
      h.session(worker).emit("event", { kind: "text_delta", content: "不要转发这段私有回复" });
      h.session(worker).isRunning = false;
      h.session(worker).emit("event", {
        kind: "error",
        content: kind === "context" ? "context_length_exceeded" : "offline Bearer topsecret",
      });
    }
    await tick();
    const receiver = h.workers().at(-1)!;
    expect(receiver.id).not.toBe(worker.id);
    const prompt = h.session(receiver).sent[0];
    expect(prompt).toContain("已加锁");
    expect(prompt).toContain("finish_task");
    expect(prompt).not.toMatch(/topsecret|不要转发/);
    expect(h.history()).toMatchObject({
      records: [
        {
          kind,
          version: 1,
          from: worker.id,
          to: receiver.id,
          task: "禁止连续点击",
          evidence: [],
          scope: { files: null },
        },
      ],
    });
    expect(JSON.stringify(h.history())).not.toMatch(/topsecret|不要转发/);
  },
);

it("preserves assistance and a later Worker-requested transfer as separate versions across reload", async () => {
  const h = await scenario();
  const response = h.call(h.worker, "request_role_help", {
    role: "测试工程师",
    question: "如何验证？",
  });
  await tick();
  const helper = h.workers()[1];
  expect(h.session(helper).sent[0]).toContain("修复重复提交");
  expect(h.history()).toMatchObject({
    records: [{ kind: "assistance", to: helper.id, assistance: { state: "working" } }],
  });
  h.session(helper).emit("event", { kind: "text_delta", content: "模拟连点 password=topsecret" });
  h.endTurn(helper);
  expect(await response).not.toContain("topsecret");
  await h.call(h.worker, "request_handoff", { summary: "补充回归用例" });
  h.endTurn(h.worker);
  await tick();
  const receiver = h.workers().at(-1)!;
  expect(h.session(receiver).sent[0]).toContain("模拟连点");
  expect(h.session(receiver).sent[0]).toContain("补充回归用例");
  h.manager.close();
  const back = new ProjectManager(h.base, h.host);
  try {
    const history = h.history(back);
    if (history.action !== "handoffHistory") throw Error("Missing handoff history");
    expect(history).toMatchObject({
      records: [
        {
          kind: "requested",
          version: 2,
          from: h.worker.id,
          to: receiver.id,
          advice: [expect.stringContaining("模拟连点")],
        },
        {
          kind: "assistance",
          version: 1,
          from: h.worker.id,
          to: helper.id,
          assistance: { state: "answered" },
        },
      ],
    });
    expect(history.records[1].assistance?.answer).toContain("模拟连点");
    expect(JSON.stringify(history)).not.toContain("topsecret");
  } finally {
    back.close();
  }
});
