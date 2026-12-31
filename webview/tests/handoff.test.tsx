import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ObjectiveDetail } from "../src/project/ObjectiveDetail";
import { TaskCoordination } from "../src/project/Coordination";
import type { Objective } from "../src/state/useServer";

const objective: Objective = {
  id: "core/app",
  area: "core",
  title: "登录",
  goal: "避免连点",
  status: "active",
  priority: "normal",
  updatedAt: 1,
  sessions: ["a", "b"],
  decisions: [],
  dependsOn: [],
  tasks: [{ id: "t2", text: "调整按钮", state: "doing", session: "b" }],
};
const record = {
  objectiveId: objective.id,
  taskId: "t2",
  title: "登录",
  goal: "避免连点",
  task: "调整按钮",
  from: "a",
  to: "b",
  reason: "手动改派",
  kind: "manual",
  version: 2,
  at: 3000,
  scope: { cwd: "/repo", branch: "feature", head: "d2e227a", files: ["src/button.tsx"] },
  progress: ["已加锁"],
  evidence: [{ at: 2000, detail: "表单校验 · 通过" }],
  issues: ["未支持键盘"],
  attempts: ["重试连接"],
  decisions: [{ question: "何时解锁？", outcome: "请求结束" }],
  advice: ["验证回车"],
};
afterEach(() => vi.unstubAllGlobals());
function api() {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body) as unknown);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          action: "handoffHistory",
          records: [
            record,
            {
              ...record,
              version: 1,
              at: 1000,
              kind: "assistance",
              scope: { files: null },
              reason: "如何验证？",
              to: "c",
              assistance: { role: "测试工程师", state: "answered", answer: "模拟键盘连击" },
            },
          ],
        }),
      ),
    );
  });
  return calls;
}
it("opens the server history from an ordinary task, including earlier versions and unknown scope", async () => {
  const calls = api();
  render(
    <TaskCoordination
      projectId="p"
      item={{ objective, task: objective.tasks[0], blockedBy: [] }}
    />,
  );
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "交接历史" }));
  await screen.findByText("已加锁");
  for (const text of ["src/button.tsx", /表单校验 · 通过/, "未支持键盘", "重试连接", "验证回车"])
    expect(screen.getByText(text)).toBeTruthy();
  expect(calls).toEqual([
    { action: "handoffHistory", projectId: "p", objectiveId: "core/app", taskId: "t2" },
  ]);
  expect(screen.getByText(/何时解锁？.*请求结束/)).toBeTruthy();
  fireEvent.click(screen.getByText(/v1.*角色协助/));
  expect(await screen.findByText("模拟键盘连击")).toBeTruthy();
  expect(screen.getAllByText("未知").length).toBeGreaterThan(0);
});

it("loads the entire objective without narrowing it to the initially selected task", async () => {
  const calls = api();
  render(
    <ObjectiveDetail
      objective={objective}
      all={[objective]}
      review={{ mode: "live", projectId: "p", taskId: "t2" }}
      rel={{ blockedBy: [], unblocks: [], missing: [], dropped: [] }}
      sessions={new Map()}
      issues={[]}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onOpenSession={vi.fn()}
      onOpenIssue={vi.fn()}
      onAskLead={null}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "交接历史" }));
  await screen.findByText(/v2.*手动改派/);
  expect(calls).toEqual([{ action: "handoffHistory", projectId: "p", objectiveId: "core/app" }]);
});
