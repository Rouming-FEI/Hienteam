import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { MOCK_PROJECTS, MOCK_PROJECT_WORKSPACES } from "../src/dev/mockData";
import type { Project, Workspace } from "../src/state/useServer";
import { FakeSocket } from "./fakeSocket";

const project = MOCK_PROJECTS[0];
const second = { ...project, id: "second", name: "Tools", leadWorkspaceId: null, objectives: [] };
const worker: Workspace = {
  ...MOCK_PROJECT_WORKSPACES[1],
  id: "tools-worker",
  name: "Choose a compiler",
  projectLink: { role: "worker", projectId: second.id },
  agents: [],
  awaitsUser: true,
  pendingQuestion: { text: "Use **Clang** or `GCC`?", at: 1000 },
};
const initial = {
  type: "init",
  workspaces: [...MOCK_PROJECT_WORKSPACES, worker],
  projects: [project, second],
  config: { presets: [], models: [], hosts: {}, commands: [] },
  hosts: [],
};

function boot() {
  localStorage.setItem("activeWsId", MOCK_PROJECT_WORKSPACES[1].id);
  render(<App />);
  const socket = FakeSocket.instances.at(-1)!;
  act(() => socket.open());
  return socket;
}

const trigger = () => screen.getByRole("button", { name: /^待办中心/ });
const inbox = () => screen.getByRole("dialog", { name: "待办中心" });
const tick = () =>
  act(() => {
    vi.advanceTimersByTime(20);
  });

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Inbox in the workbench", () => {
  it("distinguishes loading, no pending items, unreadable objectives and stale snapshots", () => {
    const socket = boot();
    fireEvent.click(trigger());
    expect(inbox().textContent).toContain("正在加载");
    socket.receive({ ...initial, workspaces: [], projects: [] });
    expect(inbox().textContent).toContain("暂无待办");
    socket.receive({
      type: "project_updated",
      project: { ...second, objectives: [{ id: "broken", error: "bad format" }] },
    });
    expect(inbox().textContent).toContain("读取失败");
    expect(inbox().textContent).not.toContain("暂无待办");
    socket.receive(initial);
    expect(trigger().textContent).toContain("7");
    act(() => socket.drop());
    expect(inbox().textContent).toContain("上次同步");
    const row = within(inbox()).getByRole("button", { name: /Choose a compiler/ });
    expect(row.hasAttribute("disabled")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const next = FakeSocket.instances.at(-1)!;
    act(() => next.open());
    expect(inbox().textContent).toContain("上次同步");
    next.receive({ ...initial, workspaces: MOCK_PROJECT_WORKSPACES });
    expect(trigger().textContent).toContain("6");
    expect(inbox().textContent).not.toContain("上次同步");
    expect(inbox().textContent).not.toContain(worker.name);
    tick();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(trigger());
  });

  it("opens a worker without dismissing its item and follows updates from another client", () => {
    const socket = boot();
    socket.receive(initial);
    const draft = document.querySelector("textarea")!;
    fireEvent.change(draft, { target: { value: "unfinished" } });
    const sent = socket.sent.length;
    fireEvent.click(trigger());
    expect(socket.sent).toHaveLength(sent);
    expect(inbox().textContent).toContain("Tools");
    const reply = within(inbox()).getByRole("button", { name: /Choose a compiler/ });
    expect(reply.textContent).toContain("Use Clang or GCC?");
    fireEvent.click(reply);
    tick();
    expect(localStorage.getItem("activeWsId")).toBe(worker.id);
    expect(trigger().textContent).toContain("7");
    fireEvent.click(trigger());
    const update = { type: "workspace_updated", workspace: { ...worker, awaitsUser: undefined } };
    socket.receive(update);
    socket.receive(update);
    expect(trigger().textContent).toContain("6");
    expect(inbox().textContent).not.toContain(worker.name);
    const resolved: Project = {
      ...project,
      objectives: project.objectives.map((o) =>
        "decisions" in o && o.id === "foundation/identity" ? { ...o, decisions: [] } : o,
      ),
    };
    socket.receive({ type: "project_updated", project: resolved });
    expect(trigger().textContent).toContain("5");
    socket.receive({ type: "project_deleted", projectId: project.id });
    expect(inbox().textContent).toContain("暂无待办");
    socket.receive(initial);
    socket.receive({ type: "workspace_deleted", workspaceId: worker.id });
    expect(trigger().textContent).toContain("6");
    fireEvent.keyDown(document, { key: "Escape" });
    const workspaces = screen.getByRole("region", { name: "工作区" });
    fireEvent.click(within(workspaces).getByText(MOCK_PROJECT_WORKSPACES[1].name));
    tick();
    expect(document.querySelector("textarea")!.value).toBe("unfinished");
  });

  it("selects the requested objective, then restores normal board navigation on close", async () => {
    const socket = boot();
    socket.receive(initial);
    for (const title of ["远程 FS 怎么处理？", "原子落盘"]) {
      fireEvent.click(trigger());
      fireEvent.click(within(inbox()).getByText(title));
      await act(() => vi.dynamicImportSettled());
      expect(document.querySelector(".bp-detail")?.textContent).toContain(title);
      fireEvent.click(document.querySelector(".bp-close")!);
    }
    fireEvent.click(document.querySelector('.ws-board-btn[aria-label$=" 的目标"]')!);
    await act(() => vi.dynamicImportSettled());
    expect(document.querySelector(".bp-detail")?.textContent).toContain("声明身份");
  });
});
