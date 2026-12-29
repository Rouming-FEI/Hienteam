import { it, expect, vi, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { setupProjects, withTask, tick } from "./projectHarness";
import { WorkerScheduler } from "../../src/project/worker-scheduler";
import { ProjectManager } from "../../src/project/manager";
import type { CollaborationOp } from "../../src/project/collaboration";

afterEach(() => vi.restoreAllMocks());
function demo() {
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects();
  const {
    lead,
    project: { id },
  } = h.create("sample");
  const op = (request: CollaborationOp) => h.manager.collaborate(id, request);
  return { ...h, op, lead, id };
}
it("shares curated memory and settled decisions with a new worker and keeps edits project-local", async () => {
  const h = demo();
  const saved = await h.op({
    op: "saveMemory",
    category: "接口",
    title: "登录",
    body: "使用 /v2/login",
    pinned: true,
  });
  const entry = saved.items![0];
  await withTask(h.call, h.lead);
  await h.call(h.lead, "add_items", {
    objective_id: "core/modules",
    decisions: ["使用哪种协议？"],
  });
  await h.call(h.lead, "update_item", {
    objective_id: "core/modules",
    item_id: "d1",
    outcome: "HTTPS",
  });
  expect((await h.op({ op: "timeline" })).timeline!.slice(0, 2)).toMatchObject([
    { kind: "resolved", detail: "HTTPS" },
    { kind: "decision", title: "使用哪种协议？" },
  ]);
  await h.call(h.lead, "start_session", { title: "client", cwd: ".", task: "登录" });
  const w = h.workers()[0];
  expect(h.session(w).panelTools!.instructions).toContain("/v2/login");
  expect(h.session(w).panelTools!.instructions).toContain("HTTPS");
  expect(await h.call(w, "read_project_memory", { query: "登录" })).toContain("/v2/login");
  const other = h.create("other");
  expect((await h.manager.collaborate(other.project.id, { op: "memory" })).items).toEqual([]);
  await h.op({
    op: "saveMemory",
    id: entry.id,
    version: entry.version,
    category: "接口",
    title: "登录",
    body: "已更新",
    pinned: false,
  });
  await expect(h.op({ op: "deleteMemory", id: entry.id, version: entry.version })).rejects.toThrow(
    /更新/,
  );
  expect(await h.call(w, "read_project_memory", { query: "登录" })).toContain("已更新");
  const restored = new ProjectManager(h.base, h.host);
  try {
    expect(
      (await restored.collaborate(h.id, { op: "memory" })).items!.some((i) => i.body === "已更新"),
    ).toBe(true);
  } finally {
    restored.close();
  }
});
it("sends a directed collaboration request to the selected peer only", async () => {
  const h = demo();
  for (const title of ["frontend", "backend"])
    await h.call(h.lead, "start_session", { title, cwd: ".", task: title });
  const [a, b] = h.workers();
  h.endTurn(a);
  h.session(b).emit("event", {
    kind: "tool_use",
    toolName: "mcp__panel__finish_task",
    toolUseId: "t1",
    content: "**finish_task**",
  });
  h.endTurn(b);
  expect(h.manager.awaitsUser(b)).toBe(false);
  await h.call(a, "request_collaboration", { session_id: b.id, text: "确认 DTO" });
  expect(h.session(b).sent.at(-1)).toContain("确认 DTO");
  expect(h.session(a).sent).toHaveLength(1);
  await expect(
    h.call(a, "request_collaboration", { session_id: a.id, text: "self" }),
  ).rejects.toThrow();
  await expect(
    h.op({ op: "notify", sessionId: h.create("other").lead.id, text: "wrong" }),
  ).rejects.toThrow();
});
it("keeps a worker question outstanding until the user answers it", async () => {
  const h = demo();
  for (const title of ["frontend", "backend"])
    await h.call(h.lead, "start_session", { title, cwd: ".", task: title });
  const [a, b] = h.workers();
  await tick();
  await expect(h.op({ op: "notify", sessionId: b.id, text: "协助检查" })).rejects.toThrow(/忙/);
  h.session(b).emit("event", { kind: "text_delta", content: "A 还是 B？" });
  h.endTurn(b);
  expect(h.manager.awaitsUser(b)).toBe(true);
  await expect(
    h.call(a, "request_collaboration", { session_id: b.id, text: "确认接口" }),
  ).rejects.toThrow(/回复/);
  expect(h.manager.awaitsUser(b)).toBe(true);
});

it("attributes only the reply delta, including usage after submission, and keeps it across restart", async () => {
  const h = demo();
  await withTask(h.call, h.lead);
  await h.call(h.lead, "start_session", { title: "a", cwd: ".", task: "unrelated" });
  const [w] = h.workers();
  const session = h.session(w);
  session.usage.input_tokens = 400;
  session.usage.cache_read_tokens = 80;
  h.endTurn(w);
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  clock.mockReturnValue(start);
  h.manager.changeTask({
    action: "assign",
    projectId: h.id,
    objectiveId: "core/modules",
    taskId: "t1",
    updatedAt: h.objectives()[0].updatedAt,
    sessionId: w.id,
  });
  const reply = w.resolveAgent()!.currentMsg!;
  session.emit("event", { kind: "retry", content: "retry" });
  session.emit("event", { kind: "tool_use", toolUseId: "x", content: "Read" });
  session.emit("event", { kind: "tool_result", toolUseId: "x", content: "ok" });
  await h.call(w, "finish_task", { summary: "ready" });
  session.usage.input_tokens += 12;
  session.usage.output_tokens += 6;
  session.usage.cache_read_tokens += 40;
  clock.mockReturnValue(start + 2100);
  h.endTurn(w);
  h.manager.resources.finish(reply);
  const back = new ProjectManager(h.base, h.host);
  try {
    const metrics = (await back.collaborate(h.id, { op: "metrics" })).metrics!;
    expect(metrics.resources?.filter((r) => r.sessionId === w.id)).toMatchObject([
      { input: 400, cacheRead: 80 },
      {
        key: "core/modules/t1",
        input: 12,
        output: 6,
        cacheRead: 40,
        durationMs: 2100,
        tools: 1,
        retries: 1,
        model: reply.model,
      },
    ]);
    expect(metrics.resources?.find((r) => r.input === 400)?.key).toBeUndefined();
  } finally {
    back.close();
  }
});

it("keeps ambiguous shared work in the project exactly once", async () => {
  const h = demo();
  await withTask(h.call, h.lead);
  const objective_id = "core/modules";
  await h.call(h.lead, "add_items", { objective_id, tasks: ["test"] });
  await h.call(h.lead, "start_session", {
    title: "a",
    cwd: ".",
    task: "first",
    objective_id,
    task_id: "t1",
  });
  const [w] = h.workers();
  h.endTurn(w);
  h.manager.changeTask({
    action: "assign",
    projectId: h.id,
    objectiveId: objective_id,
    taskId: "t2",
    updatedAt: h.objectives()[0].updatedAt,
    sessionId: w.id,
  });
  h.session(w).usage.output_tokens = 52;
  h.endTurn(w);
  const rows = (await h.op({ op: "metrics" })).metrics!.resources!;
  expect(rows.filter((r) => r.output)).toMatchObject([{ output: 52, shared: true }]);
  expect(rows.find((r) => r.output)?.key).toBeUndefined();
});

it("keeps each contributor's execution time on reassignment", async () => {
  const h = demo();
  await withTask(h.call, h.lead);
  const clock = vi.spyOn(Date, "now");
  const start = Date.now() + 100;
  clock.mockReturnValue(start);
  await h.call(h.lead, "start_session", {
    title: "a",
    cwd: ".",
    task: "first",
    objective_id: "core/modules",
    task_id: "t1",
  });
  await h.call(h.lead, "start_session", { title: "b", cwd: ".", task: "second" });
  const [a, b] = h.workers();
  h.session(a).usage.input_tokens = 32;
  h.endTurn(a);
  h.endTurn(b);
  const target = () => ({
    projectId: h.id,
    objectiveId: "core/modules",
    taskId: "t1",
    updatedAt: h.objectives()[0].updatedAt,
  });
  clock.mockReturnValue(start + 90000);
  h.manager.changeTask({ ...target(), action: "pause" });
  h.manager.changeTask({ ...target(), action: "assign", sessionId: b.id });
  h.session(b).usage.input_tokens = 71;
  h.endTurn(b);
  const rows = (await h.op({ op: "metrics" })).metrics!.resources!;
  expect(rows.filter((r) => r.key === "core/modules/t1")).toMatchObject([
    { sessionId: a.id, input: 32 },
    { sessionId: b.id, input: 71 },
  ]);
  clock.mockReturnValue(start + 100000);
  expect((await h.op({ op: "metrics" })).metrics!.tasks[0]).toMatchObject({
    durationMs: 100000,
    sessionId: b.id,
    contributions: [
      { sessionId: a.id, durationMs: 90000 },
      { sessionId: b.id, durationMs: 10000 },
    ],
  });
});

it("starts timing on first dispatch after editing a todo and preserves elapsed time over pauses", async () => {
  const h = demo();
  await withTask(h.call, h.lead);
  const objective_id = "core/modules";
  await h.call(h.lead, "update_item", { objective_id, item_id: "t1", text: "updated spec" });
  const clock = vi.spyOn(Date, "now");
  const start = Date.now() + 100;
  clock.mockReturnValue(start);
  await h.call(h.lead, "start_session", {
    title: "first",
    task: "implement",
    cwd: ".",
    objective_id,
    task_id: "t1",
  });
  const w = h.workers()[0];
  h.endTurn(w);
  const target = () => ({
    projectId: h.id,
    objectiveId: objective_id,
    taskId: "t1",
    updatedAt: h.objectives()[0].updatedAt,
  });
  clock.mockReturnValue(start + 2500);
  h.manager.changeTask({ ...target(), action: "pause" });
  clock.mockReturnValue(start + 7500);
  h.manager.changeTask({ ...target(), action: "assign", sessionId: w.id });
  clock.mockReturnValue(start + 10000);
  expect((await h.op({ op: "metrics" })).metrics!.tasks).toMatchObject([
    { title: "updated spec", state: "doing", durationMs: 5000 },
  ]);
});
it("tracks active execution excluding review, counts manual rework once and reads cumulative usage once", async () => {
  const h = demo();
  await withTask(h.call, h.lead);
  const clock = vi.spyOn(Date, "now");
  const start = Date.now() + 100;
  clock.mockReturnValue(start);
  await h.call(h.lead, "start_session", {
    title: "api",
    cwd: ".",
    task: "implement",
    objective_id: "core/modules",
    task_id: "t1",
  });
  const w = h.workers()[0];
  const finish = async () => {
    await h.call(w, "finish_task", { summary: "ready" });
    h.endTurn(w);
  };
  const decide = async (action: "accept" | "return") => {
    const key = {
      projectId: h.id,
      objectiveId: "core/modules",
      taskId: "t1",
      updatedAt: h.objectives()[0].updatedAt,
    };
    const { version } = await h.manager.reviews.handle({ ...key, action: "inspect" });
    await h.manager.reviews.handle(
      action === "return"
        ? { ...key, action, version: version!, feedback: "修复" }
        : { ...key, action, version: version!, manual: true },
    );
  };
  clock.mockReturnValue(start + 2000);
  await h.call(w, "report_progress", { text: "接口签名已确定" });
  await finish();
  vi.spyOn(w, "deliver").mockImplementationOnce(() => {
    throw Error("delivery unavailable");
  });
  await expect(decide("return")).rejects.toThrow("delivery unavailable");
  const restored = await h.manager.reviews.handle({
    action: "inspect",
    projectId: h.id,
    objectiveId: "core/modules",
    taskId: "t1",
    updatedAt: h.objectives()[0].updatedAt,
  });
  expect(restored.report).toBe("ready");
  expect((await h.op({ op: "metrics" })).metrics!.tasks[0]).toMatchObject({
    reworks: 0,
    submissions: 1,
    state: "review",
  });
  clock.mockReturnValue(start + 9000);
  await decide("return");
  clock.mockReturnValue(start + 10000);
  h.session(w).usage.output_tokens = 11;
  await finish();
  clock.mockReturnValue(start + 15000);
  await decide("accept");
  clock.mockRestore();
  const feed = (await h.op({ op: "timeline" })).timeline!;
  expect(feed.filter((e) => e.taskId === "t1").map((e) => e.kind)).toEqual([
    "done",
    "submitted",
    "rework",
    "submitted",
    "report",
    "started",
  ]);
  expect(feed.find((e) => e.kind === "report")).toMatchObject({
    detail: "接口签名已确定",
    sessionId: w.id,
  });
  expect(feed[1]).toMatchObject({ detail: "ready", title: "implement" });
  expect(new Set(feed.map((e) => e.id)).size).toBe(feed.length);
  expect(h.manager.list()[0].timelineVersion).toBe(feed[0].id);
  h.session(w).usage.input_tokens = 13;
  h.session(w).usage.output_tokens = 5;
  for (let i = 0; i < 2; i++) {
    const data = (await h.op({ op: "metrics" })).metrics!;
    expect(data.resources?.filter((r) => r.rework)).toMatchObject([
      { key: "core/modules/t1", output: 11, durationMs: 1000 },
    ]);
    expect(data.tasks[0]).toMatchObject({
      durationMs: 3000,
      reworks: 1,
      submissions: 2,
      accepted: true,
      sessionId: w.id,
    });
    expect(data.usage.find((u) => u.id === w.id)).toMatchObject({ input: 13, output: 5 });
  }
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();
function repository() {
  const h = demo();
  const { root } = h;
  const commit = (cwd: string, text: string, file = "shared.txt") => {
    fs.writeFileSync(path.join(cwd, file), text + "\n");
    git(cwd, "add", file);
    git(cwd, "commit", "-qm", text);
  };
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Demo");
  git(root, "config", "user.email", "demo@localhost");
  commit(root, "base");
  const cwd = path.join(h.base, "feature");
  git(root, "worktree", "add", "-qb", "feature", cwd);
  commit(cwd, "feature");
  const accept = async () => {
    await withTask(h.call, h.lead);
    await h.call(h.lead, "start_session", {
      title: "feature",
      cwd,
      task: "implement",
      objective_id: "core/modules",
      task_id: "t1",
    });
    const w = h.workers()[0];
    await h.call(w, "finish_task", { summary: "done" });
    h.endTurn(w);
    const key = {
      projectId: h.id,
      objectiveId: "core/modules",
      taskId: "t1",
      updatedAt: h.objectives()[0].updatedAt,
    };
    const { version } = await h.manager.reviews.handle({ ...key, action: "inspect" });
    await h.manager.reviews.handle({ ...key, action: "accept", version: version!, manual: true });
  };
  return { ...h, commit, cwd, accept };
}
it("retains the accepted commit and contributor when the Worker stops reporting", async () => {
  const h = repository();
  await h.accept();
  const w = h.workers()[0];
  h.manager.setReporting(w.id, false);
  const result = (await h.op({ op: "metrics" })).metrics!;
  expect(result.tasks).toMatchObject([{ sessionId: w.id, accepted: true }]);
  expect(result.historical).toBe(0);
  const key = (await h.op({ op: "git" })).accepted![0].key;
  expect((await h.op({ op: "preview", key })).preview!.canMerge).toBe(true);
}, 20000);

it("detects overlapping edits and previews conflicts without changing either checkout", async () => {
  const h = repository();
  h.commit(h.root, "main");
  await h.accept();
  const head = git(h.root, "rev-parse", "HEAD");
  const status = await h.op({ op: "git" });
  expect(status.trees).toHaveLength(2);
  const key = status.accepted![0].key;
  const preview = (await h.op({ op: "preview", key })).preview!;
  expect(preview.conflicts).toContain("shared.txt");
  expect(preview.canMerge).toBe(false);
  expect(git(h.root, "rev-parse", "HEAD")).toBe(head);
  fs.writeFileSync(path.join(h.root, "shared.txt"), "local");
  expect((await h.op({ op: "git" })).overlaps).toContain("shared.txt");
  expect((await h.op({ op: "diff", key })).patch?.diff).toContain("+feature");
}, 20000);
it("merges the reviewed commit only after a fresh preview and refuses subsequent changes", async () => {
  const h = repository();
  await expect(h.op({ op: "preview", key: "core/modules/t1" })).rejects.toThrow();
  await h.accept();
  const key = (await h.op({ op: "git" })).accepted![0].key;
  const preview = (await h.op({ op: "preview", key })).preview!;
  expect(preview.canMerge).toBe(true);
  h.commit(h.root, "unrelated", "readme.md");
  await expect(h.op({ op: "merge", key, version: preview.version })).rejects.toThrow(/更新|变化/);
  const fresh = (await h.op({ op: "preview", key })).preview!;
  await h.op({ op: "merge", key, version: fresh.version });
  expect(fs.readFileSync(path.join(h.root, "shared.txt"), "utf8")).toContain("feature");
  expect(git(h.root, "status", "--porcelain")).toBe("");
  expect((await h.op({ op: "preview", key })).preview?.canMerge).toBe(false);
  h.commit(h.cwd, "not reviewed");
  await expect(h.op({ op: "merge", key, version: fresh.version })).rejects.toThrow();
}, 30000);
