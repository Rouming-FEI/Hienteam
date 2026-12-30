import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { builtInTeams } from "../../shared/teams";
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
  sessionStorage.clear();
  localStorage.removeItem("projectTimeline:" + project.id);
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
const sections: Record<string, string> = {
  任务看板: "任务管理",
  执行计划: "任务管理",
  团队配置: "Agent 团队",
  "Agent 状态": "Agent 团队",
  测试验收: "交付中心",
  "Git 协作": "交付中心",
  共享记忆: "项目设置",
  项目动态: "项目概览",
  异常中心: "项目概览",
  效率统计: "项目概览",
};
const click = (name: string | RegExp) => {
  if (typeof name === "string" && sections[name] && !screen.queryByRole("button", { name }))
    fireEvent.click(button(sections[name]));
  return fireEvent.click(button(name));
};

function collaborationApi() {
  const calls: Record<string, unknown>[] = [];
  const tree = {
    branch: "main",
    key: "tree:a",
    cwd: "/app",
    files: ["common.ts"],
    sessions: ["API"],
    tasks: ["接口"],
    dirty: 1,
    head: "aa112233",
    ahead: 0,
    behind: 0,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks" || typeof opts.body !== "string")
        return Promise.resolve(new Response("{}"));
      const req = (JSON.parse(opts.body) as { request: Record<string, unknown> }).request;
      calls.push(req);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: "collaboration",
            items:
              req.op === "saveMemory"
                ? [{ ...req, id: "m", version: "v1", source: "手动", updatedAt: 1 }]
                : [],
            trees: [tree, { ...tree, key: "tree:b", branch: "feature" }],
            overlaps: ["common.ts"],
            accepted: [
              {
                key: "a/t1",
                title: "实现登录",
                branch: "feature",
                head: "bb112233",
                at: 1000,
                dirty: 0,
              },
            ],
            preview: {
              source: "feature",
              target: "main",
              sourceHead: "bb112233",
              targetHead: "aa112233",
              canMerge: true,
              files: ["common.ts"],
              conflicts: [],
              version: "approved",
              message: "未发现合并冲突。",
            },
            patch: {
              title: "实现登录",
              branch: "feature",
              head: "bb112233",
              diff: "+function login(){}",
              truncated: false,
            },
            metrics: {
              tasks: [
                {
                  key: "a/t1",
                  title: "实现登录",
                  agent: "Ada",
                  sessionId: "s1",
                  model: "Sample model",
                  role: "前端开发",
                  durationMs: 90000,
                  contributions: [
                    { sessionId: "s2", agent: "Lin", model: "Second model", durationMs: 80000 },
                    { sessionId: "s1", agent: "Ada", model: "Sample model", durationMs: 10000 },
                  ],
                  accepted: true,
                  state: "done",
                  submissions: 1,
                  reworks: 0,
                },
                {
                  key: "a/t2",
                  title: "实现接口",
                  agent: "Ada",
                  model: "Sample model",
                  sessionId: "s1",
                  role: "后端开发",
                  durationMs: 8000,
                  accepted: true,
                  state: "done",
                  submissions: 2,
                  reworks: 1,
                },
              ],
              usage: [
                {
                  id: "s1",
                  name: "Ada",
                  input: 100,
                  output: 50,
                  cacheRead: 40,
                  cacheWrite: 10,
                  turns: 1,
                },
              ],
              historical: 1,
            },
          }),
        ),
      );
    }),
  );
  return calls;
}

it("saves, finds and explicitly removes a pinned memory in the selected project", async () => {
  const calls = collaborationApi();
  boot();
  click("共享记忆");
  await screen.findByText("暂无共享记忆");
  click("新增记忆");
  fireEvent.change(screen.getByLabelText("记忆标题"), { target: { value: "接口版本" } });
  fireEvent.change(screen.getByLabelText("记忆内容"), { target: { value: "统一走 v2" } });
  fireEvent.click(screen.getByLabelText("置顶"));
  click("保存记忆");
  await screen.findByText("统一走 v2");
  expect(calls.at(-1)).toMatchObject({ op: "saveMemory", pinned: true });
  click("删除记忆");
  expect(calls.at(-1)?.op).toBe("saveMemory");
  click("确认删除");
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({ op: "deleteMemory", id: "m", version: "v1" }),
  );
});
it("keeps an unsaved edit on refresh after another client updates the memory", async () => {
  let version = "v1";
  let saved = "";
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks" || typeof opts.body !== "string")
        return Promise.resolve(new Response("{}"));
      const request = (
        JSON.parse(opts.body) as { request: { op: string; version: string; body: string } }
      ).request;
      if (request.op === "saveMemory") {
        if (request.version !== version)
          return Promise.resolve(
            new Response(JSON.stringify({ error: "记忆已更新，请刷新后再编辑。" }), {
              status: 409,
            }),
          );
        saved = request.body;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: "collaboration",
            items: [
              {
                id: "a",
                category: "接口",
                title: "登录",
                body: saved || version,
                version,
                source: "手动",
                pinned: false,
                updatedAt: 1,
              },
            ],
          }),
        ),
      );
    }),
  );
  boot();
  click("共享记忆");
  await screen.findByText("v1");
  click("编辑记忆");
  fireEvent.change(screen.getByLabelText("记忆内容"), { target: { value: "本地草稿" } });
  version = "v2";
  click("保存记忆");
  await screen.findByRole("alert");
  click("刷新协作数据");
  await screen.findAllByText("v2");
  expect(screen.getByLabelText<HTMLTextAreaElement>("记忆内容").value).toBe("本地草稿");
  expect(button("保存记忆").hasAttribute("disabled")).toBe(true);
  click("基于新版继续编辑");
  click("保存记忆");
  await waitFor(() => expect(saved).toBe("本地草稿"));
});

it("shows shared paths and requires a preview and confirmation before a local merge", async () => {
  const calls = collaborationApi();
  boot();
  click("共享记忆");
  click("Git 协作");
  await screen.findByText(/重叠文件/);
  click("对比差异");
  await screen.findAllByText("+function login(){}");
  click("预览合并");
  await screen.findByText("未发现合并冲突。");
  expect(calls.some((c) => c.op === "merge")).toBe(false);
  click("确认合并到本地");
  await waitFor(() =>
    expect(
      calls.some((c) => c.op === "merge" && c.key === "a/t1" && c.version === "approved"),
    ).toBe(true),
  );
});
it("filters model and agent metrics by role and excludes cache reads from input totals", async () => {
  collaborationApi();
  boot();
  click("共享记忆");
  click("效率统计");
  await screen.findAllByText("50%");
  expect(screen.getByText("150")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("统计角色"), { target: { value: "前端开发" } });
  expect(screen.queryByText("实现接口")).toBeNull();
  expect(screen.getAllByText("100%").length).toBeGreaterThan(0);
  expect(within(screen.getByRole("row", { name: /^Lin / })).getByText("1 分 20 秒")).toBeTruthy();
  click("按模型");
  expect(
    within(screen.getByRole("row", { name: /^Sample model / })).getByText("10 秒"),
  ).toBeTruthy();
  expect(screen.getAllByText("Sample model").length).toBeGreaterThan(0);
});

const planned = {
  title: "账号登录",
  steps: [
    { id: "t1", text: "设计登录流程", role: "架构师", dependsOn: [] },
    { id: "t2", text: "登录界面", role: "前端", dependsOn: ["t1"] },
    { id: "t3", text: "认证接口", role: "后端", dependsOn: ["t1"] },
  ],
};
function planApi() {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, options: RequestInit) => {
      if (url !== "./api/tasks") return Promise.resolve(new Response("{}"));
      if (typeof options.body !== "string") throw Error("Expected JSON");
      const body = JSON.parse(options.body) as Record<string, unknown>;
      requests.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: body.action,
            ...(body.action === "readPlan" && { plan: planned }),
          }),
        ),
      );
    }),
  );
  return requests;
}

it("configures autonomous coordination and exposes the latest handoff and role response", async () => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_: string, opts: RequestInit) => {
      if (typeof opts.body !== "string") return Promise.resolve(new Response("{}"));
      const body = JSON.parse(opts.body) as Record<string, unknown>;
      calls.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: body.action,
            templates: [],
            models: [{ id: "backup", label: "备用模型 A", effortLevels: [] }],
          }),
        ),
      );
    }),
  );
  const socket = boot();
  click("团队配置");
  await screen.findByRole("option", { name: "备用模型 A" });
  fireEvent.click(screen.getByLabelText("Agent 自主协调"));
  fireEvent.change(screen.getByLabelText("失败重试上限"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("备用模型"), { target: { value: "backup" } });
  fireEvent.change(screen.getByLabelText("提醒间隔（分钟）"), { target: { value: "15" } });
  click("应用到项目");
  const coordination = {
    enabled: true,
    reassign: true,
    retries: 2,
    fallbackModel: "backup",
    stallMinutes: 15,
  };
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({ action: "configureTeam", config: { coordination } }),
  );
  const session = "ws-mock-w2";
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      team: {
        config: { ...builtInTeams[0], coordination },
        runs: {},
        workers: {},
        recovery: {
          "cli/edits": {
            session,
            previous: "ws-mock-w1",
            message: "已切换备用模型",
            handoff: "已完成前端表单",
            at: Date.now(),
            retries: 2,
          },
        },
        assistance: {
          "cli/edits": {
            session,
            helper: "ws-mock-helper",
            role: "架构师",
            question: "如何拆分？",
            state: "answered",
            answer: "拆成三个组件",
            at: Date.now(),
          },
        },
      },
    },
  });
  click("Agent 状态");
  expect(screen.getByText(/已切换备用模型/)).toBeTruthy();
  expect(screen.getByText("已完成前端表单")).toBeTruthy();
  expect(screen.getByText("拆成三个组件")).toBeTruthy();
  click("任务看板");
  expect(screen.getByText(/已切换备用模型/)).toBeTruthy();
});
it("configures a team, saves a reusable template and applies a role profile with model-specific effort", async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw Error();
      const body = JSON.parse(options.body) as Record<string, unknown>;
      requests.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: body.action,
            models: [{ id: "test-model", label: "Test", effortLevels: ["high"] }],
            templates: body.config ? [body.config] : [],
          }),
        ),
      );
    }),
  );
  boot();
  click("团队配置");
  await screen.findByRole("option", { name: "Test" });
  fireEvent.change(screen.getByLabelText("团队名称"), { target: { value: "验收团队" } });
  fireEvent.change(screen.getByLabelText("角色模型"), { target: { value: "test-model" } });
  fireEvent.change(screen.getByLabelText("思考强度"), { target: { value: "high" } });
  fireEvent.change(screen.getByLabelText("角色提示词"), { target: { value: "给出复现步骤" } });
  fireEvent.change(screen.getByLabelText("项目工具"), { target: { value: "read" } });
  fireEvent.click(screen.getByLabelText("提交后自动验收"));
  fireEvent.change(screen.getByLabelText("自动返工上限"), { target: { value: "3" } });
  expect(screen.getByLabelText<HTMLSelectElement>("AI 审查角色").value).toBe("代码审查员");
  click("保存为模板");
  await waitFor(() =>
    expect(requests[1]).toMatchObject({
      action: "saveTemplate",
      config: {
        name: "验收团队",
        review: { enabled: true, maxReworks: 3, reviewer: "代码审查员" },
      },
    }),
  );
  await waitFor(() => expect(button("应用到项目").hasAttribute("disabled")).toBe(false));
  click("应用到项目");
  await waitFor(() =>
    expect(requests[2]).toMatchObject({ action: "configureTeam", projectId: project.id }),
  );
  const data = requests[2].config as { roles: unknown[] };
  expect(data.roles[0]).toMatchObject({
    model: "test-model",
    effort: "high",
    tools: "read",
    prompt: "给出复现步骤",
  });
});

it("keeps an untouched team in sync and resets to the project after removing a template", async () => {
  const config = builtInTeams[1];
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_: string, opts: RequestInit) => {
      if (typeof opts.body !== "string") throw Error("Expected JSON");
      const req = JSON.parse(opts.body) as Record<string, unknown>;
      calls.push(req);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: req.action,
            models: [],
            templates: req.action === "teamCatalog" ? [builtInTeams[2]] : [],
          }),
        ),
      );
    }),
  );
  const socket = boot();
  click("团队配置");
  await screen.findByRole("option", { name: config.name });
  socket.receive({
    type: "project_updated",
    project: { ...project, team: { config, paused: false, runs: {}, workers: {} } },
  });
  const name = screen.getByLabelText<HTMLInputElement>("团队名称");
  expect(name.value).toBe(config.name);
  const menu = screen.getByLabelText("载入团队模板");
  fireEvent.change(menu, { target: { value: "user:" + builtInTeams[2].name } });
  expect(name.value).toBe(builtInTeams[2].name);
  click("删除模板");
  click("确认删除");
  await waitFor(() => expect(name.value).toBe(config.name));
  fireEvent.change(screen.getByLabelText("项目并发上限"), { target: { value: "4" } });
  click("应用到项目");
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({
      action: "configureTeam",
      config: { ...config, concurrency: 4 },
    }),
  );
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "角色跳跃" } });
  click("手动拆解");
  click("添加任务");
  for (const n of [1, 2]) {
    expect(config.roles.map((r) => r.name)).toContain(
      screen.getByLabelText<HTMLInputElement>("角色 " + n).value,
    );
  }
});

it("allows resuming after an archived prerequisite and disables manual dispatch at capacity", () => {
  const socket = boot();
  const o = project.objectives.find((o) => o.id === "foundation/identity")!;
  if (!("tasks" in o)) throw Error();
  const area = "plan-abcdefgh";
  const first = { ...o, id: area + "/t1", area, status: "done", archived: true, tasks: [] };
  const paused = {
    ...o,
    id: area + "/t2",
    area,
    status: "active",
    dependsOn: [first.id],
    tasks: [{ id: "t1", state: "todo", session: worker.id, text: "改派联调" }],
  };
  const running = {
    ...paused,
    id: area + "/t3",
    tasks: [{ id: "t1", state: "doing", session: "other", text: "检查接口" }],
  };
  const team = {
    config: { ...builtInTeams[0], concurrency: 1 },
    paused: false,
    workers: {},
    runs: {
      [area]: {
        automatic: true,
        profiles: [],
        held: {},
        roles: { [paused.id]: "开发", [running.id]: "开发" },
      },
    },
  };
  const update = (busy: boolean) =>
    socket.receive({
      type: "project_updated",
      project: { ...project, team, objectives: busy ? [first, paused, running] : [first, paused] },
    });
  update(false);
  click("任务看板");
  expect(button("继续或改派").hasAttribute("disabled")).toBe(false);
  update(true);
  expect(button("继续或改派").hasAttribute("disabled")).toBe(true);
});

it("starts a worktree plan with an explicit direct handoff", async () => {
  const requests = planApi();
  boot();
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "实现消息通知" } });
  click("手动拆解");
  fireEvent.click(screen.getByLabelText("独立工作树"));
  fireEvent.click(screen.getByLabelText("任务 1 直接交付"));
  click("开始执行");
  await waitFor(() =>
    expect(requests[0]).toMatchObject({
      action: "startPlan",
      worktrees: true,
      plan: { steps: [{ direct: true }] },
    }),
  );
});
it("opts into automatic dispatch and pauses only the selected project from the board", async () => {
  const requests = planApi();
  const socket = boot();
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "实现消息通知" } });
  click("手动拆解");
  const auto = screen.getByLabelText<HTMLInputElement>("自动调度");
  expect(auto.checked).toBe(false);
  fireEvent.click(auto);
  click("开始执行");
  await waitFor(() => expect(requests[0]).toMatchObject({ action: "startPlan", automatic: true }));
  await screen.findByRole("region", { name: "项目任务" });
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      team: {
        config: { name: "示例团队", concurrency: 2, roles: [] },
        paused: false,
        workers: {},
        runs: {
          ["plan-" + String(requests[0].planId)]: {
            automatic: true,
            roles: {},
            profiles: [],
            held: {},
          },
        },
      },
    },
  });
  click("暂停项目调度");
  await waitFor(() =>
    expect(requests[1]).toMatchObject({
      action: "pauseDispatch",
      projectId: project.id,
      paused: true,
    }),
  );
});

it("opens legacy plan management without starting automatic dispatch", async () => {
  const calls = planApi(),
    socket = boot(),
    area = "plan-abcdefgh";
  const first = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in first)) throw Error();
  const old = {
    ...first,
    area,
    id: area + "/t1",
    title: "以前的计划 · 1 开发",
    status: "active",
    dependsOn: [],
    sessions: [],
    decisions: [],
    goal: "迁移",
    tasks: [{ id: "t1", state: "todo", text: "继续迁移" }],
  };
  socket.receive({ type: "project_updated", project: { ...project, objectives: [old] } });
  click("执行计划");
  click(/以前的计划.*已完成/);
  click("管理计划");
  await waitFor(() =>
    expect(calls[0]).toMatchObject({ action: "planDispatch", area, automatic: false }),
  );
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      objectives: [old],
      team: {
        config: builtInTeams[0],
        workers: {},
        paused: false,
        runs: { [area]: { roles: { [old.id]: "开发" }, automatic: false, profiles: [], held: {} } },
      },
    },
  });
  expect(screen.getByLabelText<HTMLInputElement>("任务 1").value).toBe("继续迁移");
});
it("keeps today's report stable when another event arrives while reading it", async () => {
  localStorage.setItem("projectTimeline:" + project.id, "1");
  const socket = boot();
  const current = overviewData();
  const events = [{ id: 1, at: Date.now(), kind: "started", title: "工作一" }];
  const update = () =>
    socket.receive({
      type: "project_updated",
      project: { ...current, timelineVersion: events[0].id },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ action: "collaboration", timeline: events }))),
    ),
  );
  update();
  click("项目动态");
  await screen.findByText("工作一");
  events.unshift({ ...events[0], id: 2, title: "工作二" });
  update();
  await screen.findByText("工作二");
  expect(button("今天").getAttribute("aria-pressed")).toBe("true");
  click("离开期间");
  expect(home().textContent).not.toContain("工作二");
});
it("does not recommend pending tasks of cancelled plans", () => {
  const socket = boot(),
    current = overviewData();
  const o = current.objectives[2];
  const orphan = {
    ...o,
    dependsOn: [],
    tasks: [...o.tasks, { ...o.tasks[0], id: "t2", text: "遗留任务" }],
  };
  socket.receive({
    type: "project_updated",
    project: {
      ...current,
      objectives: [orphan],
      team: {
        ...current.team,
        runs: { [o.area]: { ...current.team.runs["plan-abcdefgh"], state: "cancelled" } },
      },
    },
  });
  click("项目动态");
  expect(home().textContent).not.toContain("遗留任务");
});
function overviewData() {
  const o = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in o)) throw Error();
  const area = "plan-abcdefgh";
  const steps = ["登录协议", "登录接口", "客户端联调"].map((text, i) => ({
    ...o,
    id: area + "/t" + (i + 1),
    area,
    title: "新版登录 · " + (i + 1) + " 开发",
    status: i ? "active" : "done",
    sessions: [],
    decisions: [],
    dependsOn: i ? [area + "/t" + i] : [],
    tasks: [
      {
        id: "t1",
        text,
        state: ["done", "review", "todo"][i],
        session: i === 1 ? worker.id : undefined,
      },
    ],
  }));
  const run = {
    title: "新版登录",
    profiles: [],
    roles: Object.fromEntries(steps.map((s) => [s.id, "开发"])),
    automatic: true,
    held: {},
  };
  return {
    ...project,
    objectives: steps,
    team: {
      config: builtInTeams[0],
      paused: false,
      workers: {},
      runs: { [area]: run },
      trees: { [steps[1].id + "/t1"]: { phase: "pending" } },
    },
  };
}
it("groups plan tasks once and opens a filtered board from the overview", async () => {
  const calls = planApi();
  const socket = boot(),
    current = overviewData();
  socket.receive({ type: "project_updated", project: current });
  const card = screen.getByRole("region", { name: "新版登录" });
  expect(card.textContent).toContain("1/3");
  expect(card.textContent).toContain("待合并");
  expect(card.textContent).toContain("等待依赖");
  expect(home().textContent).not.toContain("plan-abcdefgh");
  fireEvent.click(within(card).getByRole("button", { name: "暂停计划" }));
  await waitFor(() =>
    expect(calls[0]).toMatchObject({
      action: "controlPlan",
      area: "plan-abcdefgh",
      operation: "pause",
    }),
  );
  fireEvent.click(within(card).getByRole("button", { name: "查看详情" }));
  expect(button("管理计划")).toBeTruthy();
});
it("groups tasks sharing a blocker and keeps every affected task reachable", () => {
  const socket = boot(),
    current = overviewData(),
    client = current.objectives[2];
  current.objectives.push({
    ...client,
    id: client.area + "/t4",
    tasks: [{ ...client.tasks[0], text: "短信联调" }],
  });
  socket.receive({ type: "project_updated", project: current });
  expect(screen.getByRole("region", { name: "新版登录" }).textContent).toContain("等待依赖 2");
  click("项目动态");
  fireEvent.click(screen.getByText("2 项任务等待同一前置条件"));
  expect(button(/短信联调/)).toBeTruthy();
  expect(button(/客户端联调/)).toBeTruthy();
});
it("opens today's report and the complete timeline from their corresponding shortcuts", async () => {
  const socket = boot();
  const event = { id: 1, at: Date.now() - 86400000, kind: "started", title: "历史任务" };
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ action: "collaboration", timeline: [event] }))),
    ),
  );
  socket.receive({ type: "project_updated", project: { ...overviewData(), timelineVersion: 1 } });
  await screen.findByText("历史任务");
  click("查看全部");
  expect(button("全部动态").getAttribute("aria-pressed")).toBe("true");
  expect(home().textContent).toContain("历史任务");
  click("项目概览");
  click(/今日交付/);
  expect(button("今天").getAttribute("aria-pressed")).toBe("true");
});
it("shows new project events after leaving, filters downtime and copies the weekly handoff", async () => {
  const socket = boot(),
    current = overviewData();
  const event = {
    id: 1,
    at: Date.now(),
    kind: "done",
    agent: "Ava",
    title: "已完成的协议",
    area: "plan-abcdefgh",
    objectiveId: current.objectives[0].id,
    taskId: "t1",
  };
  const rows = [event];
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ action: "collaboration", timeline: rows }))),
    ),
  );
  const copy = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  try {
    const update = () =>
      socket.receive({
        type: "project_updated",
        project: { ...current, timelineVersion: rows[0].id },
      });
    update();
    await screen.findByText("已完成的协议");
    click("Agent 状态");
    rows.unshift({
      ...event,
      id: 2,
      kind: "report",
      title: "接口进度",
      ...{ detail: "验证码格式已经确认" },
    });
    update();
    click("项目动态");
    await screen.findByText("接口进度");
    click("离开期间");
    expect(home().textContent).not.toContain("已完成的协议");
    expect(home().textContent).toContain("验证码格式已经确认");
    click("本周");
    expect(home().textContent).toContain("已完成的协议");
    click("复制周报");
    await waitFor(() =>
      expect(copy).toHaveBeenCalledWith(expect.stringContaining("验证码格式已经确认")),
    );
    expect(copy).toHaveBeenCalledWith(expect.stringContaining("客户端联调"));
    fireEvent.change(screen.getByLabelText("筛选项目动态"), { target: { value: "delivery" } });
    expect(
      within(screen.getByRole("region", { name: "动态时间线" })).queryByText("接口进度"),
    ).toBeNull();
    click(/已完成的协议/);
    await act(() => vi.dynamicImportSettled());
    expect(document.querySelector(".bp-detail")?.textContent).toContain("登录协议");
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});
it("can retry a failed history request and keeps the project overview usable", async () => {
  const socket = boot();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            action: "collaboration",
            timeline: [{ id: 1, at: Date.now(), kind: "planned", title: "网络恢复" }],
          }),
        ),
      ),
  );
  socket.receive({ type: "project_updated", project: { ...overviewData(), timelineVersion: 1 } });
  fireEvent.click(await screen.findByRole("button", { name: "重试加载动态" }));
  expect(await screen.findByText("网络恢复")).toBeTruthy();
  expect(button("查看详情")).toBeTruthy();
});

function runningPlan() {
  const calls = planApi(),
    socket = boot(),
    area = "plan-abcdefgh";
  const first = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in first)) throw Error();
  const objectives = planned.steps.slice(0, 2).map((t, i) => ({
    ...first,
    area,
    id: area + "/" + t.id,
    status: i ? "active" : "done",
    title: planned.title + " · " + (i + 1) + " " + t.role,
    goal: "支持登录",
    dependsOn: i ? [area + "/t1"] : [],
    decisions: [],
    sessions: [],
    tasks: [{ id: "t1", text: t.text, state: i ? "todo" : "done" }],
  }));
  const roles = Object.fromEntries(objectives.map((o, i) => [o.id, planned.steps[i].role]));
  const update = (state?: string, revision = 1) =>
    socket.receive({
      type: "project_updated",
      project: {
        ...project,
        objectives,
        team: {
          config: builtInTeams[0],
          workers: {},
          paused: false,
          runs: {
            [area]: {
              roles,
              automatic: true,
              state,
              revision,
              profiles: builtInTeams[0].roles,
              held: { [area + "/t2"]: "上次启动失败" },
            },
          },
        },
      },
    });
  update();
  click("执行计划");
  click(/账号登录.*已完成/);
  return { update, calls };
}

it("appends from the board as a scheduled step and keeps legacy objective creation distinct", async () => {
  const { calls } = runningPlan();
  click("新建任务");
  fireEvent.change(screen.getByLabelText("任务名称"), { target: { value: "接口检查" } });
  click("创建任务");
  await waitFor(() =>
    expect(calls[0]).toMatchObject({ action: "create", asStep: true, text: "接口检查" }),
  );
});
it("pauses a single plan and requires confirmation before cancelling", async () => {
  const { calls, update } = runningPlan();
  click("暂停计划");
  await waitFor(() =>
    expect(calls[0]).toMatchObject({
      action: "controlPlan",
      operation: "pause",
      area: "plan-abcdefgh",
    }),
  );
  update("paused");
  expect(button("恢复计划")).toBeTruthy();
  click("管理计划");
  click("取消计划");
  expect(calls).toHaveLength(1);
  click("确认取消计划");
  await waitFor(() =>
    expect(calls[1]).toMatchObject({ action: "controlPlan", operation: "cancel" }),
  );
  update("cancelled");
  expect(screen.queryByRole("button", { name: "恢复计划" })).toBeNull();
});

it("edits the task graph, reviews downstream impact and saves only after preview", async () => {
  const { calls } = runningPlan();
  click("管理计划");
  expect(screen.getByLabelText<HTMLInputElement>("任务 1").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("当前需求"), { target: { value: "新增短信登录" } });
  click("追加复查");
  click("上移任务 3");
  fireEvent.change(screen.getByLabelText("角色 3"), { target: { value: "前端开发" } });
  click("添加任务");
  fireEvent.change(screen.getByLabelText("任务 4"), { target: { value: "验证短信登录" } });
  click("前置任务 4");
  fireEvent.click(screen.getByLabelText("任务 4 依赖 3"));
  click("预览调整");
  expect(calls).toHaveLength(0);
  click("确认保存");
  await waitFor(() =>
    expect(calls[0]).toMatchObject({
      action: "revisePlan",
      requirement: "新增短信登录",
      plan: {
        steps: [
          { id: "t1" },
          { id: "t3", dependsOn: ["t1"] },
          { id: "t2", role: "前端开发", dependsOn: ["t1", "t3"] },
          { id: "t4", dependsOn: ["t2"] },
        ],
      },
    }),
  );
});

it("restores a pending replan across tabs using the same Lead request", async () => {
  runningPlan();
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks") return Promise.resolve(new Response("{}"));
      if (typeof opts.body !== "string") throw Error("Expected JSON");
      const body = JSON.parse(opts.body) as Record<string, unknown>;
      requests.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({ action: body.action, pending: requests.length < 3, plan: planned }),
        ),
      );
    }),
  );
  click("管理计划");
  fireEvent.change(screen.getByLabelText("当前需求"), { target: { value: "恢复草稿" } });
  click("重新规划");
  click("请 Lead 重新规划");
  await waitFor(() => expect(requests).toHaveLength(2));
  click("Agent 状态");
  click("执行计划");
  click(/账号登录.*已完成/);
  click("管理计划");
  expect(screen.getByLabelText<HTMLTextAreaElement>("当前需求").value).toBe("恢复草稿");
  await screen.findByRole("button", { name: "撤销重新规划" });
  expect(requests.map((r) => r.action)).toEqual(["generatePlan", "readPlan", "readPlan"]);
  expect(requests[2].planId).toBe(requests[0].planId);
});
it("keeps Lead replanning as a draft and detects concurrent plan changes", async () => {
  const { calls, update } = runningPlan();
  click("管理计划");
  click("重新规划");
  fireEvent.change(screen.getByLabelText("调整原因"), { target: { value: "登录验证失败" } });
  click("请 Lead 重新规划");
  await screen.findByRole("button", { name: "撤销重新规划" });
  expect(calls[0]).toMatchObject({ action: "generatePlan", replan: { reason: "登录验证失败" } });
  expect(calls.map((r) => r.action)).toEqual(["generatePlan", "readPlan"]);
  expect(screen.getByLabelText<HTMLInputElement>("任务 1").value).toBe("设计登录流程");
  click("撤销重新规划");
  expect(screen.getByLabelText<HTMLInputElement>("任务 2").value).toBe("登录界面");
  update(undefined, 2);
  expect(screen.getByRole("button", { name: "载入最新计划" })).toBeTruthy();
  expect((button("预览调整") as HTMLButtonElement).disabled).toBe(true);
});

it("starts direct steps manually and shows missing prerequisites before dispatch", async () => {
  const requests = planApi();
  const socket = boot();
  const source = project.objectives.find((o) => o.id === "cli/edits")!;
  if (!("tasks" in source)) throw Error();
  const task = {
    ...source.tasks[0],
    id: "t1",
    text: "撰写说明",
    session: undefined,
    state: "todo",
  };
  const id = "plan-abcdefgh/t1",
    area = "plan-abcdefgh";
  const update = (blocked: boolean) =>
    socket.receive({
      type: "project_updated",
      project: {
        ...project,
        objectives: [
          {
            ...source,
            id,
            area,
            status: "active",
            title: "手动计划 · 开发",
            dependsOn: blocked ? ["absent/t2", "old/t1"] : [],
            tasks: [task],
          },
          { ...source, id: "old/t1", area: "old", title: "旧版设计", status: "dropped", tasks: [] },
        ],
        team: {
          config: builtInTeams[0],
          workers: {},
          paused: false,
          runs: {
            "plan-ijklmnop": { automatic: true, roles: {}, held: {}, profiles: [] },
            [area]: {
              roles: { [id]: "开发" },
              profiles: [],
              held: {},
              automatic: false,
              code: blocked ? [id] : [],
            },
          },
        },
      },
    });
  update(true);
  click("执行计划");
  click(/手动计划.*已完成/);
  expect(screen.queryByRole("button", { name: /暂停(项目)?调度/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "启动独立工作树" })).toBeNull();
  expect(screen.getByText(/absent\/t2（不可用）、旧版设计（已放弃）/)).toBeTruthy();
  update(false);
  expect(screen.getByText("直接交付")).toBeTruthy();
  click("启动直接交付");
  await waitFor(() => expect(requests[0]).toMatchObject({ action: "launchStep", objectiveId: id }));
});

it("keeps pending generation and launch independent from the currently visible workbench tab", async () => {
  let resolve!: (value: Response) => void;
  const request = vi.fn(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  vi.stubGlobal("fetch", request);
  boot();
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "账号登录" } });
  click("生成计划");
  click("Agent 状态");
  const finish = async (action: string) =>
    act(async () => {
      resolve(new Response(JSON.stringify({ action, plan: planned })));
      await Promise.resolve();
    });
  await finish("generatePlan");
  expect(button("Agent 状态").getAttribute("aria-pressed")).toBe("true");
  click("执行计划");
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  await finish("readPlan");
  click("开始执行");
  click("Agent 状态");
  await finish("startPlan");
  expect(button("Agent 状态").getAttribute("aria-pressed")).toBe("true");
  click("执行计划");
  expect(screen.getByLabelText<HTMLTextAreaElement>("需求描述").value).toBe("");
});

it("edits a Lead draft, shows parallel tasks and submits only after approval", async () => {
  const requests = planApi();
  boot();
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "支持邮箱登录" } });
  click("生成计划");
  const input = await screen.findByLabelText("任务 2");
  expect(requests.map((r) => r.action)).toEqual(["generatePlan", "readPlan"]);
  expect(screen.getByLabelText("执行顺序").textContent).toContain("可并行");
  fireEvent.change(input, { target: { value: "实现手机登录页" } });
  fireEvent.change(screen.getByLabelText("角色 2"), { target: { value: "移动端" } });
  click("前置任务 1");
  fireEvent.click(screen.getByLabelText("任务 1 依赖 2"));
  expect(button("开始执行").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("循环");
  fireEvent.click(screen.getByLabelText("任务 1 依赖 2"));
  click("项目概览");
  click("执行计划");
  expect(screen.getByDisplayValue("实现手机登录页")).toBeTruthy();
  click("开始执行");
  await waitFor(() =>
    expect(requests[2]).toMatchObject({
      action: "startPlan",
      projectId: project.id,
      planId: requests[0].planId,
      plan: {
        ...planned,
        steps: [
          planned.steps[0],
          { ...planned.steps[1], text: "实现手机登录页", role: "移动端" },
          planned.steps[2],
        ],
      },
    }),
  );
  expect(await screen.findByRole("region", { name: "项目任务" })).toBeTruthy();
});

it("supports manual planning, removes dependencies with a deleted task and keeps edits after a failed start", async () => {
  const post = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ error: "请稍后再试" }), { status: 409 }));
  vi.stubGlobal("fetch", post);
  boot();
  click("执行计划");
  fireEvent.change(screen.getByLabelText("需求描述"), { target: { value: "编辑器补全" } });
  click("手动拆解");
  click("添加任务");
  fireEvent.change(screen.getByLabelText("任务 2"), { target: { value: "编辑器验收" } });
  click("前置任务 2");
  fireEvent.click(screen.getByLabelText("任务 2 依赖 1"));
  click("删除任务 1");
  expect(screen.getByLabelText<HTMLInputElement>("任务 1").value).toBe("编辑器验收");
  expect(post).not.toHaveBeenCalled();
  click("开始执行");
  expect((await screen.findByRole("alert")).textContent).toContain("请稍后再试");
  expect(screen.getByDisplayValue("编辑器验收")).toBeTruthy();
  expect(button("开始执行").hasAttribute("disabled")).toBe(false);
});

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
it("retains critical tasks outside the active board and flags a stale team draft", async () => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks" || typeof opts.body !== "string")
        return Promise.resolve(new Response("{}"));
      const body = JSON.parse(opts.body) as Record<string, unknown>;
      calls.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: body.action,
            templates: [],
            models: [],
            sources: [{ id: "node:test", command: "node --test", description: "built-in" }],
            fixed: [],
          }),
        ),
      );
    }),
  );
  const socket = boot();
  const update = (version: number) =>
    socket.receive({
      type: "project_updated",
      project: {
        ...project,
        objectives: project.objectives.map((o) =>
          o.id === "cli/edits" ? { ...o, status: "later" } : o,
        ),
        team: {
          config: builtInTeams[0],
          paused: false,
          runs: {},
          workers: {},
          quality: { version, mode: "manual", checks: [], critical: ["cli/edits/t1"] },
        },
      },
    });
  update(1);
  click("测试验收");
  await screen.findByRole("option", { name: "node --test" });
  click("添加检查");
  click("保存配置");
  await waitFor(() =>
    expect(calls.find((c) => c.action === "configureQuality")?.critical).toEqual(["cli/edits/t1"]),
  );
  click("团队配置");
  fireEvent.change(screen.getByLabelText("项目并发上限"), { target: { value: "4" } });
  update(2);
  expect(button("应用到项目").hasAttribute("disabled")).toBe(true);
  click("重新加载");
  expect(button("应用到项目").hasAttribute("disabled")).toBe(false);
});
it("configures checks in the workbench and trials only saved scripts", async () => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks" || typeof opts.body !== "string")
        return Promise.resolve(new Response("{}"));
      const body = JSON.parse(opts.body) as Record<string, unknown>;
      calls.push(body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            action: body.action,
            sources: [{ id: "script:test", command: "node --run test", description: "vitest run" }],
            fixed: ["编译"],
            trial:
              body.action === "tryCheck"
                ? {
                    id: "test1",
                    source: "script:test",
                    state: "failed",
                    durationMs: 90,
                    exitCode: 1,
                    output: "1 failing test",
                  }
                : undefined,
          }),
        ),
      );
    }),
  );
  const socket = boot();
  click("测试验收");
  await screen.findByRole("option", { name: /node --run test/ });
  expect(screen.getByText("编译")).toBeTruthy();
  click("添加检查");
  fireEvent.change(screen.getByLabelText("检查名称 1"), { target: { value: "单元测试" } });
  fireEvent.change(screen.getByLabelText("超时秒数 1"), { target: { value: "60" } });
  fireEvent.click(screen.getByLabelText(/监督模式/));
  fireEvent.click(screen.getByLabelText(/原子落盘/));
  expect(button("试跑").hasAttribute("disabled")).toBe(true);
  click("保存配置");
  const quality = {
    mode: "supervised",
    critical: ["cli/edits/t1"],
    checks: [{ source: "script:test", name: "单元测试", timeout: 60, automatic: true }],
  };
  await waitFor(() =>
    expect(calls.find((c) => c.action === "configureQuality")).toMatchObject({
      version: 0,
      ...quality,
      review: { enabled: true },
    }),
  );
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      team: { config: builtInTeams[0], runs: {}, quality: { version: 1, ...quality } },
    },
  });
  await waitFor(() => expect(button("试跑").hasAttribute("disabled")).toBe(false));
  click("试跑");
  expect(await screen.findByText(/1 failing test/)).toBeTruthy();
  expect(calls.at(-1)).toMatchObject({ action: "tryCheck", version: 1, source: "script:test" });
});

it("opens a checklist and before and after images for whole-plan sign-off", async () => {
  fakeReview(() => ({
    ...evidence,
    delivery: {
      url: "http://localhost:5173",
      before: "https://example.org/old.png",
      after: "https://example.org/new.png",
      criteria: [
        { text: "保留文件权限", passed: true },
        { text: "断电恢复", passed: false },
      ],
      issues: ["重试待补充"],
    },
    gate: {
      mode: "autonomous",
      reason: "等待你验收整体需求。",
      final: {
        title: "原子写入",
        requirement: "任意时刻都能恢复",
        steps: [
          {
            text: "写入文件",
            state: "已交付",
            report: "已同步磁盘",
            objectiveId: "cli/edits",
            taskId: "t2",
          },
        ],
      },
    },
  }));
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  await screen.findByRole("button", { name: "验收整体需求" });
  expect(screen.getByRole("link", { name: "打开功能预览" }).getAttribute("href")).toBe(
    "http://localhost:5173",
  );
  expect(screen.getByAltText("修改前").getAttribute("src")).toContain("old.png");
  expect(screen.getByAltText("修改后").getAttribute("src")).toContain("new.png");
  for (const value of ["保留文件权限", "断电恢复", "重试待补充", "任意时刻都能恢复", "已同步磁盘"])
    expect(screen.getByText(value)).toBeTruthy();
});
it("retrieves accepted delivery logs from completed tasks on demand", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url === "./api/tasks"
              ? {
                  action: "deliveryPreview",
                  preview: {
                    report: "输出已对齐",
                    at: 123,
                    automatic: true,
                    results: [
                      {
                        id: "run",
                        name: "回归",
                        state: "failed",
                        output: "legacy failure",
                        head: "abc",
                        fingerprint: "abc",
                        command: "test",
                        durationMs: 50,
                      },
                    ],
                  },
                }
              : {},
          ),
        ),
      ),
    ),
  );
  boot();
  click("任务看板");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "diff / apply" } });
  click("交付预览");
  expect(await screen.findByText("输出已对齐")).toBeTruthy();
  expect(screen.getByText(/legacy failure/)).toBeTruthy();
});
it("shows merge actions instead of accepting a reviewed code task twice", async () => {
  fakeReview(() => ({ ...evidence, managed: true, pendingMerge: true, canReturn: true }));
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  await screen.findByRole("button", { name: "预览合并" });
  expect(screen.queryByRole("button", { name: "验收通过" })).toBeNull();
  expect(button("退回修改")).toBeTruthy();
});
it("invalidates the local merge preview when the reviewed revision changes", async () => {
  collaborationApi();
  const tasks = globalThis.fetch;
  let version = "v1";
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) =>
      url === "./api/review"
        ? Promise.resolve(
            new Response(
              JSON.stringify({ ...evidence, managed: true, pendingMerge: true, version }),
            ),
          )
        : tasks(url, opts),
    ),
  );
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  fireEvent.click(await screen.findByRole("button", { name: "预览合并" }));
  await screen.findByRole("button", { name: "确认合并到本地" });
  version = "v2";
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "确认合并到本地" })).toBeNull());
  expect(button("预览合并")).toBeTruthy();
});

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

it("keeps individual decision retries reachable on a narrow board and opens the failed session", async () => {
  vi.stubGlobal("innerWidth", 320);
  const name = "frontend-" + "review".repeat(15);
  const sent = { role: "lead", name: lead.name, sessionId: lead.id, state: "sent" };
  const missed = {
    role: "worker",
    name,
    sessionId: worker.id,
    state: "failed",
    tasks: ["t1"],
    reason: "会话暂时无法接收通知。",
    retryToken: "first",
  };
  let retried = false;
  const requests = fakeReview(({ action }) => {
    if (action === "inspect") return evidence;
    if (action === "retryDecision") retried = true;
    return retried
      ? {
          action,
          notified: 2,
          missed: 0,
          recipients: [sent, { role: "worker", name, sessionId: worker.id, state: "queued" }],
        }
      : { action, notified: 1, missed: 1, recipients: [sent, missed] };
  });
  const socket = boot();
  const original = project.objectives.find((o) => o.id === "cli/edits")!;
  const question = { id: "d1", question: "是否保留缓存？" };
  const update = (outcome?: string) =>
    socket.receive({
      type: "project_updated",
      project: { ...project, objectives: [{ ...original, decisions: [{ ...question, outcome }] }] },
    });
  update();
  click(/是否保留缓存/);
  await act(() => vi.dynamicImportSettled());
  click("同意");
  click("确认决策");
  await screen.findByText(/会话暂时无法接收通知/);
  update("同意");
  click(`打开会话：${name}`);
  expect(new URL(location.href).searchParams.get("ws")).toBe(worker.id);
  click("项目工作台");
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  click("查看通知");
  const list = await screen.findByRole("list", { name: "决策通知" });
  expect(list.textContent).toContain(lead.name);
  expect(list.textContent).toContain(name);
  expect(list.textContent).toContain("Worker");
  expect(list.textContent).toContain("相关任务：原子落盘");
  expect(list.textContent).toContain("已投递");
  const retry = within(list).getByRole("button", { name: /重试通知/ });
  fireEvent.click(retry);
  fireEvent.click(retry);
  await within(list).findByText(/已排队/);
  expect(screen.queryByRole("button", { name: /重试通知/ })).toBeNull();
  expect(screen.getByText(/不代表已读或执行/)).toBeTruthy();
  expect(requests.filter((r) => r.action === "decide")).toHaveLength(1);
  expect(requests.filter((r) => r.action === "retryDecision")).toEqual([
    {
      action: "retryDecision",
      projectId: project.id,
      objectiveId: original.id,
      decisionId: "d1",
      retryToken: "first",
    },
  ]);
  click("收起决策");
  click("查看通知");
  await screen.findByText(/已排队/);
  expect(screen.queryByRole("button", { name: /重试通知/ })).toBeNull();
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

it("keeps the developer in charge of review, shows AI feedback and supports takeover", async () => {
  let running = true;
  const requests = fakeReview((body) => {
    if (body.action === "takeover") {
      running = false;
      return { action: "takeover" };
    }
    return {
      ...evidence,
      automationEnabled: true,
      allPassed: true,
      automation: {
        phase: running ? "reviewing" : "manual",
        message: running ? "审查员正在核对" : "请人工处理",
        history: [{ at: 1, feedback: "首次测试失败" }],
        maxReworks: 1,
        ai: running
          ? undefined
          : {
              reviewer: "代码审查员",
              verdict: "changes",
              summary: "需要修复",
              issues: ["退出按钮无响应"],
            },
      },
    };
  });
  boot();
  click(/原子落盘.*全项目改写/);
  await act(() => vi.dynamicImportSettled());
  await screen.findByText("审查员正在核对");
  expect(button("验收通过").hasAttribute("disabled")).toBe(true);
  click("接管验收");
  await screen.findByText("退出按钮无响应");
  expect(requests.some((r) => r.action === "takeover" && r.version === "v1")).toBe(true);
  expect(screen.getByText("首次测试失败")).toBeTruthy();
  click("验收通过");
  expect(button("确认手动验收")).toBeTruthy();
});
it("shows a pending merge in project goals and hides stale review prompts", () => {
  const socket = boot();
  socket.receive({
    type: "project_updated",
    project: {
      ...project,
      team: {
        config: builtInTeams[0],
        workers: {},
        runs: {},
        paused: false,
        trees: {
          "cli/edits/t1": {
            phase: "pending",
            branch: "hienteam/test",
            target: "main",
            cwd: "/task",
            base: "a",
            head: "b",
          },
        },
        reviews: {
          "cli/edits/t1": { phase: "ready", history: [], maxReworks: 2, message: "等待人工验收" },
        },
      },
    },
  });
  expect(document.querySelector('.home-goal[data-state="merge"]')?.textContent).toContain("待合并");
  click("任务看板");
  expect(screen.queryByText("等待人工验收")).toBeNull();
  expect(button("去合并")).toBeTruthy();
});

it("keeps automated reviews visible on the board and out of the human inbox until ready", () => {
  const socket = boot();
  const update = (phase: string) =>
    socket.receive({
      type: "project_updated",
      project: {
        ...project,
        team: {
          config: builtInTeams[0],
          workers: {},
          runs: {},
          paused: phase === "waiting",
          reviews: {
            "cli/edits/t1": {
              phase,
              history: [],
              maxReworks: 2,
              message: phase === "reviewing" ? "独立审查进行中" : "等待确认",
            },
          },
        },
      },
    });
  update("reviewing");
  expect(screen.queryByRole("button", { name: /原子落盘.*全项目改写/ })).toBeNull();
  click("任务看板");
  expect(screen.getByText("独立审查进行中")).toBeTruthy();
  update("waiting");
  expect(button("继续调度")).toBeTruthy();
  update("ready");
  click("项目概览");
  expect(button(/原子落盘.*全项目改写/)).toBeTruthy();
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

it.each(["draft", "upload"])("protects a pending %s from UI reload on Home", (pending) => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.stubGlobal("fetch", () =>
    Promise.resolve(Response.json({ current: { id: "production", buildId: "a" }, previews: [] })),
  );
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:attachment";
      }
      static revokeObjectURL = vi.fn();
    },
  );
  history.replaceState(null, "", "/?ws=" + lead.id);
  const view = render(<App startPage="projects" />);
  try {
    const socket = FakeSocket.instances.at(-1)!;
    act(() => socket.open());
    socket.receive({ ...init, buildId: "a" });
    if (pending === "draft") {
      fireEvent.input(document.querySelector("textarea")!, { target: { value: "unsent" } });
    } else {
      const image = new File(["image"], "shot.png", { type: "image/png" });
      fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [image] } });
      fireEvent.click(document.querySelector(".btn-primary-slot")!);
      expect(button("Uploading")).toBeTruthy();
    }
    click("项目工作台");
    expect(home()).toBeTruthy();
    socket.receive({ ...init, buildId: "b" });
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(sessionStorage.getItem("agentTeamAutoReload")).toBeNull();
    click("Reload");
    if (pending === "draft") {
      expect(confirm).toHaveBeenCalledOnce();
      click("与 Lead 对话");
      expect(document.querySelector("textarea")!.value).toBe("unsent");
    } else {
      expect(alert).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
    }
  } finally {
    view.unmount();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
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
  vi.stubGlobal("innerWidth", 1000);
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
  expect(screen.queryByRole("button", { name: /^待办中心/ })).toBeNull();
  click("Toggle sidebar");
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

it("lost reply on decision retry then reconnect", async () => {
  const { DecisionPanel } = await import("../src/project/DecisionPanel");
  let success = false;
  const requests = fakeReview(({ action }) => {
    if (action === "retryDecision") {
      success = true;
      throw Error("lost response");
    }
    return {
      action,
      notified: success ? 1 : 0,
      missed: success ? 0 : 1,
      recipients: [
        {
          role: "worker",
          name: "Tester",
          sessionId: "ws1",
          state: success ? "sent" : "failed",
          retryToken: success ? undefined : "first",
        },
      ],
    };
  });
  const draw = (mode: "live" | "offline") => (
    <DecisionPanel
      context={{ projectId: "project", mode }}
      objective={{
        ...(project.objectives.find(
          (o) => o.id === "cli/edits",
        )! as import("../src/state/types").Objective),
        tasks: [],
      }}
      decision={{ id: "d1", question: "q", outcome: "done" }}
      sessions={new Map([["ws1", { state: "idle", name: "Tester" }]])}
      onOpenSession={() => {}}
      close={() => {}}
    />
  );
  const ui = render(draw("live"));
  const retry = await screen.findByRole("button", { name: /重试通知/ });
  await act(async () => {
    fireEvent.click(retry);
    await Promise.resolve();
  });
  expect(success).toBe(true);
  ui.rerender(draw("offline"));
  await act(async () => {
    ui.rerender(draw("live"));
    await Promise.resolve();
  });
  expect(requests.filter((r) => r.action === "decisionReceipt")).toHaveLength(2);
});
it("team draft after opening a second tab", async () => {
  fakeReview(() => ({}));
  boot();
  click("Agent 团队");
  await act(async () => {
    click("团队配置");
    await Promise.resolve();
  });
  const select = () => screen.getByLabelText<HTMLSelectElement>("项目并发上限");
  const to = select().value === "3" ? "4" : "3";
  fireEvent.change(select(), { target: { value: to } });
  expect(select().value).toBe(to);
  click("项目概览");
  click("Agent 团队");
  await act(async () => {
    click("团队配置");
    await Promise.resolve();
  });
  expect(select().value).toBe(to);
});

it("groups incidents and routes failed decisions back to their receipt", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            action: "collaboration",
            incidents: [
              {
                kind: "决策通知",
                title: "投递异常样本",
                detail: "一个会话未送达",
                objectiveId: "cli/edits",
                decisionId: "d1",
              },
            ],
          }),
        ),
      ),
    ),
  );
  boot();
  click("异常中心");
  await screen.findByText("投递异常样本");
  expect(button("核对通知")).toBeTruthy();
});

it("opens a task history with review feedback and measured usage", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            action: "collaboration",
            task: {
              events: [],
              rounds: [{ at: 123, feedback: "补测过期验证码", results: [] }],
              usage: [
                {
                  input: 20,
                  output: 18,
                  durationMs: 500,
                  tools: 1,
                  retries: 0,
                  role: "QA",
                  model: "Test",
                },
              ],
            },
          }),
        ),
      ),
    ),
  );
  boot();
  click("任务看板");
  fireEvent.click(document.querySelector(".task-title")!);
  const page = await screen.findByRole("dialog", { name: "任务详情" });
  expect(await within(page).findByText(/补测过期验证码/)).toBeTruthy();
  expect(page.textContent).toContain("38 Token");
  fireEvent.click(within(page).getByRole("button", { name: "关闭详情" }));
  expect(screen.queryByRole("dialog", { name: "任务详情" })).toBeNull();
});

it("restores the selected task filter after visiting the team and groups deliveries", () => {
  boot();
  expect(
    within(screen.getByRole("navigation", { name: "项目视图" })).getAllByRole("button"),
  ).toHaveLength(5);
  click("任务管理");
  fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "原子落盘" } });
  const list = document.querySelector(".task-stack")!;
  fireEvent.scroll(list, { target: { scrollTop: 92 } });
  click("Agent 团队");
  click("任务管理");
  expect(document.querySelector(".task-stack")!.scrollTop).toBe(92);
  expect(screen.getByLabelText<HTMLInputElement>("搜索任务").value).toBe("原子落盘");
  click("交付中心");
  expect(screen.getByRole("region", { name: "交付列表" }).textContent).toContain("原子落盘");
});

function operationsApi(reply: (r: Record<string, unknown>) => object) {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url !== "./api/tasks" || typeof opts.body !== "string")
        return Promise.resolve(new Response("{}"));
      const req = (JSON.parse(opts.body) as { request: Record<string, unknown> }).request;
      calls.push(req);
      return Promise.resolve(
        new Response(JSON.stringify({ action: "collaboration", ...reply(req) })),
      );
    }),
  );
  return calls;
}
it("changes Lead inspection policy and approves a proposed adjustment", async () => {
  const calls = operationsApi(() => ({
    management: {
      mode: "manual",
      minutes: 15,
      reports: [],
      decisions: [],
      proposals: [
        {
          id: "fix1",
          author: "Lead",
          role: "测试工程师",
          state: "pending",
          text: "验证登录",
          dependsOn: ["t1"],
          reason: "遗漏回归",
        },
      ],
    },
  }));
  boot();
  click("项目设置");
  click("Lead 巡检");
  fireEvent.change(await screen.findByLabelText("管理模式"), { target: { value: "assisted" } });
  click("保存策略");
  await waitFor(() =>
    expect(calls).toContainEqual({ op: "managePolicy", mode: "assisted", minutes: 15 }),
  );
  await waitFor(() => expect(button("采纳建议").hasAttribute("disabled")).toBe(false));
  click("采纳建议");
  await waitFor(() =>
    expect(calls).toContainEqual({ op: "resolveProposal", id: "fix1", apply: true }),
  );
});

it("team discussion publishes a task question and pins a conclusion after reading replies", async () => {
  const thread = {
    id: "disc1",
    title: "登录",
    objectiveId: "a/t1",
    taskId: "t1",
    topic: "接口约定",
    posts: [{ id: "msg1", at: 1, author: "后端", body: "字段选用 user_id" }],
  };
  const calls = operationsApi(() => ({ threads: [thread] }));
  boot();
  click("Agent 团队");
  click("团队讨论");
  await screen.findByText("字段选用 user_id");
  fireEvent.change(screen.getByLabelText("发起话题"), { target: { value: "提供登录示例" } });
  click("发起讨论");
  await waitFor(() =>
    expect(calls.find((c) => c.command)).toMatchObject({
      op: "discussions",
      command: { action: "open", topic: "任务讨论", body: "提供登录示例" },
    }),
  );
  const value = await screen.findByLabelText("回复或结论");
  await waitFor(() => expect(value.hasAttribute("disabled")).toBe(false));
  fireEvent.change(value, { target: { value: "使用 user_id" } });
  click("确认结论并置顶");
  await waitFor(() =>
    expect(calls).toContainEqual({
      op: "discussions",
      command: { action: "conclude", id: "disc1", last: "msg1", body: "使用 user_id" },
    }),
  );
});

it("counts accepted code waiting for a merge separately from reviews", () => {
  const socket = boot();
  socket.receive({ type: "project_updated", project: overviewData() });
  click("交付中心");
  click("待合并 · 1");
  expect(screen.getByRole("region", { name: "交付列表" }).textContent).toContain("登录接口");
  expect(button("检查合并")).toBeTruthy();
  expect(button("待验收 · 0")).toBeTruthy();
});

it("does not delete a newer discussion draft when a previous publish finishes", async () => {
  let deliver!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, opts: RequestInit) => {
      if (url === "./api/tasks" && typeof opts.body === "string" && opts.body.includes('"command"'))
        return new Promise<Response>((done) => {
          deliver = done;
        });
      return Promise.resolve(
        new Response(JSON.stringify({ action: "collaboration", threads: [] })),
      );
    }),
  );
  boot();
  click("Agent 团队");
  click("团队讨论");
  const field = () => screen.getByLabelText<HTMLTextAreaElement>("发起话题");
  fireEvent.change(field(), { target: { value: "第一条" } });
  click("发起讨论");
  click("Agent 状态");
  click("团队讨论");
  fireEvent.change(field(), { target: { value: "第二条" } });
  await act(async () => {
    deliver(new Response(JSON.stringify({ action: "collaboration", threads: [] })));
    await Promise.resolve();
  });
  click("Agent 状态");
  click("团队讨论");
  expect(field().value).toBe("第二条");
});
it("prefers today when reopening a dated report from the overview", () => {
  boot();
  click(/今日交付/);
  click("本周");
  click("项目概览");
  click(/今日交付/);
  expect(button("今天").getAttribute("aria-pressed")).toBe("true");
});
