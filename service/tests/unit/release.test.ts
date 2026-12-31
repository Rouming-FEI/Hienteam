import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { expect, it, vi } from "vitest";
import { setupProjects } from "./projectHarness";
import { ProjectManager } from "../../src/project/manager";
import { collaborationOp, type CollaborationOp } from "../../src/project/collaboration";
import { taskRequest } from "../../src/project/task-board";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import type { ReleaseStatus } from "../../../shared/release";

const area = "plan-abcdefgh";
const key = area + "/t1/t1";
const verify = (s: ReleaseStatus) => ({ op: "verifyRelease" as const, area, version: s.version });
const deliver = (s: ReleaseStatus) => ({ op: "deliverRelease" as const, area, version: s.version });

interface SetupOptions {
  direct?: boolean;
  fixed?: string;
  workspace?: "managed" | "shared" | "external";
}

async function setup(
  body?: string,
  { direct = false, fixed, workspace = "managed" }: SetupOptions = {},
) {
  const h = setupProjects((root) =>
    fixed
      ? [
          {
            name: "服务端检查",
            root,
            command: ["node", "-e", fixed],
            timeout_seconds: 15,
          },
        ]
      : [],
  );
  const {
    project: { id: projectId },
    lead,
  } = h.create("demo");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();
  const write = (cwd: string, file: string, text: string) =>
    fs.writeFileSync(path.join(cwd, file), text);
  const op = (request: CollaborationOp) => h.manager.collaborate(projectId, request);
  const read = async () => (await op({ op: "releases" })).releases![0];
  const send = (data: object) => h.manager.changeTask(taskRequest.parse({ projectId, ...data }));
  const configure = (version: number) =>
    send({
      action: "configureQuality",
      mode: "manual",
      version,
      review: { enabled: false, reviewer: "", maxReworks: 0 },
      critical: [],
      checks: [{ name: "回归", source: "script:verify", timeout: 10, automatic: false }],
    });
  if (!direct) {
    git(h.root, "init", "-q", "-b", "main");
    git(h.root, "config", "user.name", "Demo");
    git(h.root, "config", "user.email", "demo@localhost");
    write(h.root, ".gitignore", "build/\n");
    if (body) {
      write(h.root, "package.json", JSON.stringify({ scripts: { verify: "node verify.cjs" } }));
      write(h.root, "verify.cjs", body);
      configure(0);
    }
    git(h.root, "add", ".");
    git(h.root, "commit", "-qm", "init");
  }
  send({
    action: "startPlan",
    worktrees: workspace === "managed",
    planId: "abcdefgh",
    requirement: "保存文件",
    plan: {
      title: "保存",
      steps: [{ id: "t1", role: "开发", text: "写入", dependsOn: [], direct }],
    },
  });
  await vi.waitFor(() => expect(h.workers()[0]).toBeDefined(), { timeout: 10000 });
  const locate = () => ({
    projectId,
    objectiveId: area + "/t1",
    taskId: "t1",
    updatedAt: h.objectives()[0].updatedAt,
  });
  let w = h.workers()[0];
  if (workspace === "external") {
    h.endTurn(w);
    send({ action: "pause", ...locate() });
    const cwd = path.join(h.base, "external");
    git(h.root, "worktree", "add", "-qb", "external", cwd);
    const spacing = vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
    try {
      await h.call(lead, "start_session", { title: "外部工作树", cwd, task: "准备环境" });
      w = h.workers().at(-1)!;
      h.endTurn(w);
      send({ action: "assign", ...locate(), sessionId: w.id });
    } finally {
      spacing.mockRestore();
    }
  }
  if (!direct) {
    write(w.cwd, "app.txt", "ready");
    git(w.cwd, "add", "app.txt");
    git(w.cwd, "commit", "-qm", "app");
  }
  await h.call(w, "finish_task", { summary: "完成" });
  h.endTurn(w);
  if (h.session(lead).isRunning) h.endTurn(lead);
  const locator = locate();
  const review = await h.manager.reviews.handle({ ...locator, action: "inspect" });
  await h.manager.reviews.handle({
    ...locator,
    action: "accept",
    manual: true,
    version: review.version!,
  });
  const merge = async () => {
    const preview = (await op({ op: "preview", key })).preview!;
    await op({ op: "merge", key, version: preview.version });
    return read();
  };
  const waitFor = async (state: ReleaseStatus["state"]) => {
    await vi.waitFor(async () => expect((await read()).state).toBe(state), {
      timeout: 10000,
      interval: 150,
    });
    return read();
  };
  return { ...h, op, projectId, git, w, merge, read, write, configure, waitFor, send };
}

it("requires explicit delivery with a fresh plan version even without Git", async () => {
  const h = await setup(undefined, { direct: true });
  const s = await h.read();
  expect(s).toMatchObject({ state: "unverified", canVerify: false, canDeliver: true });
  await h.op(deliver(s));
  expect(await h.read()).toMatchObject({ state: "delivered", receipt: { manual: true } });
  await expect(h.op(deliver(s))).rejects.toThrow();
  const o = h.objectives()[0];
  h.send({ action: "create", objectiveId: o.id, updatedAt: o.updatedAt, text: "补充说明" });
  expect(await h.read()).toMatchObject({ state: "stale", canDeliver: false });
}, 20000);

it("allows manual delivery in a shared directory that never used Git", async () => {
  const h = await setup(undefined, { direct: true, workspace: "shared" });
  await h.op(deliver(await h.read()));
  expect(await h.read()).toMatchObject({ state: "delivered", receipt: { manual: true } });
}, 20000);

it("requires the accepted commit from a user-created worktree before manual delivery", async () => {
  const h = await setup(undefined, { workspace: "external" });
  const status = await h.read();
  expect(status).toMatchObject({ branch: "main", approved: 1, checks: [] });
  await expect(h.op(deliver(status))).rejects.toThrow(/目标分支未包含/);
  expect((await h.read()).receipt).toBeUndefined();
  await h.op(deliver(await h.merge()));
  expect(await h.read()).toMatchObject({ state: "delivered", receipt: { manual: true } });
}, 30000);

it("blocks verification on a target missing the accepted worktree commit", async () => {
  const h = await setup("console.log('ready')", { workspace: "external" });
  await expect(h.op(verify(await h.read()))).rejects.toThrow(/目标分支未包含/);
  expect((await h.read()).receipt).toBeUndefined();
}, 30000);

it("keeps failed checks mandatory when the shared checkout disappears", async () => {
  const h = await setup("console.error('failed check'); process.exitCode = 7", {
    workspace: "shared",
  });
  await h.op(verify(await h.read()));
  const failed = await h.waitFor("failed");
  expect(failed.receipt?.results[0].output).toContain("failed check");
  fs.renameSync(h.root, path.join(h.base, "moved"));
  const missing = await h.read();
  expect(missing).toMatchObject({
    state: "stale",
    checks: ["回归"],
    canVerify: false,
    canDeliver: false,
  });
  await expect(h.op(deliver(missing))).rejects.toThrow();
  fs.mkdirSync(h.root);
  const empty = await h.read();
  expect(empty).toMatchObject({ checks: ["回归"], canVerify: false, canDeliver: false });
  await expect(h.op(deliver(empty))).rejects.toThrow();
}, 30000);

it("distinguishes approval, local merge, real checks and explicit delivery across restart", async () => {
  const h = await setup("console.log(require('node:fs').readFileSync('app.txt', 'utf8'))");
  const pending = await h.read();
  expect(pending).toMatchObject({ state: "pending", approved: 1, merged: 0, canVerify: false });
  await expect(h.op(verify(pending))).rejects.toThrow();
  const merged = await h.merge();
  expect(merged).toMatchObject({
    state: "unverified",
    merged: 1,
    canDeliver: false,
    branch: "main",
  });
  expect(merged.receipt).toBeUndefined();
  expect(collaborationOp.safeParse({ ...verify(merged), command: ["node", "other"] }).success).toBe(
    false,
  );
  await expect(h.op(deliver(merged))).rejects.toThrow();
  await h.op(verify(merged));
  const passed = await h.waitFor("verified");
  expect(passed.receipt?.results[0]).toMatchObject({ name: "回归", state: "passed" });
  expect(passed.receipt?.results[0].output).toContain("ready");
  await h.op(deliver(passed));
  h.manager.close();
  const restored = new ProjectManager(h.base, h.host);
  try {
    const read = async () =>
      (await restored.collaborate(h.projectId, { op: "releases" })).releases![0];
    expect(await read()).toMatchObject({
      state: "delivered",
      receipt: { manual: false, head: passed.head },
    });
    h.git(h.root, "checkout", "-qb", "other");
    expect(await read()).toMatchObject({ state: "stale", canDeliver: false, canVerify: false });
    h.git(h.root, "checkout", "-q", "main");
    expect((await read()).state).toBe("stale");
  } finally {
    restored.close();
  }
}, 30000);

it("blocks a failed release and invalidates its results after a config revision", async () => {
  const h = await setup("console.error('token=private-value'); process.exitCode = 7", {
    fixed: "require('./verify.cjs')",
  });
  await h.op(verify(await h.merge()));
  const failed = await h.waitFor("failed");
  expect(failed.receipt?.results[0].exitCode).toBe(7);
  expect(failed.receipt?.results[0].output).toContain("token=[已隐藏]");
  expect(failed.receipt?.results[0].output).not.toContain("private-value");
  await expect(h.op(deliver(failed))).rejects.toThrow();
  const repair = {
    action: "startPlan",
    planId: "repair01",
    requirement: "修复失败的回归检查",
    rework: { area, version: failed.version },
    plan: { title: "返工", steps: [{ id: "t1", role: "开发", text: "修正写入", dependsOn: [] }] },
  };
  h.send(repair);
  expect(h.manager.list()[0].team?.runs["plan-repair01"].reworkOf).toBe(area);
  h.configure(1);
  expect(await h.read()).toMatchObject({ state: "stale", configVersion: 2 });
  await expect(h.op(verify(failed))).rejects.toThrow();
  expect(() => h.send({ ...repair, planId: "repair02" })).toThrow(/来源已变化/);
}, 30000);

it("locks the checkout and discards success if the check changes the target", async () => {
  const h = await setup("require('node:fs').writeFileSync('app.txt','edited')");
  const status = await h.merge();
  const run = h.op(verify(status));
  await expect(h.op(verify(status))).rejects.toThrow();
  await run;
  const result = await h.waitFor("stale");
  expect(result.canDeliver).toBe(false);
  expect(result.receipt?.results[0].stale).toBe(true);
}, 30000);

it("previews ignored build files and rechecks paths and sessions before removal", async () => {
  const h = await setup();
  const merged = await h.merge();
  expect(merged.canDeliver).toBe(true);
  const inspect = async () => (await h.op({ op: "recyclePreview", key })).recycle!;
  const initial = await inspect();
  expect(initial.blockers).toEqual([]);
  fs.mkdirSync(path.join(h.w.cwd, "build"));
  h.write(h.w.cwd, "build/result.js", "keep me");
  h.write(h.w.cwd, "notes.txt", "draft");
  const blocked = await inspect();
  expect(blocked.files).toEqual(expect.arrayContaining(["!! build/result.js", "?? notes.txt"]));
  await expect(h.op({ op: "recycle", key, version: initial.version })).rejects.toThrow();
  expect(fs.readFileSync(path.join(h.w.cwd, "build/result.js"), "utf8")).toBe("keep me");
  expect(h.w.isArchived).toBe(false);
  h.w.projectLink!.unreported = true;
  expect((await inspect()).blockers.join("")).toContain(h.w.name);
}, 30000);

it("invalidates confirmation after a new commit on the same target branch", async () => {
  const h = await setup(undefined, { fixed: "console.log('server check')" });
  await h.op(verify(await h.merge()));
  const verified = await h.waitFor("verified");
  expect(verified.receipt?.results[0].output).toContain("server check");
  h.git(h.root, "commit", "-qm", "new head", "--allow-empty");
  await expect(h.op(deliver(verified))).rejects.toThrow();
  expect((await h.read()).state).toBe("stale");
}, 30000);

it("recovers an interrupted check on restart and never launches it again implicitly", async () => {
  const hold = "require('node:fs').watch('.', () => {})";
  const h = await setup(undefined, { fixed: hold });
  const merged = await h.merge();
  await h.op(verify(merged));
  expect(() => h.manager.setArchived(h.projectId, true)).toThrow();
  h.manager.close();
  const restored = new ProjectManager(h.base, h.host, [
    {
      name: "服务端检查",
      root: h.root,
      command: ["node", "-e", hold],
      timeout_seconds: 15,
    },
  ]);
  try {
    const status = (await restored.collaborate(h.projectId, { op: "releases" })).releases![0];
    expect(status).toMatchObject({ state: "interrupted", canDeliver: false, canVerify: true });
    expect(status.receipt?.results[0].state).toBe("interrupted");
    restored.setArchived(h.projectId, true);
    await expect(restored.collaborate(h.projectId, verify(status))).rejects.toThrow(/归档/);
  } finally {
    restored.close();
  }
}, 30000);
