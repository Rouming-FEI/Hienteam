import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { MOCK_PROJECTS, MOCK_PROJECT_WORKSPACES, MOCK_WORKSPACES } from "../src/dev/mockData";
import { FakeSocket } from "./fakeSocket";

const project = MOCK_PROJECTS[0];
const [lead, worker] = MOCK_PROJECT_WORKSPACES;
const other = { ...project, id: "other", name: "Tools", leadWorkspaceId: null, objectives: [] };
const waiting = {
  ...worker,
  id: "tools-worker",
  name: "Choose compiler",
  projectLink: { role: "worker", projectId: other.id },
  awaitsUser: true,
};
const init = {
  type: "init",
  projects: [project, other],
  workspaces: [...MOCK_WORKSPACES, ...MOCK_PROJECT_WORKSPACES, waiting],
  config: { presets: [], models: [], hosts: {}, commands: [] },
  hosts: [],
};

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

function boot(url = "/") {
  history.replaceState(null, "", url);
  render(<App startPage="projects" />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => socket.open());
  socket.receive(init);
  return socket;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const home = () => screen.getByRole("main", { name: "项目工作台" });
const click = (name: string | RegExp) => fireEvent.click(button(name));

it("filters individual tasks and goes straight to the submitted task without opening a chat", async () => {
  const requests = fakeReview(() => evidence);
  const socket = boot();
  click("任务看板");
  expect(screen.getByRole("region", { name: "执行中" }).textContent).toContain("content 闭包计算");
  expect(screen.getByRole("region", { name: "待验收" }).textContent).toContain("原子落盘");
  expect(home().textContent).not.toContain("保留 USR 兼容路径");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "原子落盘" } });
  expect(home().textContent).not.toContain("content 闭包计算");
  click("去验收");
  await act(() => vi.dynamicImportSettled());
  await waitFor(() =>
    expect(requests).toContainEqual(
      expect.objectContaining({ objectiveId: "cli/edits", taskId: "t1" }),
    ),
  );
  expect(socket.frames().map((f) => f.type)).not.toContain("load_messages");
});

it("sends the displayed objective version and offers only idle workers from this project", async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options: RequestInit) => {
      if (url !== "./api/tasks") return Promise.resolve(new Response("{}"));
      if (typeof options.body !== "string") throw Error("Expected JSON");
      requests.push(JSON.parse(options.body) as Record<string, unknown>);
      return Promise.resolve(new Response(JSON.stringify({ error: "请重试" }), { status: 409 }));
    }),
  );
  const socket = boot();
  const o = project.objectives.find((o) => o.id === "foundation/identity")!;
  if (!("tasks" in o)) throw Error();
  socket.receive({ type: "project_updated", project: { ...project, objectives: [o] } });
  click("任务看板");
  click("新建任务");
  fireEvent.change(screen.getByLabelText("任务名称"), { target: { value: "  验证索引  " } });
  click("创建任务");
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(requests[0]).toEqual({
    action: "create",
    projectId: project.id,
    objectiveId: o.id,
    updatedAt: o.updatedAt,
    text: "验证索引",
  });
  expect(screen.getByLabelText<HTMLInputElement>("任务名称").value).toBe("  验证索引  ");
  click("取消");
  click("分配任务");
  expect(button("确认分配").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("dialog").textContent).not.toContain("Choose compiler");
  const idle = { ...worker, agents: [{ ...worker.agents[0], busy: false, state: "idle" }] };
  socket.receive({ type: "workspace_updated", workspace: idle });
  fireEvent.change(screen.getByLabelText("执行会话"), { target: { value: worker.id } });
  click("确认分配");
  await waitFor(() =>
    expect(requests[1]).toEqual({
      action: "assign",
      projectId: project.id,
      objectiveId: o.id,
      updatedAt: o.updatedAt,
      taskId: "t3",
      sessionId: worker.id,
    }),
  );
  click("取消");
  act(() => socket.drop(1006));
  expect(button("新建任务").hasAttribute("disabled")).toBe(true);
});

it("excludes an idle isolated worker that already has an ongoing assignment", () => {
  const socket = boot();
  socket.receive({
    type: "workspace_updated",
    workspace: {
      ...worker,
      projectLink: { ...worker.projectLink, isolated: true },
      agents: [{ ...worker.agents[0], busy: false, state: "idle" }],
    },
  });
  click("任务看板");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "索引键切换到新身份" } });
  click("分配任务");
  const options = screen.getByLabelText<HTMLSelectElement>("执行会话").options;
  expect([...options].some((o) => o.value === worker.id && !o.disabled)).toBe(false);
});

it("can pause a task whose worker was archived without offering it for new assignments", () => {
  const socket = boot();
  socket.receive({ type: "workspace_archived", workspaceId: worker.id, archivedAt: Date.now() });
  click("任务看板");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "content 闭包计算" } });
  click("暂停任务");
  expect(screen.getByRole("dialog").textContent).toContain("content 闭包计算");
  click("取消");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "索引键切换到新身份" } });
  click("分配任务");
  expect(screen.getByLabelText("执行会话").textContent).not.toContain(worker.name);
});

it("shows each agent, updates activity live and reads checkout changes only on expansion", async () => {
  const changes = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        mode: "local",
        staged: [{ path: "src/main.ts" }],
        unstaged: [{ path: "src/main.ts" }],
        untracked: [],
      }),
    ),
  );
  vi.stubGlobal("fetch", changes);
  const socket = boot();
  click("Agent 状态");
  expect(home().textContent).toContain("content 闭包计算");
  expect(home().textContent).toContain("pixi run test -- --filter edits");
  expect(home().textContent).toContain("定时唤醒");
  socket.receive({
    type: "workspace_updated",
    workspace: { ...worker, agents: [{ ...worker.agents[0], activity: "检查索引" }] },
  });
  expect(home().textContent).toContain("检查索引");
  expect(changes).not.toHaveBeenCalled();
  click("工作详情 · " + worker.name);
  expect(await screen.findByText("src/main.ts")).toBeTruthy();
  expect(changes.mock.calls[0][0]).toContain("ws=" + worker.id);
  expect(socket.frames().map((f) => f.type)).not.toContain("load_messages");
});

it("hides project data on session expiry until a fresh init arrives", () => {
  const socket = boot();
  act(() => socket.drop(1008));
  expect(screen.queryByRole("main", { name: "项目工作台" })).toBeNull();
  expect(screen.getByRole("link", { name: "重新登录" }).getAttribute("href")).toBe("./login");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  const fresh = FakeSocket.instances.at(-1)!;
  expect(fresh).not.toBe(socket);
  act(() => fresh.open());
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  fresh.receive(init);
  expect(home()).toBeTruthy();
});

it("rechecks the session when another tab connects, even without a focus change", () => {
  const channels: EventTarget[] = [];
  vi.stubGlobal(
    "BroadcastChannel",
    class extends EventTarget {
      constructor() {
        super();
        channels.push(this);
      }
      postMessage() {}
      close() {}
    },
  );
  const socket = boot();
  act(() => socket.drop(1008));
  expect(channels.length).toBeGreaterThan(0);
  act(() => {
    channels.at(-1)!.dispatchEvent(new MessageEvent("message", { data: "connected" }));
  });
  const fresh = FakeSocket.instances.at(-1)!;
  expect(fresh).not.toBe(socket);
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  act(() => fresh.open());
  fresh.receive(init);
  expect(home()).toBeTruthy();
});

it("distinguishes a rejected reconnect from an ordinary outage", async () => {
  const socket = boot();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 401 }));
  await act(() => {
    socket.drop(1006);
    return Promise.resolve();
  });
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

const evidence = {
  version: "v1",
  report: "工具栏已处理",
  canReturn: true,
  stale: false,
  tree: {
    head: "fab123456",
    branch: "ui/edits",
    base: "fab123456",
    cwd: "/repo/edits",
    fingerprint: "state-a",
    diff: "-before\n+after",
    truncated: false,
  },
  checks: [{ id: "unit", name: "单元测试", command: "node --test" }],
};
function fakeReview(reply: (body: Record<string, unknown>) => unknown) {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options: RequestInit) => {
      if (url !== "./api/review") return Promise.resolve(new Response("{}"));
      if (typeof options.body !== "string") throw Error("Expected JSON");
      const body = JSON.parse(options.body) as Record<string, unknown>;
      requests.push(body);
      expect(options.headers).toMatchObject({ "X-Agent-Team-UI": "1" });
      return Promise.resolve(new Response(JSON.stringify(reply(body))));
    }),
  );
  return requests;
}
it("opens the exact inbox question before task review and submits a decision without chat", async () => {
  const requests = fakeReview((body) =>
    body.action === "decide" ? { action: "decide", notified: 1, missed: 0 } : evidence,
  );
  const socket = boot();
  const original = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in original)) throw Error();
  const questions = [
    { id: "d1", question: "目录顺序？" },
    { id: "d2", question: "是否允许下滑关闭面板？" },
  ];
  const objective = { ...original, decisions: questions };
  const update = (o: typeof objective) =>
    socket.receive({ type: "project_updated", project: { ...project, objectives: [o] } });
  update(objective);
  click(/是否允许下滑关闭面板/);
  await act(() => vi.dynamicImportSettled());
  const panel = await screen.findByRole("region", { name: "处理决策" });
  expect(panel.textContent).toContain(questions[1].question);
  const detailText = document.querySelector(".bp-detail")!.textContent;
  expect(detailText.indexOf(questions[1].question)).toBeLessThan(detailText.indexOf("任务验收"));
  expect(button("确认决策").hasAttribute("disabled")).toBe(true);
  click("同意");
  expect(screen.getByDisplayValue("同意")).toBe(screen.getByLabelText("决策内容"));
  fireEvent.change(screen.getByLabelText("决策内容"), { target: { value: "  同意，保留草稿  " } });
  click("确认决策");
  await waitFor(() =>
    expect(requests.filter((r) => r.action === "decide")).toEqual([
      {
        action: "decide",
        projectId: project.id,
        objectiveId: objective.id,
        decisionId: "d2",
        updatedAt: objective.updatedAt,
        outcome: "同意，保留草稿",
      },
    ]),
  );
  update({
    ...objective,
    updatedAt: objective.updatedAt + 1,
    decisions: questions.map((d) => (d.id === "d2" ? { ...d, outcome: "同意，保留草稿" } : d)),
  });
  expect(screen.queryByLabelText("决策内容")).toBeNull();
  expect(document.querySelector(".bp-detail")!.textContent).toContain("同意，保留草稿");
  expect(document.querySelector(".bp-decisions.open")!.textContent).toContain("目录顺序");
});

it("keeps failed test evidence visible when a different check passes", async () => {
  const check = {
    id: "git2",
    checkId: "git",
    name: "Git 空白检查",
    command: "git diff --check",
    state: "passed",
    head: "fab123456",
    fingerprint: "state-a",
    durationMs: 10,
    exitCode: 0,
    output: "",
  };
  const failed = {
    ...check,
    id: "u",
    checkId: "unit",
    name: "单元测试",
    state: "failed",
    exitCode: 1,
    output: "2 failed",
  };
  const requests = fakeReview(() => ({
    ...evidence,
    checks: [...evidence.checks, { id: "git", name: check.name, command: check.command }],
    results: [failed, check],
    check,
    allPassed: false,
  }));
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  await screen.findByText("工具栏已处理");
  expect(document.querySelector(".rv-state")?.textContent).toContain("检查失败");
  expect(document.querySelector(".rv-check")?.textContent).toContain("2 failed");
  expect(document.querySelectorAll(".rv-log")).toHaveLength(2);
  click("验收通过");
  expect(button("确认手动验收")).toBeTruthy();
  click("取消");
  click("运行全部");
  await waitFor(() =>
    expect(requests).toContainEqual(expect.objectContaining({ action: "run", checkId: "all" })),
  );
});

it("shows pending decisions on fully accepted objectives and releases dependencies when settled", () => {
  const socket = boot();
  const source = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in source)) throw Error();
  const tasks = source.tasks.map((t) => ({ ...t, state: "done" as const }));
  const next = { ...source, id: "cli/next", title: "后续任务", tasks: [], dependsOn: [source.id] };
  const update = (decisions: { id: string; question: string }[]) =>
    socket.receive({
      type: "project_updated",
      project: { ...project, objectives: [{ ...source, tasks, dependsOn: [], decisions }, next] },
    });
  update([{ id: "d1", question: "是否完成？" }]);
  expect(button(/全项目改写的应用.*待决策/).textContent).toContain("2/2");
  expect(button(/后续任务.*等待依赖/)).toBeTruthy();
  update([]);
  expect(screen.queryByRole("button", { name: /全项目改写的应用.*待开始/ })).toBeNull();
  expect(button(/后续任务.*待开始/)).toBeTruthy();
});

it("refreshes the evidence on demand without accepting a different result", async () => {
  let fresh = false;
  const requests = fakeReview(() => ({
    ...evidence,
    version: fresh ? "v2" : "v1",
    report: fresh ? "更新后的汇报" : "原始汇报",
  }));
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  await screen.findByText("原始汇报");
  click("验收通过");
  fresh = true;
  click("刷新验收状态");
  await screen.findByText("更新后的汇报");
  expect(screen.queryByRole("button", { name: "确认手动验收" })).toBeNull();
  expect(requests.every((r) => r.action === "inspect")).toBe(true);
});

it("opens a task from the inbox, shows check evidence and requests a deliberate manual decision", async () => {
  const requests = fakeReview(() => ({
    ...evidence,
    stale: true,
    check: {
      id: "r1",
      state: "passed",
      name: "单元测试",
      head: "fab123456",
      fingerprint: "older",
      output: "2 passed",
      durationMs: 120,
      exitCode: 0,
      command: "node --test",
    },
  }));
  const socket = boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  expect(await screen.findByText("工具栏已处理")).toBeTruthy();
  expect(requests[0]).toMatchObject({
    action: "inspect",
    projectId: project.id,
    objectiveId: "cli/edits",
    taskId: "t1",
  });
  expect(screen.getByText("结果已过期")).toBeTruthy();
  expect(screen.getByText("+after")).toBeTruthy();
  click("验收通过");
  expect(requests).toHaveLength(1);
  click("确认手动验收");
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({ action: "accept", version: "v1", manual: true }),
  );
  const objective = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in objective)) throw Error();
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      objectives: [{ ...objective, tasks: objective.tasks.map((t) => ({ ...t, state: "done" })) }],
    },
  });
  expect(screen.queryByRole("button", { name: "验收通过" })).toBeNull();
  expect(screen.getByText(/已验收 · 原子落盘/)).toBeTruthy();
});

it("runs a named check, can cancel it and sends feedback only to the selected task", async () => {
  let running = false;
  const requests = fakeReview((body) => {
    if (body.action === "run") running = true;
    if (body.action === "cancel") running = false;
    return body.action === "inspect"
      ? {
          ...evidence,
          check: running
            ? {
                id: "uuid",
                state: "running",
                name: "单元测试",
                command: "node --test",
                fingerprint: "state-a",
                head: "fab123456",
              }
            : undefined,
        }
      : { action: body.action };
  });
  boot();
  click(/全项目改写的应用.*待审查/);
  await act(() => vi.dynamicImportSettled());
  fireEvent.click(await screen.findByRole("button", { name: "运行检查" }));
  expect(await screen.findByRole("button", { name: "停止检查" })).toBeTruthy();
  expect(requests).toContainEqual(
    expect.objectContaining({ action: "run", version: "v1", checkId: "unit" }),
  );
  expect(button("退回修改").hasAttribute("disabled")).toBe(true);
  click("停止检查");
  await waitFor(() => expect(button("退回修改").hasAttribute("disabled")).toBe(false));
  expect(requests).toContainEqual(expect.objectContaining({ action: "cancel", runId: "uuid" }));
  click("退回修改");
  expect(button("发送给原 Worker").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("修改意见"), { target: { value: "  补充测试  " } });
  click("发送给原 Worker");
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      action: "return",
      feedback: "补充测试",
      taskId: "t1",
      version: "v1",
    }),
  );
});

it("leads with live project data without opening or reading a conversation", () => {
  localStorage.setItem("activeWsId", worker.id);
  const socket = boot();
  expect(home().textContent).toContain("声明身份");
  expect(button(/声明身份.*进行中/).textContent).toContain("1/3");
  expect(button(/全项目改写的应用.*待审查/).textContent).toContain("1/2");
  expect(button(/多 token 名的范围.*等待依赖/)).toBeTruthy();
  expect(button(/identity: content 闭包/).textContent).toContain("工作中");
  expect(button(/edits: 原子落盘/).textContent).toContain("后台等待");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(socket.frames().map((f) => f.type)).not.toContain("load_messages");
  expect(socket.frames().map((f) => f.type)).not.toContain("mark_seen");
  fireEvent.change(screen.getByLabelText("筛选目标状态"), { target: { value: "review" } });
  expect(screen.queryByRole("button", { name: /声明身份.*进行中/ })).toBeNull();
  expect(button(/全项目改写的应用.*待审查/)).toBeTruthy();
  socket.receive({ type: "workspace_updated", workspace: { ...worker, awaitsUser: true } });
  expect(within(home()).getByText("待回复")).toBeTruthy();
});

it("keeps project queues separate, handles archive and opens a cross-project reply", () => {
  const socket = boot("/?mocked&project=other");
  expect(home().textContent).toContain("Choose compiler");
  expect(home().textContent).not.toContain("模板特化");
  socket.receive({ type: "project_updated", project: { ...other, archivedAt: 100 } });
  expect(home().textContent).toContain("模板特化");
  socket.receive({ type: "project_updated", project: other });
  click("待办中心");
  expect(home().textContent).toContain("模板特化");
  click(/Choose compiler/);
  expect(new URL(location.href).searchParams.get("ws")).toBe(waiting.id);
  expect(location.search).toContain("mocked");
  expect(screen.queryByRole("main", { name: "项目工作台" })).toBeNull();
});

it("opens a board objective in place, preserves a draft and handles browser navigation", async () => {
  boot("/?ws=" + lead.id);
  fireEvent.change(document.querySelector("textarea")!, { target: { value: "a draft" } });
  click("项目工作台");
  click(/索引访问模型.*待开始/);
  await act(() => vi.dynamicImportSettled());
  expect(document.querySelector(".bp-detail")?.textContent).toContain("远程 FS 怎么处理");
  fireEvent.click(document.querySelector(".bp-close")!);
  expect(home()).toBeTruthy();
  click("与 Lead 对话");
  expect(document.querySelector("textarea")!.value).toBe("a draft");
  history.replaceState(null, "", "/?project=other");
  fireEvent.popState(window);
  expect(home().textContent).toContain("Choose compiler");
  expect(button("与 Lead 对话").hasAttribute("disabled")).toBe(true);
});

it("keeps independent sessions reachable with no projects and prevents stale actions", () => {
  const socket = boot();
  socket.receive({ ...init, projects: [], workspaces: MOCK_WORKSPACES });
  expect(home().textContent).toContain("暂无项目");
  expect(button("Demo Workspace")).toBeTruthy();
  socket.receive(init);
  act(() => socket.drop());
  expect(home().textContent).toContain("重新连接");
  expect(button("与 Lead 对话").hasAttribute("disabled")).toBe(true);
});

it("returns to the selected project after visiting an independent session", () => {
  boot();
  fireEvent.change(screen.getByLabelText("切换项目"), { target: { value: other.id } });
  expect(home().textContent).toContain("Choose compiler");
  click("Demo Workspace");
  click("项目工作台");
  expect(home().textContent).toContain("Choose compiler");
  expect(location.search).toContain("project=other");
});

it("keeps the same visual identity, stage names and inbox groups across views", async () => {
  boot();
  expect(document.querySelector(".home-brand .brand-mark")).toBeTruthy();
  click(/全项目改写的应用.*待审查/);
  await act(() => vi.dynamicImportSettled());
  expect(document.querySelector(".bp-card.selected .bp-stage")?.textContent).toBe("待审查");
  expect(document.querySelector(".bp-ask")?.textContent).toBe("与 Lead 对话");
  fireEvent.click(document.querySelector(".bp-close")!);
  click("与 Lead 对话");
  expect(document.querySelector(".titlebar-home .brand-mark")).toBeTruthy();
  expect(document.querySelector(".empty-state [data-role=lead]")).toBeTruthy();
  click(/^待办中心/);
  const queue = screen.getByRole("dialog", { name: "待办中心" });
  expect(within(queue).getByText("待决策")).toBeTruthy();
  expect(within(queue).getByText("待审查")).toBeTruthy();
});

it("keeps long project lists compact and offers an explicit way to visit archived sessions", () => {
  const socket = boot();
  const extra = { ...project.objectives[0], id: "extra" };
  const archived = { ...worker, id: "past", name: "Earlier work", archivedAt: 61 };
  socket.receive({
    ...init,
    projects: [{ ...project, objectives: [...project.objectives, extra] }],
    workspaces: [
      ...MOCK_PROJECT_WORKSPACES,
      archived,
      { ...waiting, projectLink: worker.projectLink },
    ],
  });
  const goals = screen.getByRole("region", { name: "项目目标" });
  expect(goals.querySelectorAll(".home-goal")).toHaveLength(6);
  click("展开其余 1 个目标");
  expect(goals.querySelectorAll(".home-goal")).toHaveLength(7);
  expect(home().textContent).not.toContain("Earlier work");
  click("全部会话");
  fireEvent.click(screen.getByText("已归档 1", { selector: "summary" }));
  click(/Earlier work/);
  expect(location.search).toContain("ws=past");
});
