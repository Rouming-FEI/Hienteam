import { it, expect, vi, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import * as repoReview from "../../src/repo/review";
import { setupProjects } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { builtInTeams } from "../../../shared/teams";

afterEach(() => vi.restoreAllMocks());

function scenario(maxReworks = 1, fail = false, reviewer = "代码审查员") {
  const startSlot = vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects((root) => [
    {
      root,
      name: "回归测试",
      command: [
        process.execPath,
        "-e",
        fail ? "console.error('missing logout');process.exit(2)" : "console.log('suite ok')",
      ],
      timeout_seconds: 10,
    },
  ]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", h.root, ...args], { windowsHide: true });
  git("init", "-q");
  git(
    "-c",
    "user.name=demo",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  fs.writeFileSync(path.join(h.root, "example.ts"), "export const loggedIn=true;\n");
  const {
    project: { id: projectId },
  } = h.create("demo");
  const send = (v: object) => h.manager.changeTask(taskRequest.parse({ projectId, ...v }));
  const config = { ...builtInTeams[0], review: { enabled: true, reviewer, maxReworks } };
  send({ action: "configureTeam", config });
  send({
    action: "startPlan",
    planId: "abcdefgh",
    requirement: "登录与退出",
    plan: {
      title: "账户功能",
      steps: [{ id: "t1", role: "前端开发", text: "登录", dependsOn: [] }],
    },
  });
  const worker = h.workers()[0];
  const current = () => h.objectives()[0];
  const phase = () => h.manager.list()[0].team?.reviews?.[current().id + "/t1"];
  const wait = async (state: string) =>
    vi.waitFor(() => expect(phase()?.phase).toBe(state), { timeout: 10000, interval: 50 });
  const finish = async () => {
    await h.call(worker, "finish_task", {
      summary: "已实现登录",
      objective_id: current().id,
      task_id: "t1",
    });
    h.endTurn(worker);
  };
  const reply = (result: string) => {
    const reviewer = h.workers().at(-1)!;
    expect(reviewer.id).not.toBe(worker.id);
    expect(h.session(reviewer).sent[0]).toContain("loggedIn");
    expect(h.session(reviewer).sent[0]).toContain("回归测试");
    h.session(reviewer).emit("event", { kind: "text_delta", content: result });
    h.endTurn(reviewer);
  };
  const locate = () => ({
    projectId,
    objectiveId: current().id,
    taskId: "t1",
    updatedAt: current().updatedAt,
  });
  const inspect = () => h.manager.reviews.handle({ ...locate(), action: "inspect" });
  return {
    ...h,
    worker,
    finish,
    phase,
    wait,
    current,
    reply,
    inspect,
    locate,
    send,
    config,
    startSlot,
  };
}

it("runs every preset before a separate reviewer and still waits for human acceptance", async () => {
  const h = scenario();
  await h.finish();
  await h.wait("reviewing");
  h.reply(JSON.stringify({ verdict: "pass", summary: "检查未发现问题", issues: [] }));
  await h.wait("ready");
  const data = await h.inspect();
  expect(data.results?.map((c) => c.state)).toEqual(["passed", "passed"]);
  expect(data.automation?.ai?.summary).toBe("检查未发现问题");
  const feed = (await h.manager.collaborate(h.locate().projectId, { op: "timeline" })).timeline!;
  expect(feed.filter((e) => e.kind === "ai").map((e) => e.detail)).toEqual([
    "通过 · 检查未发现问题",
  ]);
  expect(feed.filter((e) => e.kind === "check")).toHaveLength(2);
  expect(h.current().tasks[0].state).toBe("review");
  await h.manager.reviews.handle({ ...h.locate(), action: "accept", version: data.version! });
  expect(h.current().status).toBe("done");
}, 20000);

it("keeps the same submission when a sibling task is added during review", async () => {
  const h = scenario();
  await h.finish();
  await h.wait("reviewing");
  h.send({
    action: "create",
    objectiveId: h.current().id,
    updatedAt: h.current().updatedAt,
    text: "补充样式",
  });
  h.reply(JSON.stringify({ verdict: "pass", summary: "通过", issues: [] }));
  await vi.waitFor(() => expect(h.phase()?.phase).not.toBe("reviewing"), { timeout: 5000 });
  expect(h.phase()?.phase).toBe("ready");
}, 20000);

it("supports checks without an AI role or automatic returns", async () => {
  const h = scenario(0, false, "");
  await h.finish();
  await h.wait("ready");
  expect(h.workers()).toHaveLength(1);
  expect((await h.inspect()).allPassed).toBe(true);
}, 20000);

it("removes the pending reviewer prompt when the developer takes over during start spacing", async () => {
  const h = scenario();
  h.startSlot.mockImplementationOnce((w) => {
    w.pauseAgent(w.resolveAgent()!.info.id, Date.now() + 60000);
    return 60000;
  });
  await h.finish();
  await h.wait("reviewing");
  const reviewer = h.workers().at(-1)!;
  expect(reviewer.messages.some((m) => m.status === "queued")).toBe(true);
  const data = await h.inspect();
  await h.manager.reviews.handle({ ...h.locate(), action: "takeover", version: data.version! });
  reviewer.endPause(reviewer.resolveAgent()!.info.id);
  expect(h.session(reviewer).sent).toHaveLength(0);
  expect(reviewer.messages.some((m) => m.status === "queued")).toBe(false);
}, 20000);

it("holds rework while the reviewer’s original Worker is assigned to another task", async () => {
  const h = scenario();
  await h.finish();
  await h.wait("reviewing");
  h.send({
    action: "create",
    objectiveId: h.current().id,
    updatedAt: h.current().updatedAt,
    text: "第二项",
  });
  const other = h.current().tasks[1];
  h.send({
    action: "assign",
    sessionId: h.worker.id,
    objectiveId: h.current().id,
    updatedAt: h.current().updatedAt,
    taskId: other.id,
  });
  h.endTurn(h.worker);
  h.reply(JSON.stringify({ verdict: "changes", summary: "未完成", issues: ["需要调整"] }));
  await vi.waitFor(() => expect(h.phase()?.phase).not.toBe("reviewing"), { timeout: 5000 });
  expect(h.phase()?.phase).toBe("waiting");
  expect(h.current().tasks.map((t) => t.state)).toEqual(["review", "doing"]);
  h.send({
    action: "pause",
    objectiveId: h.current().id,
    updatedAt: h.current().updatedAt,
    taskId: other.id,
  });
  await h.wait("returned");
}, 20000);

it("clears an earlier verdict on resubmission after automation has been switched off", async () => {
  const h = scenario(0, false, "");
  await h.finish();
  await h.wait("ready");
  const data = await h.inspect();
  await h.manager.reviews.handle({
    ...h.locate(),
    action: "return",
    feedback: "修改",
    version: data.version!,
  });
  h.send({
    action: "configureTeam",
    config: { ...h.config, review: { ...h.config.review, enabled: false } },
  });
  await h.finish();
  expect(h.phase()).toBeUndefined();
}, 20000);

it("does not use a newer revision for a submission queued behind another check in that checkout", async () => {
  const h = scenario(0, false, "");
  const snapshot = vi.spyOn(repoReview, "snapshot");
  const run = h.manager.reviews.batch.bind(h.manager.reviews);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(h.manager.reviews, "batch").mockImplementationOnce(async (...args) => {
    await gate;
    return run(...args);
  });
  await h.finish();
  await h.wait("testing");
  h.send({
    action: "startPlan",
    planId: "ijklmnop",
    requirement: "第二项",
    plan: {
      title: "第二项",
      steps: [{ id: "t1", role: "前端开发", text: "第二项", dependsOn: [] }],
    },
  });
  const w = h.workers().at(-1)!;
  await h.call(w, "finish_task", {
    summary: "第二项",
    objective_id: "plan-ijklmnop/t1",
    task_id: "t1",
  });
  h.endTurn(w);
  await Promise.resolve();
  for (const result of snapshot.mock.results) if (result.type === "return") await result.value;
  fs.writeFileSync(path.join(h.root, "example.ts"), "export const loggedIn=false;\n");
  release();
  const state = () => h.manager.list()[0].team?.reviews?.["plan-ijklmnop/t1/t1"];
  await vi.waitFor(() => expect(["manual", "ready"]).toContain(state()?.phase), { timeout: 10000 });
  expect(state()?.phase).toBe("manual");
}, 20000);

it("returns the failing log to the original worker, retains history and stops at the limit", async () => {
  const h = scenario(1, true);
  await h.finish();
  await h.wait("returned");
  expect(h.workers()).toHaveLength(1);
  expect(h.session(h.worker).sent.at(-1)).toContain("missing logout");
  expect(h.current().tasks[0].state).toBe("doing");
  await h.finish();
  await h.wait("manual");
  expect(h.phase()?.history).toHaveLength(1);
  expect(h.phase()?.message).toContain("上限");
  expect(h.current().tasks[0].state).toBe("review");
}, 30000);

it("sends concrete review issues back, then rejects a malformed second verdict", async () => {
  const h = scenario(3);
  await h.finish();
  await h.wait("reviewing");
  h.reply(
    JSON.stringify({
      verdict: "changes",
      summary: "退出未实现",
      issues: ["example.ts 缺少退出路径"],
    }),
  );
  await h.wait("returned");
  expect(h.session(h.worker).sent.at(-1)).toContain("example.ts 缺少退出路径");
  await h.finish();
  await h.wait("reviewing");
  expect(h.session(h.workers().at(-1)!).sent[0]).toContain("example.ts 缺少退出路径");
  expect(h.session(h.workers().at(-1)!).sent[0]).toContain("登录与退出");
  h.reply("looks fine");
  await h.wait("manual");
  expect(h.phase()?.history).toHaveLength(1);
  expect(h.current().tasks[0].state).toBe("review");
}, 30000);

it("hands changed code back to the developer and discards a late verdict after cancellation", async () => {
  const h = scenario();
  await h.finish();
  await h.wait("reviewing");
  fs.writeFileSync(path.join(h.root, "example.ts"), "export const loggedIn=false;\n");
  h.reply(JSON.stringify({ verdict: "changes", summary: "应修改", issues: ["过期意见"] }));
  await h.wait("manual");
  expect(h.phase()?.history).toHaveLength(0);
  const data = await h.inspect();
  await h.manager.reviews.handle({ ...h.locate(), action: "automate", version: data.version! });
  await h.wait("reviewing");
  const next = await h.inspect();
  await h.manager.reviews.handle({ ...h.locate(), action: "takeover", version: next.version! });
  expect(h.phase()?.phase).toBe("manual");
  expect(h.current().tasks[0].state).toBe("review");
}, 30000);
