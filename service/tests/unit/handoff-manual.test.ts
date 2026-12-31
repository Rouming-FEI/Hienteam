import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { setupProjects, tick, withTask } from "./projectHarness";
import { WorkerScheduler } from "../../src/project/worker-scheduler";

afterEach(() => vi.restoreAllMocks());
async function manual(isolated = false) {
  vi.spyOn(WorkerScheduler.prototype, "spaceStart").mockReturnValue(0);
  const h = setupProjects();
  const { project, lead } = h.create("test");
  await withTask(h.call, lead);
  const objectiveId = "core/modules";
  const task = { projectId: project.id, objectiveId, taskId: "t1" };
  const key = () => ({ ...task, updatedAt: h.objectives()[0].updatedAt });
  const worker = async (title: string, isolated: boolean) => {
    await h.call(lead, "start_session", { title, cwd: ".", task: "setup", isolated });
    const w = h.workers().at(-1)!;
    h.endTurn(w);
    await tick();
    return w;
  };
  const a = await worker("原作者", false),
    b = await worker("接手者", isolated);
  const assign = (sessionId: string) =>
    h.manager.changeTask({ ...key(), action: "assign", sessionId });
  const pause = () => h.manager.changeTask({ ...key(), action: "pause" });
  const history = () => h.manager.changeTask({ ...task, action: "handoffHistory" });
  return { ...h, lead, task, assign, pause, history, a, b };
}

it.each(["start_session", "assign"])(
  "limits isolated %s handoffs to task details but keeps the full journal",
  async (route) => {
    const h = await manual(true);
    const objective_id = h.task.objectiveId;
    await h.call(h.lead, "add_items", {
      objective_id,
      tasks: ["document"],
      decisions: ["which std?", "which compiler?"],
    });
    await h.call(h.lead, "update_item", { objective_id, item_id: "d1", outcome: "ISO draft" });
    await h.call(h.lead, "write_objective", { id: objective_id, context: "lexer half done" });
    h.assign(h.a.id);
    await h.call(h.a, "report_progress", { text: "scanner ready" });
    h.endTurn(h.a);
    h.pause();
    if (route === "assign") h.assign(h.b.id);
    else
      await h.call(h.lead, "start_session", {
        title: "接手者",
        cwd: ".",
        task: "continue",
        objective_id,
        task_id: h.task.taskId,
        isolated: true,
      });
    const receiver = h.workers().at(-1)!;
    const prompt = h.session(receiver).sent.at(-1)!;
    expect(prompt).toContain("implement");
    expect(prompt).toContain("scanner ready");
    expect(prompt).not.toMatch(/document|which std|ISO draft|which compiler|lexer half done/);
    expect(h.history()).toMatchObject({
      records: [
        {
          to: receiver.id,
          progress: ["lexer half done", expect.stringContaining("scanner ready")],
          decisions: [{ question: "which std?", outcome: "ISO draft" }],
          issues: [expect.stringContaining("which compiler?")],
        },
      ],
    });
  },
);

it("copies task-specific evidence and file scope only after delivery, ignoring resumes and failed deliveries", async () => {
  const h = await manual();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: h.root, windowsHide: true, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-qm",
    "base",
  );
  const base = git("rev-parse", "HEAD");
  await h.call(h.lead, "add_items", {
    objective_id: h.task.objectiveId,
    decisions: ["兼容性？", "还支持旧版？"],
  });
  await h.call(h.lead, "update_item", {
    objective_id: h.task.objectiveId,
    item_id: "d1",
    outcome: "保留 ABI",
  });
  h.assign(h.a.id);
  await tick();
  await h.call(h.a, "report_progress", { text: "入口已迁移" });
  fs.writeFileSync(path.join(h.root, "example.cpp"), "// sample\n");
  const session = h.session(h.a);
  vi.spyOn(session, "abort").mockImplementation(() => {
    queueMicrotask(() => {
      session.isRunning = false;
    });
  });
  h.pause();
  expect(() => h.assign(h.a.id)).toThrow("Worker 正忙");
  await vi.waitFor(() => expect(h.a.isQuiet).toBe(true));
  h.assign(h.a.id);
  await tick();
  h.pause();
  await vi.waitFor(() => expect(h.a.isQuiet).toBe(true));
  vi.spyOn(h.b, "deliver").mockImplementationOnce(() => {
    throw Error("offline");
  });
  expect(() => h.assign(h.b.id)).toThrow("offline");
  expect(h.history()).toMatchObject({ records: [] });
  h.assign(h.b.id);
  await tick();
  expect(h.session(h.b).sent.at(-1)).toContain("入口已迁移");
  expect(h.session(h.b).sent.at(-1)).toContain("保留 ABI");
  expect(h.history()).toMatchObject({
    records: [
      {
        version: 1,
        kind: "manual",
        from: h.a.id,
        to: h.b.id,
        goal: "C++20",
        task: "implement",
        scope: { cwd: h.root, branch: "main", head: base, base, files: ["example.cpp"] },
        issues: [expect.stringContaining("还支持旧版")],
        decisions: [{ question: "兼容性？", outcome: "保留 ABI" }],
      },
    ],
  });
  h.pause();
  h.assign(h.a.id);
  expect(h.history()).toMatchObject({
    records: [
      { version: 2, to: h.a.id },
      { version: 1, to: h.b.id },
    ],
  });
});

it("keeps delivering assignments when the optional journal is unreadable and does not overwrite it", async () => {
  const h = await manual();
  h.assign(h.a.id);
  await tick();
  h.pause();
  const file = path.join(
    h.base,
    ".agent-team",
    "projects",
    h.task.projectId,
    "handoffs-core_modules.json",
  );
  fs.writeFileSync(file, "damaged");
  h.assign(h.b.id);
  await tick();
  expect(h.session(h.b).sent.at(-1)).toContain("implement");
  expect(fs.readFileSync(file, "utf8")).toBe("damaged");
  expect(h.history).toThrow(/交接记录/);
});
