import { it, expect, vi } from "vitest";
import { setupProjects, withTask, tick } from "./projectHarness";

async function prepare() {
  const h = setupProjects();
  const { project, lead } = h.create("demo");
  await withTask(h.call, lead);
  const objectiveId = "core/modules";
  const current = () => h.objectives().find((o) => o.id === objectiveId)!;
  const key = () => ({ projectId: project.id, objectiveId, updatedAt: current().updatedAt });
  const worker = async (title: string) => {
    await h.call(lead, "start_session", { title, cwd: "wt", task: "setup" });
    const w = h.workers().at(-1)!;
    // Simulate the elapsed start slot for a second fake session.
    w.endPause(w.resolveAgent()!.info.id);
    await tick();
    h.endTurn(w);
    return w;
  };
  return { ...h, project, lead, current, key, worker };
}

it("keeps questions on a second assignment in the inbox", async () => {
  const { manager, worker, key, session, endTurn } = await prepare();
  const w = await worker("reused");
  manager.changeTask({ ...key(), action: "assign", taskId: "t1", sessionId: w.id });
  w.endPause(w.resolveAgent()!.info.id);
  await tick();
  session(w).emit("event", { kind: "text_delta", content: "选 A 还是 B？" });
  endTurn(w);
  expect(manager.awaitsUser(w)).toBe(true);
});

it("does not put a second task on an isolated worker that can only report one", async () => {
  const { manager, worker, key, current, endTurn } = await prepare();
  const w = await worker("isolated");
  w.projectLink!.isolated = true;
  manager.changeTask({ ...key(), action: "create", text: "second" });
  manager.changeTask({ ...key(), action: "assign", taskId: "t1", sessionId: w.id });
  w.endPause(w.resolveAgent()!.info.id);
  await tick();
  endTurn(w);
  await tick();
  expect(() =>
    manager.changeTask({ ...key(), action: "assign", taskId: "t2", sessionId: w.id }),
  ).toThrow(/隔离/);
  expect(current().tasks[1].state).toBe("todo");
});

it("creates one task, dispatches to an existing worker once, pauses and resumes with the same id", async () => {
  const { manager, worker, key, current } = await prepare();
  const w = await worker("first");
  const create = { ...key(), action: "create" as const, text: "add docs" };
  manager.changeTask(create);
  expect(() => manager.changeTask(create)).toThrow(/更新/);
  expect(current().tasks[1]).toMatchObject({ id: "t2", state: "todo", text: "add docs" });
  const assign = { ...key(), action: "assign" as const, taskId: "t2", sessionId: w.id };
  manager.changeTask(assign);
  await tick();
  expect(() => manager.changeTask(assign)).toThrow(/更新/);
  expect(current().tasks[1]).toMatchObject({ state: "doing", session: w.id });
  expect(w.messages.filter((m) => m.content.includes("add docs"))).toHaveLength(1);
  expect(current().sessions).toContain(w.id);
  manager.changeTask({ ...key(), action: "pause", taskId: "t2" });
  expect(current().tasks[1]).toMatchObject({ state: "todo", session: w.id });
  manager.changeTask({ ...assign, ...key() });
  expect(current().tasks[1]).toMatchObject({ state: "doing", session: w.id });
});

it("moves paused assignments and keeps blocked, submitted and unrelated tasks out of dispatch", async () => {
  const { manager, worker, key, current, call, lead, session, create } = await prepare();
  const one = await worker("one");
  const assign = (sessionId: string) =>
    manager.changeTask({ ...key(), action: "assign", taskId: "t1", sessionId });
  await call(lead, "write_objective", { id: "core/base", title: "Base", goal: "base" });
  await call(lead, "write_objective", { id: "core/modules", depends_on: ["core/base"] });
  expect(() => assign(one.id)).toThrow(/依赖/);
  await call(lead, "write_objective", { id: "core/modules", depends_on: [] });
  expect(() => assign(create("other").lead.id)).toThrow();
  assign(one.id);
  await tick();
  manager.changeTask({ ...key(), action: "pause", taskId: "t1" });
  const two = await worker("two");
  session(two).isRunning = true;
  expect(() => assign(two.id)).toThrow(/忙/);
  session(two).isRunning = false;
  expect(current().tasks[0].session).toBe(one.id);
  assign(two.id);
  await call(two, "finish_task", { objective_id: "core/modules", task_id: "t1", summary: "ready" });
  expect(current().tasks[0].state).toBe("review");
  expect(() => assign(one.id)).toThrow();
  expect(() => manager.changeTask({ ...key(), action: "pause", taskId: "t1" })).toThrow();
  expect(current().tasks[0].state).toBe("review");
});

it("does not interrupt other work or leave a failed assignment on the board", async () => {
  const { manager, worker, key, current, call, lead } = await prepare();
  const w = await worker("one");
  const assign = () =>
    manager.changeTask({ ...key(), action: "assign", taskId: "t1", sessionId: w.id });
  const deliver = vi.spyOn(w, "deliver").mockImplementationOnce(() => {
    throw Error("offline");
  });
  expect(assign).toThrow();
  expect(current().tasks[0].state).toBe("todo");
  deliver.mockRestore();
  assign();
  await call(lead, "add_items", { objective_id: "core/modules", tasks: ["extra"] });
  await call(w, "update_item", { objective_id: "core/modules", item_id: "t2", state: "doing" });
  expect(() => manager.changeTask({ ...key(), action: "pause", taskId: "t1" })).toThrow(/多项/);
  expect(current().tasks.map((t) => t.state)).toEqual(["doing", "doing"]);
});
