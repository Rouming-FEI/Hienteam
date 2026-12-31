import { expect, it } from "vitest";
import { setupProjects } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";

it("never overwrites concurrent command edits or acknowledges an unseen future event", () => {
  const h = setupProjects();
  const { project } = h.create("commands");
  const change = (request: object) =>
    h.manager.changeTask(taskRequest.parse({ action: "operator", projectId: project.id, request }));
  const create = { op: "save", title: "回归", body: "执行登录回归并报告失败用例" };
  const data = change(create);
  if (!("prompts" in data)) throw Error("缺少常用指令");
  const { id, version } = data.prompts[0];
  change({ ...create, id, version, body: "只检查登录" });
  expect(() => change({ op: "delete", id, version })).toThrow(/更新/);
  expect(change({ op: "read" })).toMatchObject({ prompts: [{ body: "只检查登录" }] });
  expect(() => change({ op: "confirm", through: Number.MAX_SAFE_INTEGER })).toThrow(/动态/);
});

it("continues a partially successful batch without applying stale or repeated assignments", () => {
  const h = setupProjects();
  const { project } = h.create("batches");
  h.manager.changeTask(
    taskRequest.parse({
      action: "startPlan",
      projectId: project.id,
      planId: "abcdefgh",
      requirement: "登录",
      plan: { title: "登录", steps: [{ id: "t1", text: "测试", role: "开发", dependsOn: [] }] },
    }),
  );
  const o = h.objectives()[0];
  const target = { objectiveId: o.id, taskId: "t1", updatedAt: o.updatedAt };
  const result = h.manager.changeTask(
    taskRequest.parse({
      action: "batchTasks",
      projectId: project.id,
      operation: "pause",
      targets: [{ ...target, updatedAt: 0, taskId: "missing" }, target, target],
    }),
  );
  expect(result).toMatchObject({
    failures: [expect.stringContaining("更新"), expect.stringContaining("重复")],
  });
  expect(h.objectives()[0].tasks[0]).toMatchObject({ state: "todo", session: h.workers()[0].id });
});
