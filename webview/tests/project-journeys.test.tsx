import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { MOCK_PROJECTS, MOCK_PROJECT_WORKSPACES } from "../src/dev/mockData";
import { FakeSocket } from "./fakeSocket";
import type { Objective, Project } from "../src/state/useServer";

const project = MOCK_PROJECTS[0];
const click = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));
function open(p: Project = project) {
  render(<App startPage="projects" />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => socket.open());
  socket.receive({
    type: "init",
    projects: [p],
    workspaces: MOCK_PROJECT_WORKSPACES,
    config: { presets: [], models: [], hosts: {}, commands: [] },
    hosts: [],
  });
  return socket;
}
beforeEach(() => {
  sessionStorage.clear();
  FakeSocket.instances = [];
  localStorage.clear();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});
it("prepares one task from an empty board without paying for a plan or dispatching prematurely", () => {
  open({ ...project, objectives: [], launch: { model: "cursor/x", cursorReady: false } });
  click("任务看板");
  click("创建首个任务");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "修复登录超时" } });
  click("准备单项任务");
  expect(screen.getByLabelText<HTMLInputElement>("任务 1").value).toBe("修复登录超时");
  expect(screen.getByText(/Cursor 未配置/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "开始执行" }).hasAttribute("disabled")).toBe(true);
  click("调整角色模型");
  expect(screen.getByLabelText("角色模型")).toBeTruthy();
});
it("restores a filtered board after inspecting a worker and using browser back", async () => {
  open();
  click("任务看板");
  const area = screen.getByRole("region", { name: "项目任务" });
  const owner = within(area).getAllByRole("button", { name: /identity: content/ })[0];
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "identity" } });
  const url = location.href;
  fireEvent.click(owner);
  expect(location.search).toContain("ws=");
  history.back();
  await waitFor(() => expect(location.href).toBe(url));
  expect(screen.getByLabelText<HTMLInputElement>("搜索任务").value).toBe("identity");
});

it("keeps unconfirmed changes when merely visiting overview and acknowledges only the viewed interval", async () => {
  const requests: Record<string, unknown>[] = [];
  const changes = [{ id: 1, at: Date.now(), kind: "rework", title: "登录回归未通过" }];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as {
      action: string;
      request: Record<string, unknown>;
    };
    requests.push(body.request);
    return Promise.resolve(
      Response.json({
        action: body.action,
        timeline: changes,
        confirmed: body.request.op === "confirm" ? 1 : 0,
      }),
    );
  });
  const socket = open({ ...project, timelineVersion: 1 });
  await screen.findByText("登录回归未通过");
  click("Agent 状态");
  click("项目动态");
  await screen.findByText("登录回归未通过");
  expect(requests.some((r) => r.op === "confirm")).toBe(false);
  changes.unshift({ id: 2, at: Date.now(), kind: "done", title: "新的任务完成" });
  socket.receive({ type: "project_updated", project: { ...project, timelineVersion: 2 } });
  click("确认本次交接");
  await waitFor(() => expect(requests).toContainEqual({ op: "confirm", through: 1 }));
  expect(await screen.findByText("新的任务完成")).toBeTruthy();
});

it("does not silently open a different task when the link is stale", () => {
  history.replaceState(null, "", "/?project=" + project.id + "&goal=gone&task=t1");
  open();
  expect(screen.getByRole("alert").textContent).toContain("已移除");
  const board = screen.getByRole("region", { name: "项目任务" });
  expect(within(board).queryByText("content 闭包计算")).toBeNull();
  click("清除筛选");
  expect(within(board).getByText("content 闭包计算")).toBeTruthy();
});

it("filters all sessions by assigned task content, not just the session name", () => {
  open();
  click("全部会话");
  fireEvent.change(screen.getByLabelText("搜索会话"), { target: { value: "content 闭包计算" } });
  const directory = screen.getByRole("region", { name: "全部会话" });
  expect(within(directory).getByText(MOCK_PROJECT_WORKSPACES[1].name)).toBeTruthy();
  expect(within(directory).queryByText(MOCK_PROJECT_WORKSPACES[0].name)).toBeNull();
});

it("advances a continuous review only after processing the current task, without approving the next", async () => {
  const goal = project.objectives[0] as Objective;
  const first = {
    ...goal,
    id: "front/first",
    title: "第一个目标",
    decisions: [],
    tasks: [{ id: "t1", text: "核对登录", state: "review" as const }],
  };
  const second = {
    ...first,
    id: "front/second",
    title: "第二个目标",
    tasks: [{ id: "t1", text: "核对退出", state: "review" as const }],
  };
  const socket = open({ ...project, objectives: [first, second] });
  click(/核对登录/);
  fireEvent.click(await screen.findByRole("button", { name: /^连续验收/ }));
  const team = {
    runs: {},
    workers: {},
    config: { name: "默认团队", roles: [], concurrency: 2 },
    reviews: { "front/first/t1": { phase: "testing" } },
  };
  socket.receive({
    type: "project_updated",
    project: { ...project, objectives: [first, second], team },
  });
  expect(screen.getByRole("complementary", { name: first.title })).toBeTruthy();
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      objectives: [{ ...first, tasks: [{ ...first.tasks[0], state: "done" }] }, second],
    },
  });
  expect(await screen.findByRole("complementary", { name: second.title })).toBeTruthy();
  expect(screen.getByRole("button", { name: /退出连续验收/ })).toBeTruthy();
  expect(socket.frames().some((f) => f.type === "send_message")).toBe(false);
});

it("inserts shared instructions after the current draft and leaves sending to the operator", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      Response.json({
        action: "operator",
        prompts: [{ id: "p", version: "a", title: "回归检查", body: "请验证临界值。" }],
      }),
    ),
  );
  const socket = open();
  click(/与 Lead 对话/);
  const field = document.querySelector<HTMLTextAreaElement>('textarea[name="chat-message"]')!;
  fireEvent.change(field, { target: { value: "保留草稿" } });
  click("常用指令");
  fireEvent.click(await screen.findByRole("button", { name: "回归检查" }));
  expect(field.value).toBe("保留草稿\n\n请验证临界值。");
  expect(socket.frames().some((f) => f.type === "send_message")).toBe(false);
});

it("includes blockers and actual resource use before requesting archive, cancel has no side effect", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      Response.json({
        action: "collaboration",
        releases: [],
        metrics: { usage: [{ input: 425, output: 31, cacheRead: 0, cacheWrite: 0 }] },
      }),
    ),
  );
  const socket = open();
  const pending = screen.getByRole("region", { name: "项目待办" });
  fireEvent.click(within(pending).getAllByRole("button", { name: /待决策/ })[0]);
  fireEvent.click(await screen.findByRole("button", { name: "归档项目" }));
  const dialog = within(screen.getByRole("dialog", { name: "归档前报告" }));
  const report = await dialog.findByText(/输入 425 · 输出 31/);
  expect(report.textContent).toContain("未解决事项");
  expect(report.textContent).toContain("待决策 · ");
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog", { name: "归档前报告" })).toBeNull();
  expect(socket.frames().some((f) => f.type === "archive_project")).toBe(false);
});

it("batches only selected tasks, reports rejection and never retries automatically", async () => {
  const calls: { action: string }[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { action: string };
    calls.push(body);
    return Promise.resolve(Response.json({ action: body.action, failures: ["执行会话已更改"] }));
  });
  open();
  click("任务看板");
  click("批量操作");
  fireEvent.click(screen.getByLabelText("选择任务：content 闭包计算"));
  click("确认执行");
  expect((await screen.findByRole("alert")).textContent).toContain("执行会话已更改");
  const o = project.objectives[0] as Objective;
  expect(calls.filter((c) => c.action === "batchTasks")).toEqual([
    {
      action: "batchTasks",
      projectId: project.id,
      operation: "pause",
      targets: [{ objectiveId: o.id, taskId: "t2", updatedAt: o.updatedAt }],
    },
  ]);
});

it("copies an assigned task to a new draft without modifying the owner or dispatching", async () => {
  const actions: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const { action } = JSON.parse(init.body) as { action: string };
    actions.push(action);
    return Promise.resolve(
      Response.json({ action, items: [], scopes: {}, accepted: [], templates: [] }),
    );
  });
  open();
  click("任务看板");
  click("复制任务：content 闭包计算");
  expect((await screen.findByLabelText<HTMLInputElement>("任务 1")).value).toBe("content 闭包计算");
  expect(actions).not.toContain("startPlan");
  expect(actions).not.toContain("assign");
});

it("shows the cross-project summary and opens unacknowledged activity without marking it read", async () => {
  const timeline = [
    { id: 2, at: Date.now(), kind: "done", title: "已完成登录验证" },
    { id: 1, at: 1, kind: "paused", title: "已核对过的旧动态" },
  ];
  vi.stubGlobal("fetch", () =>
    Promise.resolve(Response.json({ action: "collaboration", timeline, confirmed: 1 })),
  );
  open({ ...project, timelineVersion: 2 });
  click("打开待办中心");
  fireEvent.click(await screen.findByText(/离开期间 · 1 个项目/));
  click(/1 条 · 完成任务 1/);
  expect(await screen.findByText("已完成登录验证")).toBeTruthy();
  expect(screen.queryByText("已核对过的旧动态")).toBeNull();
  expect(screen.getByRole("button", { name: "确认本次交接" })).toBeTruthy();
});

it("keeps the manually selected objective when a previous review completes elsewhere", async () => {
  const goal = project.objectives[0] as Objective;
  const goals = ["登录核查", "退出核查", "手工选中"].map((title, index) => ({
    ...goal,
    id: "front/t" + index,
    title,
    decisions: [],
    tasks: [{ id: "t1", text: "验收" + title, state: "review" as const }],
  }));
  const socket = open({ ...project, objectives: goals });
  click(/验收登录核查/);
  fireEvent.click(await screen.findByRole("button", { name: /^连续验收/ }));
  const dialog = within(screen.getByRole("dialog", { name: /项目看板/ }));
  fireEvent.click(dialog.getByRole("button", { name: /手工选中/ }));
  const detail = dialog.getByRole("complementary", { name: "手工选中" });
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      objectives: [
        { ...goals[0], tasks: [{ ...goals[0].tasks[0], state: "done" }] },
        ...goals.slice(1),
      ],
    },
  });
  expect(screen.getByRole("complementary", { name: "手工选中" })).toBe(detail);
  expect(screen.queryByRole("button", { name: /退出连续验收/ })).toBeNull();
});
