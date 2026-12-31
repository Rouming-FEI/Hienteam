import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sourceKey, type IntakeSnapshot } from "../../shared/intake";
import { builtInTeams } from "../../shared/teams";
import type { Objective, Project } from "../src/state/useServer";
import { MOCK_PROJECTS } from "../src/dev/mockData";
import { BoardPage } from "../src/project/BoardPage";
import { IntakePanel } from "../src/project/IntakePanel";
import { ScopeEditor, scopeOverlaps } from "../src/project/ScopeEditor";
import { TaskReview } from "../src/project/TaskReview";
import { personalizeWorkflow } from "../src/project/Workflows";
import { WorkflowPicker } from "../src/project/WorkflowPicker";
import { usePlanDraft } from "../src/project/usePlanDraft";

const project = MOCK_PROJECTS[0];
const initial = {
  items: [
    {
      id: "a",
      version: "v1",
      text: "修复退出登录",
      priority: "high",
      state: "open",
      areas: [],
      sources: [],
      parents: [],
      updatedAt: 5,
    },
  ],
  templates: [],
  scopes: {},
  accepted: [],
} satisfies IntakeSnapshot;

function Editor() {
  const draft = usePlanDraft(project.id, true, vi.fn());
  return (
    <>
      <IntakePanel
        project={project}
        draft={draft}
        onPlan={vi.fn()}
        onSession={vi.fn()}
        onBoard={vi.fn()}
        fixture={false}
        ready
        team={[]}
      />
      <WorkflowPicker draft={draft} project={project} enabled />
      <ScopeEditor draft={draft} />
      <output data-testid="result">{JSON.stringify(draft)}</output>
    </>
  );
}

function open() {
  const fetch = vi.fn(() => Promise.resolve(Response.json({ action: "intake", ...initial })));
  vi.stubGlobal("fetch", fetch);
  render(<Editor />);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("transfers the selected item and revision to an editable task without starting any work", async () => {
  const fetch = open();
  fireEvent.click(await screen.findByLabelText("选择 修复退出登录"));
  fireEvent.click(screen.getByRole("button", { name: "创建单任务" }));
  expect(JSON.parse(screen.getByTestId("result").textContent)).toMatchObject({
    requirement: "修复退出登录",
    intake: { items: [{ id: "a", version: "v1" }] },
    plan: { steps: [{ text: "修复退出登录" }] },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("expands workflow parameters, preserving the editable paths and acceptance criteria", async () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "工作流模板" }));
  await screen.findByText("修复退出登录");
  fireEvent.change(screen.getByLabelText("目标"), { target: { value: "登录后闪退" } });
  fireEvent.change(screen.getByLabelText("路径"), { target: { value: "src/login" } });
  fireEvent.change(screen.getByLabelText("平台"), { target: { value: "iOS" } });
  fireEvent.click(screen.getByRole("button", { name: "应用到草稿" }));
  const result = screen.getByTestId("result").textContent;
  expect(result).toContain("登录后闪退");
  expect(result).toContain("iOS");
  expect(result).toContain("src/login");
  expect(result).not.toContain("{goal}");
  expect(screen.getByLabelText<HTMLInputElement>("验收标准 1").value).not.toBe("");
});

it("ignores transitive dependencies, not independent steps starting in different layers", () => {
  const steps = [
    { id: "t1", text: "a", role: "开发", dependsOn: [] },
    { id: "t2", text: "b", role: "开发", dependsOn: ["t1"] },
    { id: "t3", text: "c", role: "开发", dependsOn: ["t2"] },
    { id: "t4", text: "d", role: "开发", dependsOn: [] },
  ];
  const conflicts = scopeOverlaps(steps, {
    t1: { paths: "src/" },
    t2: { paths: "src2" },
    t3: { paths: "./src/auth, docs/auth" },
    t4: { paths: "docs\\auth\\index.md" },
  });
  expect(conflicts).toEqual([{ left: "t3", right: "t4", path: "docs/auth" }]);
});

it("keeps Lead planning manual until the user sends the editable requirement", async () => {
  const fetch = open();
  fireEvent.click(await screen.findByLabelText("选择 修复退出登录"));
  fireEvent.click(screen.getByRole("button", { name: "交给 Lead 规划" }));
  const result = JSON.parse(screen.getByTestId("result").textContent) as {
    requirement: string;
    plan?: unknown;
  };
  expect(result.requirement).toBe("修复退出登录");
  expect(result.plan).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("opens an accepted issue from a demand and captures each suggested line with its origin", async () => {
  const source = { kind: "issue", moduleId: "auth", issueId: "A#1" };
  const ops: unknown[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const payload: unknown = JSON.parse(init.body);
    if (payload && typeof payload === "object" && "request" in payload) ops.push(payload.request);
    return Promise.resolve(
      Response.json({
        action: "intake",
        ...initial,
        items: [{ ...initial.items[0], sources: [source] }],
      }),
    );
  });
  render(
    <BoardPage
      project={project}
      initialIssueId="A#1"
      issues={[
        {
          id: "auth",
          title: "授权",
          groups: [],
          objectives: [],
          updatedAt: 5,
          issues: [
            {
              id: "A#1",
              state: "accepted",
              text: "修复超时\n\n修复白屏",
              tags: [],
              objectives: [],
            },
          ],
        },
      ]}
      reviewMode="live"
      sessions={new Map()}
      onClose={vi.fn()}
      onOpenSession={vi.fn()}
      onAskLead={null}
      onRename={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "加入需求池" }));
  await screen.findByText(/待规划 · 修复退出登录/);
  fireEvent.click(screen.getByLabelText("按行批量添加"));
  fireEvent.click(screen.getByRole("button", { name: "确认添加" }));
  await screen.findByText("已添加 2 条需求。");
  expect(ops.at(-1)).toMatchObject({ op: "add", source, texts: ["修复超时", "修复白屏"] });
});

it("does not discard selected requirements when a successful workflow has no parameter markers", () => {
  const plan = {
    title: "通用回归",
    steps: [{ id: "t2", role: "测试工程师", text: "执行回归", dependsOn: [] }],
  };
  const expanded = personalizeWorkflow(
    { plan, name: "通用回归", requirement: "汇报复现记录", automatic: false, worktrees: false },
    { goal: "退出登录时闪退", path: "src/login", platform: "Android" },
  );
  expect(expanded.requirement).toContain("退出登录时闪退");
  expect(expanded.requirement).toContain("汇报复现记录");
  expect(expanded.requirement).toContain("Android");
  expect(expanded.scopes.t2.paths).toBe("src/login");
});

it("requires explicit snapshot restoration from a live task review without reopening its demand", async () => {
  const area = "plan-12345678";
  const source = { kind: "issue" as const, moduleId: "client", issueId: "login" };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", (url: string, init: { body: string }) => {
    if (url === "./api/review")
      return Promise.resolve(Response.json({ error: "验收版本已失效" }, { status: 409 }));
    const payload: unknown = JSON.parse(init.body);
    if (payload && typeof payload === "object" && "request" in payload) {
      const op = payload.request;
      if (op && typeof op === "object" && "op" in op && op.op !== "read") writes.push(op);
    }
    return Promise.resolve(
      Response.json({
        action: "intake",
        ...initial,
        items: [{ ...initial.items[0], sources: [source], areas: [area] }],
        issues: {
          [sourceKey(source)]: writes.length
            ? { mode: "open" }
            : { mode: "restore", version: "i1", text: "登录后白屏" },
        },
      }),
    );
  });
  render(
    <TaskReview
      context={{ projectId: "demo", mode: "live" }}
      sessions={new Map()}
      objective={{
        id: area + "/t2",
        area,
        title: "登录",
        goal: "不再白屏",
        status: "active",
        priority: "high",
        sessions: [],
        decisions: [],
        dependsOn: [],
        updatedAt: 5,
        tasks: [{ id: "t1", state: "review", text: "验证登录流程" }],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "需求来源与验收标准" }));
  fireEvent.click(await screen.findByRole("button", { name: "恢复已关闭问题 login" }));
  expect(screen.getByText(/登录后白屏/)).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "确认恢复问题" }));
  await screen.findByText(/问题 login 已打开/);
  expect(writes).toEqual([
    {
      op: "reopenIssue",
      item: { id: "a", version: "v1" },
      source,
      mode: "restore",
      version: "i1",
    },
  ]);
});

it("saves a revised completed plan with only its surviving acceptance criteria", async () => {
  const area = "plan-revision";
  const goal: Objective = {
    ...(project.objectives[0] as Objective),
    area,
    id: area + "/t1",
    status: "done",
    tasks: [{ id: "t1", state: "done", text: "测试登录" }],
  };
  const revised: Project = {
    ...project,
    objectives: [goal],
    team: {
      config: builtInTeams[0],
      workers: {},
      paused: false,
      runs: {
        [area]: {
          title: "精简验证",
          requirement: "保证登录成功",
          roles: { [goal.id]: "测试工程师" },
          automatic: false,
          profiles: [],
          held: {},
        },
      },
    },
  };
  const requests: { op: string; value?: { scopes: unknown } }[] = [];
  const kept = { criteria: "能正常登录" };
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const { request } = JSON.parse(init.body) as { request: (typeof requests)[number] };
    requests.push(request);
    return Promise.resolve(
      Response.json({
        action: "intake",
        ...initial,
        scopes: { [area]: { t1: kept, t2: { criteria: "已删除的要求" } } },
      }),
    );
  });
  function Picker() {
    const draft = usePlanDraft(revised.id, true, vi.fn());
    return <WorkflowPicker project={revised} draft={draft} enabled />;
  }
  render(<Picker />);
  fireEvent.click(screen.getByRole("button", { name: "工作流模板" }));
  fireEvent.change(screen.getByLabelText("选择工作流"), { target: { value: area } });
  fireEvent.click(await screen.findByRole("button", { name: "从计划新建模板" }));
  await screen.findByText("已保存工作流模板。");
  expect(requests.at(-1)?.op).toBe("save");
  expect(requests.at(-1)?.value?.scopes).toEqual({ t1: kept });
});
