import { it, expect, vi, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import * as repoReview from "../../src/repo/review";
import { setupProjects } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { livePlan } from "../../../shared/live-plan";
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

function configure(
  h: ReturnType<typeof scenario>,
  mode: string,
  critical: string[] = [],
  checks: object[] = [],
) {
  return h.send({
    action: "configureQuality",
    version: 0,
    mode,
    critical,
    checks,
    review: h.config.review,
  });
}
const delivery = {
  url: "http://localhost:8080/login",
  criteria: [{ text: "可以登录", passed: true }],
  issues: [],
};
async function submit(h: ReturnType<typeof scenario>, body: object = delivery) {
  await h.call(h.worker, "finish_task", { summary: "实现了登录", delivery: body });
  h.endTurn(h.worker);
}
it("discovers scripts, trials and persists project checks, runs automatic ones and archives preview evidence", async () => {
  const h = scenario(0, false, "");
  fs.writeFileSync(
    path.join(h.root, "package.json"),
    JSON.stringify({ scripts: { verify: 'node -p "42"', optional: 'node -e "process.exit(2)"' } }),
  );
  const catalog = h.send({ action: "qualityCatalog" });
  expect(catalog).toHaveProperty(
    "sources",
    expect.arrayContaining([expect.objectContaining({ id: "script:verify" })]),
  );
  const checks = [
    { source: "script:verify", name: "登录测试", automatic: true, timeout: 15 },
    { source: "script:optional", name: "浏览器回归", automatic: false, timeout: 10 },
  ];
  configure(h, "supervised", [], checks);
  expect(() => configure(h, "manual")).toThrow(/变化/);
  expect(() => h.send({ action: "tryCheck", source: "script:missing", version: 1 })).toThrow();
  h.send({ action: "tryCheck", source: "script:verify", version: 1 });
  await vi.waitFor(
    () => {
      const status = h.send({ action: "qualityCatalog" });
      expect(status).toHaveProperty("trial.state", "passed");
      expect(status).toHaveProperty("trial.output", expect.stringContaining("42"));
    },
    { timeout: 8500 },
  );
  await submit(h);
  await vi.waitFor(() => expect(h.current().status).toBe("done"), { timeout: 10000 });
  const receipt = h.send({ action: "deliveryPreview", objectiveId: h.current().id, taskId: "t1" });
  expect(receipt).toMatchObject({ preview: { delivery, automatic: true, report: "实现了登录" } });
  const data = receipt as unknown as { preview: { results: { name: string }[] } };
  expect(data.preview.results.map((r) => r.name)).toEqual(["Git 空白检查", "回归测试", "登录测试"]);
  expect(h.manager.list()[0].team?.quality?.checks).toEqual(checks);
}, 30000);
it("requires human sign-off on legacy reports while skipping optional checks", async () => {
  const h = scenario(0, false, "");
  configure(
    h,
    "supervised",
    [],
    [{ source: "node:test", name: "可选检查", timeout: 10, automatic: false }],
  );
  await h.finish();
  await h.wait("ready");
  const evidence = await h.inspect();
  expect(evidence.gate?.reason).toMatch(/清单/);
  expect(evidence.allPassed).toBe(true);
}, 20000);
it("keeps explicitly marked critical tasks in human review", async () => {
  const h = scenario(0, false, "");
  configure(h, "supervised", [h.current().id + "/t1"]);
  await submit(h);
  await h.wait("ready");
  expect((await h.inspect()).gate?.reason).toContain("关键");
  expect((await h.inspect()).delivery).toEqual(delivery);
}, 20000);
it("shows unmet criteria and screenshot evidence and does not auto-accept it", async () => {
  const h = scenario(0, false, "");
  configure(h, "supervised");
  const file = path.join(h.root, "before.png");
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  fs.writeFileSync(file, Buffer.from(png, "base64"));
  await submit(h, {
    ...delivery,
    before: "before.png",
    after: "https://example.org/after.png",
    issues: ["待补充"],
    criteria: [{ text: "短信重试", passed: false }],
  });
  await h.wait("ready");
  const result = await h.inspect();
  expect(result.delivery).toMatchObject({
    before: "data:image/png;base64," + png,
    after: "https://example.org/after.png",
    issues: ["待补充"],
  });
  expect(result.gate?.reason).toMatch(/未完成|问题/);
  expect(h.current().status).toBe("active");
}, 20000);
it("rejects an older team draft after changing acceptance settings", () => {
  const h = scenario();
  configure(h, "supervised");
  expect(() =>
    h.send({
      action: "configureTeam",
      qualityVersion: 0,
      config: { ...h.config, review: { ...h.config.review, enabled: false } },
    }),
  ).toThrow(/配置已变化/);
  expect(h.manager.list()[0].team?.quality?.mode).toBe("supervised");
});
it("lets a disabled reviewer disappear from the team", () => {
  const h = scenario();
  const review = { ...h.config.review, enabled: false };
  h.send({
    action: "configureTeam",
    config: {
      ...h.config,
      roles: h.config.roles.filter((r) => r.name !== review.reviewer),
      review,
    },
  });
  expect(() =>
    h.send({
      action: "configureQuality",
      version: 0,
      mode: "manual",
      checks: [],
      critical: [],
      review,
    }),
  ).not.toThrow();
});
it("keeps outdated AI verdicts out of manually overridden receipts", async () => {
  const h = scenario();
  await h.finish();
  await h.wait("reviewing");
  h.reply(JSON.stringify({ verdict: "pass", summary: "之前的版本", issues: [] }));
  await h.wait("ready");
  fs.writeFileSync(path.join(h.root, "example.ts"), "edited");
  const data = await h.inspect();
  expect(data.automation?.phase).toBe("manual");
  await h.manager.reviews.handle({
    ...h.locate(),
    action: "accept",
    manual: true,
    version: data.version!,
  });
  const receipt = h.send({ action: "deliveryPreview", objectiveId: h.current().id, taskId: "t1" });
  expect(receipt).toHaveProperty("preview.report", "已实现登录");
  expect(receipt).not.toHaveProperty("preview.ai.verdict");
}, 20000);

it("keeps autonomous plan sign-off for the last task with a summary of earlier deliveries", async () => {
  const h = scenario(0, false, "");
  configure(h, "autonomous");
  const first = h.current();
  h.send({
    action: "create",
    objectiveId: first.id,
    updatedAt: first.updatedAt,
    asStep: true,
    text: "登录联调",
  });
  await submit(h);
  await vi.waitFor(
    () => expect(h.objectives().find((o) => o.id === first.id)?.status).toBe("done"),
    { timeout: 10000 },
  );
  const live = livePlan(first.area, h.manager.list()[0].team!, h.objectives());
  expect(() =>
    h.send({
      action: "revisePlan",
      area: first.area,
      basis: live.basis,
      requirement: live.requirement,
      plan: { ...live.plan, steps: live.plan.steps.slice(0, 1) },
    }),
  ).toThrow(/整体验收/);
  const second = h.objectives().find((o) => o.id !== first.id)!;
  h.send({
    action: "assign",
    objectiveId: second.id,
    updatedAt: second.updatedAt,
    taskId: "t1",
    sessionId: h.worker.id,
  });
  await submit(h);
  const key = second.id + "/t1";
  await vi.waitFor(() => expect(h.manager.list()[0].team?.reviews?.[key]?.phase).toBe("ready"), {
    timeout: 10000,
  });
  const location = {
    projectId: h.locate().projectId,
    objectiveId: second.id,
    taskId: "t1",
    updatedAt: h.objectives().find((o) => o.id === second.id)!.updatedAt,
  };
  const data = await h.manager.reviews.handle({ ...location, action: "inspect" });
  expect(data.gate?.final).toMatchObject({
    title: "账户功能",
    requirement: "登录与退出",
  });
  expect(data.gate?.final?.steps).toContainEqual(
    expect.objectContaining({ text: "登录", report: "实现了登录" }),
  );
  await h.manager.reviews.handle({ ...location, action: "accept", version: data.version! });
  expect(h.objectives().every((o) => o.status === "done")).toBe(true);
}, 35000);
it("keeps previous automation settings manual if the project policy changes during AI review", async () => {
  const h = scenario();
  configure(h, "supervised");
  await submit(h);
  await h.wait("reviewing");
  h.send({
    action: "configureQuality",
    version: 1,
    mode: "manual",
    critical: [],
    checks: [],
    review: h.config.review,
  });
  h.reply(JSON.stringify({ verdict: "pass", summary: "通过", issues: [] }));
  await h.wait("manual");
  expect(h.current().tasks[0].state).toBe("review");
}, 20000);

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
