import { expect, it } from "vitest";
import { setupProjects } from "./projectHarness";
import { MODEL_OPTIONS } from "../../src/config/presets";
import { taskRequest } from "../../src/project/task-board";
import { cursorConfigured } from "../../src/server/health";

it("does not mistake environment-only credentials for missing configuration", () => {
  expect(cursorConfigured(undefined, "env-only")).toBe(true);
  expect(cursorConfigured("file", undefined)).toBe(true);
  expect(cursorConfigured(undefined, "")).toBe(false);
});

it("stops before writing objectives when the effective Worker has no credentials", () => {
  const h = setupProjects();
  const { project, lead } = h.create("demo");
  const model = MODEL_OPTIONS.find((m) => m.backend === "cursor")!.id;
  h.host.projectDefaults = () => ({ model });
  h.host.cursorReady = () => false;
  const plan = taskRequest.parse({
    action: "startPlan",
    projectId: project.id,
    planId: "abcdefgh",
    requirement: "检查登录",
    plan: { title: "登录", steps: [{ id: "t1", role: "开发", text: "检查", dependsOn: [] }] },
  });
  expect(h.manager.list()[0].launch?.model).toBe(model);
  expect(lead.resolveAgent()?.info.model).not.toBe(model);
  expect(() => h.manager.changeTask(plan)).toThrow(/Cursor/);
  expect(h.objectives()).toEqual([]);
  expect(h.workers()).toEqual([]);
  h.host.cursorReady = () => true;
  h.manager.changeTask(plan);
  expect(h.workers()[0].resolveAgent()?.info.model).toBe(model);
});
