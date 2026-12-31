import { it, vi, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { setupProjects, tick } from "./projectHarness";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { taskRequest } from "../../src/project/task-board";
import type { CollaborationOp } from "../../src/project/collaboration";
import { ProjectManager } from "../../src/project/manager";
import { TeamStore } from "../../src/project/teams";
import { builtInTeams } from "../../../shared/teams";
import { livePlan, reviewAgain } from "../../../shared/live-plan";
import type { Workspace } from "../../src/workspace/workspace";

afterEach(() => vi.restoreAllMocks());
function scenario() {
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects();
  const {
    project: { id: projectId },
    lead,
  } = h.create("sample");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8" }).trim();
  const commit = (cwd: string, file: string, value: string) => {
    fs.writeFileSync(path.join(cwd, file), value + "\n");
    git(cwd, "add", file);
    git(cwd, "commit", "-qm", "change");
  };
  git(h.root, "init", "-q", "-b", "main");
  git(h.root, "config", "user.name", "Demo");
  git(h.root, "config", "user.email", "demo@localhost");
  git(h.root, "config", "core.autocrlf", "false");
  commit(h.root, "app.txt", "initial");
  const initial = git(h.root, "rev-parse", "HEAD");
  const send = (value: object) => h.manager.changeTask(taskRequest.parse({ projectId, ...value }));
  const start = (worktrees: boolean, parallel = false, automatic = true) =>
    send({
      action: "startPlan",
      planId: "abcdefgh",
      automatic,
      worktrees,
      requirement: "小应用",
      plan: {
        title: "新功能",
        steps: [
          { id: "t1", role: "后端开发", text: "接口", dependsOn: [] },
          { id: "t2", role: "前端开发", text: "页面", dependsOn: parallel ? [] : ["t1"] },
          { id: "t3", role: "架构师", text: "交付说明", dependsOn: ["t1", "t2"], direct: true },
        ],
      },
    });
  const op = (request: CollaborationOp) => h.manager.collaborate(projectId, request);
  const locate = (i: number) => {
    const objectiveId = "plan-abcdefgh/t" + i;
    const o = h.objectives().find((o) => o.id === objectiveId)!;
    return { projectId, objectiveId, taskId: "t1", updatedAt: o.updatedAt };
  };
  const worker = async (i: number) => {
    let w: Workspace | undefined;
    await vi.waitFor(
      () => {
        const o = h.objectives().find((o) => o.id === locate(i).objectiveId)!;
        w = h.workers().find((w) => w.id === o.tasks[0].session);
        expect(w).toBeDefined();
      },
      { timeout: 12000 },
    );
    return w!;
  };
  const finish = async (w: Workspace) => {
    await h.call(w, "finish_task", { summary: "完成" });
    h.endTurn(w);
  };
  const inspect = (i: number) => h.manager.reviews.handle({ ...locate(i), action: "inspect" });
  const accept = async (i: number) => {
    const { version } = await inspect(i);
    return h.manager.reviews.handle({
      ...locate(i),
      action: "accept",
      manual: true,
      version: version!,
    });
  };
  return {
    ...h,
    projectId,
    lead,
    git,
    commit,
    initial,
    send,
    start,
    op,
    locate,
    worker,
    finish,
    inspect,
    accept,
  };
}
function coordinatedPlan(worktrees: boolean) {
  const h = scenario();
  h.send({
    action: "configureTeam",
    config: {
      ...builtInTeams[0],
      coordination: {
        enabled: true,
        retries: 0,
        reassign: true,
        stallMinutes: 30,
        fallbackModel: "",
      },
    },
  });
  h.start(worktrees);
  return h;
}
it.each(["pauseDispatch", "controlPlan"])(
  "retains the worktree prepared during %s and reuses it on resume",
  async (action) => {
    const h = scenario();
    const area = "plan-abcdefgh";
    const key = area + "/t1/t1";
    const pause = (paused: boolean) => {
      if (action === "pauseDispatch") h.send({ action, paused });
      else {
        const { basis } = livePlan(area, h.manager.list()[0].team!, h.objectives());
        h.send({ action, area, basis, operation: paused ? "pause" : "resume" });
      }
    };
    h.start(true);
    await Promise.resolve();
    pause(true);
    await vi.waitFor(() => expect(h.manager.list()[0].team?.trees?.[key]?.phase).toBe("active"), {
      timeout: 12000,
    });
    const prepared = new TeamStore(h.base).get(h.projectId)!.trees![key];
    expect(h.workers()).toHaveLength(0);
    expect(h.git(prepared.cwd, "branch", "--show-current")).toBe(prepared.branch);
    pause(false);
    expect((await h.worker(1)).cwd).toBe(prepared.cwd);
    expect(h.git(h.root, "branch", "--list", "hienteam/*", "--format=%(refname:short)")).toBe(
      prepared.branch,
    );
  },
  30000,
);

it("automatically reassigns in the original worktree without losing unfinished edits", async () => {
  const h = coordinatedPlan(true);
  const first = await h.worker(1);
  fs.writeFileSync(path.join(first.cwd, "pending.txt"), "uncommitted");
  h.session(first).isRunning = false;
  h.session(first).emit("event", { kind: "error", content: "disconnected" });
  await tick();
  const next = await h.worker(1);
  expect(next.id).not.toBe(first.id);
  expect(next.cwd).toBe(first.cwd);
  expect(fs.readFileSync(path.join(next.cwd, "pending.txt"), "utf8")).toBe("uncommitted");
  expect(h.objectives().find((o) => o.id === h.locate(2).objectiveId)?.tasks[0].state).toBe("todo");
}, 30000);
it("hands off in a manually assigned worktree even without plan-managed trees", async () => {
  const h = coordinatedPlan(false);
  h.endTurn(await h.worker(1));
  h.send({ action: "pause", ...h.locate(1) });
  const cwd = path.join(h.base, "external");
  h.git(h.root, "worktree", "add", "-q", "-b", "external", cwd);
  await h.call(h.lead, "start_session", { title: "外部工作树", cwd, task: "准备环境" });
  const worker = h.workers().at(-1)!;
  h.endTurn(worker);
  h.send({ action: "assign", ...h.locate(1), sessionId: worker.id });
  fs.writeFileSync(path.join(cwd, "pending.txt"), "draft");
  await h.call(worker, "request_handoff", { summary: "保留草稿" });
  h.endTurn(worker);
  const next = await h.worker(1);
  expect(next.id).not.toBe(worker.id);
  expect(next.cwd).toBe(worker.cwd);
  expect(fs.readFileSync(path.join(next.cwd, "pending.txt"), "utf8")).toBe("draft");
}, 30000);
it("holds a supervised worktree for merge before releasing its dependents", async () => {
  const h = scenario();
  h.send({
    action: "configureQuality",
    version: 0,
    mode: "supervised",
    review: { enabled: true, reviewer: "", maxReworks: 0 },
    checks: [],
    critical: [],
  });
  h.start(true);
  const w = await h.worker(1);
  h.commit(w.cwd, "foo.ts", "ready");
  await h.call(w, "finish_task", {
    summary: "done",
    delivery: { criteria: [{ text: "checked", passed: true }], issues: [] },
  });
  h.endTurn(w);
  const key = h.locate(1).objectiveId + "/t1";
  await vi.waitFor(
    () => expect(new TeamStore(h.base).get(h.projectId)?.trees?.[key]?.phase).toBe("pending"),
    { timeout: 12000 },
  );
  expect(h.workers()).toHaveLength(1);
  expect(h.git(h.root, "rev-parse", "HEAD")).toBe(h.initial);
  expect((await h.inspect(1)).pendingMerge).toBe(true);
  const preview = (await h.op({ op: "preview", key })).preview!;
  await h.op({ op: "merge", key, version: preview.version });
  expect(h.git((await h.worker(2)).cwd, "show", "HEAD:foo.ts")).toBe("ready");
}, 35000);
it("invalidates overall sign-off when an accepted branch with the same summary is replaced", async () => {
  const h = scenario();
  h.start(true, true);
  const a = await h.worker(1),
    b = await h.worker(2);
  const area = "plan-abcdefgh";
  const live = livePlan(area, new TeamStore(h.base).get(h.projectId)!, h.objectives());
  h.send({
    action: "revisePlan",
    area,
    basis: live.basis,
    requirement: live.requirement,
    plan: { ...live.plan, steps: live.plan.steps.slice(0, 2) },
  });
  h.commit(a.cwd, "first.ts", "v1");
  h.commit(b.cwd, "second.ts", "v1");
  await h.finish(a);
  await h.accept(1);
  await h.finish(b);
  h.send({
    action: "configureQuality",
    version: 0,
    mode: "autonomous",
    review: { enabled: true, reviewer: "", maxReworks: 0 },
    critical: [],
    checks: [],
  });
  const original = await h.inspect(2);
  expect(original.gate?.final).toBeDefined();
  const version = (await h.inspect(1)).version!;
  await h.manager.reviews.handle({ ...h.locate(1), action: "return", feedback: "修改", version });
  h.commit(a.cwd, "first.ts", "v2");
  await h.finish(a);
  await vi.waitFor(
    () =>
      expect(
        new TeamStore(h.base).get(h.projectId)?.reviews?.[h.locate(1).objectiveId + "/t1"]?.phase,
      ).toBe("ready"),
    { timeout: 12000 },
  );
  await h.accept(1);
  expect((await h.inspect(2)).version).not.toBe(original.version);
  await expect(
    h.manager.reviews.handle({
      ...h.locate(2),
      action: "accept",
      manual: true,
      version: original.version!,
    }),
  ).rejects.toThrow();
}, 45000);

it("requires a suspended checkout to pick up the new review commit before resume", async () => {
  const h = scenario();
  h.start(true);
  const area = "plan-abcdefgh";
  const read = () => livePlan(area, new TeamStore(h.base).get(h.projectId)!, h.objectives());
  const deliver = async (i: number) => {
    const w = await h.worker(i);
    h.commit(w.cwd, "change" + i + ".ts", "ready");
    await h.finish(w);
    await h.accept(i);
    const key = h.locate(i).objectiveId + "/t1";
    const preview = (await h.op({ op: "preview", key })).preview!;
    await h.op({ op: "merge", key, version: preview.version });
  };
  await deliver(1);
  const paused = await h.worker(2);
  h.endTurn(paused);
  h.send({ action: "pause", ...h.locate(2) });
  const live = read();
  h.send({
    action: "revisePlan",
    area,
    basis: live.basis,
    requirement: "重新验证接口",
    plan: reviewAgain(live, live.plan, "t1"),
  });
  await deliver(4);
  const resume = () => h.send({ action: "assign", ...h.locate(2), sessionId: paused.id });
  expect(resume).toThrow(/同步/);
  h.git(paused.cwd, "merge", "--ff-only", "main");
  expect(resume).not.toThrow();
  expect(h.git(paused.cwd, "show", "HEAD:change4.ts")).toBe("ready");
}, 45000);

it("keeps a revised plan paused through merge and dispatches the new queue with the merged base", async () => {
  const h = scenario();
  h.start(true);
  const first = await h.worker(1);
  const area = "plan-abcdefgh";
  const read = () => livePlan(area, new TeamStore(h.base).get(h.projectId)!, h.objectives());
  const control = (operation: string) =>
    h.send({ action: "controlPlan", area, basis: read().basis, operation });
  control("pause");
  h.commit(first.cwd, "server.ts", "delivered");
  await h.finish(first);
  await h.accept(1);
  const pending = read();
  expect(pending.locked.t1).toBe("待合并");
  const newStep = { id: "t4", text: "补充接口文档", role: "架构师", dependsOn: ["t1"] };
  const plan = {
    title: "交付",
    steps: pending.plan.steps
      .map((t) => (t.id === "t2" ? { ...t, dependsOn: ["t4"] } : t))
      .concat(newStep),
  };
  h.send({ action: "revisePlan", area, basis: pending.basis, requirement: "补充文档", plan });
  const key = area + "/t1/t1";
  const preview = (await h.op({ op: "preview", key })).preview!;
  await h.op({ op: "merge", key, version: preview.version });
  await tick();
  expect(h.workers()).toHaveLength(1);
  control("resume");
  const docs = await h.worker(4);
  expect(h.git(docs.cwd, "show", "HEAD:server.ts")).toBe("delivered");
  expect(h.workers()).toHaveLength(2);
  expect(h.objectives().find((o) => o.id === area + "/t2")?.tasks[0].state).toBe("todo");
}, 45000);

it("keeps committed changes in the main checkout's review and whitespace check", async () => {
  const h = scenario();
  h.start(false);
  const w = await h.worker(1);
  h.commit(w.cwd, "app.txt", "bad   ");
  await h.finish(w);
  const data = await h.inspect(1);
  expect(data.tree?.base).toBe(h.initial);
  expect(data.tree?.diff).toContain("+bad");
  await h.manager.reviews.handle({
    ...h.locate(1),
    action: "run",
    checkId: "git",
    version: data.version!,
  });
  await vi.waitFor(async () => expect((await h.inspect(1)).check?.state).toBe("failed"), {
    timeout: 6000,
    interval: 250,
  });
  expect((await h.op({ op: "timeline" })).timeline![0]).toMatchObject({
    kind: "check",
    detail: "Git 空白检查 · 未通过",
  });
}, 30000);
it("isolates siblings, waits for both merges and reclaims only the delivered checkout", async () => {
  const h = scenario();
  h.start(true, true);
  const a = await h.worker(1),
    b = await h.worker(2);
  expect(new Set([a.cwd, b.cwd, h.root]).size).toBe(3);
  h.commit(a.cwd, "api.ts", "api");
  h.commit(b.cwd, "ui.ts", "ui");
  await h.finish(a);
  await h.finish(b);
  expect((await h.inspect(1)).tree?.diff).not.toContain("ui.ts");
  await h.accept(1);
  await h.accept(2);
  const timeline = async () => (await h.op({ op: "timeline" })).timeline!;
  expect((await timeline()).filter((e) => e.kind === "pending")).toHaveLength(2);
  expect((await timeline()).some((e) => e.kind === "done" || e.kind === "merged")).toBe(false);
  const key = "plan-abcdefgh/t1/t1";
  expect(new TeamStore(h.base).get(h.projectId)?.trees?.[key].phase).toBe("pending");
  const merge = async (key: string) => {
    const p = (await h.op({ op: "preview", key })).preview!;
    expect(p.canMerge).toBe(true);
    await h.op({ op: "merge", key, version: p.version });
  };
  await expect(h.op({ op: "recycle", key })).rejects.toThrow();
  await merge(key);
  await tick();
  expect(
    (await timeline()).filter((e) => e.kind === "done" || e.kind === "merged").map((e) => e.kind),
  ).toEqual(["merged"]);
  expect(h.workers()).toHaveLength(2);
  h.manager.forget(b);
  await merge("plan-abcdefgh/t2/t1");
  const next = await h.worker(3);
  expect(next.cwd).toBe(h.root);
  expect(fs.existsSync(path.join(next.cwd, "api.ts"))).toBe(true);
  expect(fs.existsSync(path.join(next.cwd, "ui.ts"))).toBe(true);
  await h.finish(next);
  await h.accept(3);
  fs.writeFileSync(path.join(a.cwd, "scratch"), "keep");
  await expect(h.op({ op: "recycle", key })).rejects.toThrow();
  fs.unlinkSync(path.join(a.cwd, "scratch"));
  await h.op({ op: "recycle", key });
  expect(fs.existsSync(a.cwd)).toBe(false);
  expect(fs.existsSync(b.cwd)).toBe(true);
  expect((await h.op({ op: "diff", key })).patch?.diff).toContain("+api");
  expect((await h.op({ op: "metrics" })).metrics?.tasks.filter((t) => t.accepted)).toHaveLength(3);
}, 60000);
it("keeps a manual code handoff pending across restart, then starts the next branch exactly once", async () => {
  const h = scenario();
  h.start(true, false, false);
  const a = await h.worker(1);
  const launch = {
    action: "launchStep" as const,
    projectId: h.projectId,
    objectiveId: "plan-abcdefgh/t2",
  };
  h.commit(a.cwd, "api.ts", "from api");
  await h.finish(a);
  await h.accept(1);
  expect(() => h.send(launch)).toThrow(/前置/);
  const key = "plan-abcdefgh/t1/t1";
  const locator = h.locate(1);
  h.manager.close();
  const restored = new ProjectManager(h.base, h.host);
  // The harness binds addAgent to the original manager. Reattach it like a server restart.
  vi.spyOn(h.manager, "toolsFor").mockImplementation((w) => restored.toolsFor(w));
  try {
    const evidence = await restored.reviews.handle({ ...locator, action: "inspect" });
    expect(evidence.pendingMerge).toBe(true);
    const op = (request: CollaborationOp) => restored.collaborate(h.projectId, request);
    const preview = (await op({ op: "preview", key })).preview!;
    await op({ op: "merge", key, version: preview.version });
    expect(h.workers()).toHaveLength(1);
    restored.changeTask(launch);
    restored.changeTask(launch);
    await vi.waitFor(() => expect(h.workers()).toHaveLength(2), { timeout: 10000 });
    expect(h.git(h.workers()[1].cwd, "show", "HEAD:api.ts")).toBe("from api");
  } finally {
    restored.close();
  }
}, 45000);

it("keeps unassigned code tasks on the worktree delivery path", async () => {
  const h = scenario();
  h.start(true, true, false);
  const first = await h.worker(1);
  const item = { objective_id: h.locate(2).objectiveId, item_id: "t1" };
  await expect(h.call(first, "update_item", { ...item, state: "doing" })).rejects.toThrow(
    /独立工作树/,
  );
  await expect(h.call(h.lead, "update_item", { ...item, state: "done" })).rejects.toThrow(
    /独立工作树/,
  );
  expect(h.objectives().find((o) => o.id === item.objective_id)?.tasks[0].state).toBe("todo");
}, 20000);

it("starts a manual direct report in the project after code delivery without a shared Worker", async () => {
  const h = scenario();
  h.start(true, false, false);
  const launch = (i: number) =>
    h.send({ action: "launchStep", objectiveId: h.locate(i).objectiveId });
  const first = await h.worker(1);
  expect(() => launch(3)).toThrow(/前置/);
  for (const i of [1, 2]) {
    if (i === 2) launch(i);
    const w = i === 1 ? first : await h.worker(i);
    h.commit(w.cwd, "code" + i + ".ts", "ready");
    await h.finish(w);
    await h.accept(i);
    const key = h.locate(i).objectiveId + "/t1";
    const preview = (await h.op({ op: "preview", key })).preview!;
    await h.op({ op: "merge", key, version: preview.version });
  }
  launch(3);
  expect((await h.worker(3)).cwd).toBe(h.root);
  expect(() => launch(3)).toThrow();
}, 60000);

it("pins the target even when a plan opens with a direct report", async () => {
  const h = scenario();
  h.send({
    action: "startPlan",
    planId: "abcdefgh",
    worktrees: true,
    automatic: true,
    requirement: "分析",
    plan: {
      title: "方案",
      steps: [
        { id: "t1", role: "架构师", text: "设计", dependsOn: [], direct: true },
        { id: "t2", role: "开发", text: "实现", dependsOn: ["t1"] },
      ],
    },
  });
  const w = await h.worker(1);
  h.git(h.root, "checkout", "-qb", "unrelated");
  await h.finish(w);
  await h.accept(1);
  const plan = () => new TeamStore(h.base).get(h.projectId)?.runs["plan-abcdefgh"];
  await vi.waitFor(() => expect(plan()?.target).toBeTruthy(), { timeout: 5000 });
  expect(plan()?.target).toBe("main");
  await vi.waitFor(() => expect(plan()?.held["plan-abcdefgh/t2"]).toMatch(/main/), {
    timeout: 5000,
  });
  expect(h.workers()).toHaveLength(1);
}, 20000);

it("does not deliver an uncommitted local merge and can reconcile it later", async () => {
  const h = scenario();
  h.start(true, false, false);
  const w = await h.worker(1);
  h.commit(w.cwd, "impl.ts", "feature");
  await h.finish(w);
  await h.accept(1);
  h.commit(h.root, "other.ts", "concurrent");
  h.git(h.root, "config", "branch.main.mergeOptions", "--no-commit");
  const key = h.locate(1).objectiveId + "/t1";
  const merge = async () =>
    h.op({ op: "merge", key, version: (await h.op({ op: "preview", key })).preview!.version });
  await expect(merge()).rejects.toThrow(/合并/);
  const phase = () => new TeamStore(h.base).get(h.projectId)?.trees?.[key]?.phase;
  expect(phase()).toBe("pending");
  expect(h.objectives().find((o) => o.id === h.locate(1).objectiveId)?.status).toBe("active");
  h.git(h.root, "commit", "-qm", "finish merge");
  await merge();
  expect(phase()).toBe("merged");
}, 30000);

it("requires an explicit retry after a worktree cannot be provisioned", async () => {
  const h = scenario();
  h.git(h.root, "checkout", "--detach", "-q");
  expect(() => h.start(true)).toThrow(/目标分支/);
  expect(h.objectives()).toHaveLength(0);
  h.git(h.root, "checkout", "main", "-q");
  const blocker = path.join(h.base, ".hienteam-worktrees");
  fs.writeFileSync(blocker, "occupied");
  h.start(true);
  const held = () =>
    new TeamStore(h.base).get(h.projectId)?.runs["plan-abcdefgh"].held["plan-abcdefgh/t1"];
  await vi.waitFor(() => expect(held()).toBeTruthy(), { timeout: 6000 });
  expect(h.workers()).toHaveLength(0);
  fs.unlinkSync(blocker);
  h.send({ action: "pauseDispatch", paused: true });
  h.send({ action: "retryDispatch", objectiveId: "plan-abcdefgh/t1" });
  await tick();
  expect(h.workers()).toHaveLength(0);
  h.send({ action: "pauseDispatch", paused: false });
  const w = await h.worker(1);
  expect(w.cwd).not.toBe(h.root);
  expect(held()).toBeUndefined();
}, 20000);

it("rejects dirty code, supports another review after acceptance and checks the target branch", async () => {
  const h = scenario();
  h.start(true);
  const a = await h.worker(1);
  expect(a.cwd).not.toBe(h.root);
  fs.writeFileSync(path.join(a.cwd, "app.txt"), "draft");
  await h.finish(a);
  await expect(h.accept(1)).rejects.toThrow(/提交/);
  h.commit(a.cwd, "app.txt", "ready");
  await h.accept(1);
  const key = "plan-abcdefgh/t1/t1";
  expect((await h.inspect(1)).pendingMerge).toBe(true);
  h.git(h.root, "checkout", "-qb", "other");
  await expect(h.op({ op: "preview", key })).rejects.toThrow(/目标/);
  h.git(h.root, "checkout", "-q", "main");
  const version = (await h.inspect(1)).version!;
  await h.manager.reviews.handle({ ...h.locate(1), action: "return", feedback: "修改", version });
  await expect(h.op({ op: "preview", key })).rejects.toThrow();
  h.commit(a.cwd, "app.txt", "revised");
  await h.finish(a);
  await h.accept(1);
  const p = (await h.op({ op: "preview", key })).preview!;
  await h.op({ op: "merge", key, version: p.version });
  const b = await h.worker(2);
  expect(h.git(b.cwd, "show", "HEAD:app.txt")).toBe("revised");
}, 60000);
