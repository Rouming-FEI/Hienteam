import { afterEach, beforeEach, it, vi, expect } from "vitest";
import { useRef, useState } from "react";
import { render, renderHook, act, fireEvent } from "@testing-library/react";
import { useHistorySearch } from "../src/shell/useHistorySearch";
import { useTranscriptScroll } from "../src/shell/useTranscriptScroll";
import { useServer } from "../src/state/useServer";
import { App } from "../src/App";
import { FakeSocket, message, openWorkspaces } from "./fakeSocket";

const click = (selector: string) => fireEvent.click(document.querySelector(selector)!);
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const query = (value: string) => {
  if (!document.querySelector(".search-bar input")) {
    fireEvent.click(document.querySelector('[aria-label="搜索消息"]')!);
  }
  fireEvent.change(document.querySelector(".search-bar input")!, { target: { value } });
  wait(201);
};
const hits = (query: string, workspaceId = "beta", messageId = "m42") => ({
  type: "search_results",
  query,
  hits: [{ workspaceId, workspaceName: workspaceId, messageId, timestamp: 1, snippet: query }],
});
function boot() {
  render(<App />);
  return openWorkspaces();
}
beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("opens a message from a deep link with no matching search or current session", () => {
  const notice = vi.fn();
  const { result } = renderHook(() => {
    const server = useServer();
    const [id, select] = useState<string | null>(null);
    const search = useHistorySearch(server, id, select);
    const scroll = useTranscriptScroll(
      server.workspaces.find((w) => w.id === id),
      server,
      useRef<HTMLDivElement>(null),
      search,
      notice,
    );
    return { search, scroll };
  });
  const socket = openWorkspaces();
  act(() => result.current.search.jumpToMessage("alpha", "m19"));
  expect(socket.frames().filter((f) => f.type === "load_messages")).toMatchObject([
    { workspaceId: "alpha" },
  ]);
  socket.receive({
    type: "workspace_messages",
    workspaceId: "alpha",
    messages: [message(20), message(21)],
    hasMore: true,
  });
  expect(
    socket
      .frames()
      .filter((f) => f.type === "load_messages")
      .at(-1)?.before,
  ).toBe(20);
  socket.receive({
    type: "workspace_messages",
    workspaceId: "alpha",
    before: 20,
    messages: [message(19)],
    hasMore: false,
  });
  expect(result.current.scroll.highlightMsgId).toBe("m19");
  expect(notice).not.toHaveBeenCalled();
});

it("ignores late search replies and closes the mobile drawer when jumping", () => {
  const socket = boot();
  click(".mobile-menu-btn");
  query("old");
  query("latest");
  expect(
    socket
      .frames()
      .filter((f) => f.type === "search")
      .map((f) => f.query),
  ).toEqual(["old", "latest"]);
  socket.receive(hits("latest"));
  socket.receive(hits("old", "alpha"));
  expect(document.querySelector(".search-result-snippet")?.textContent).toBe("latest");
  expect(document.querySelector(".sidebar-open")).not.toBeNull();
  click(".search-result-item");
  expect(document.querySelector(".sidebar-open")).toBeNull();
  expect(document.querySelector(".sidebar-overlay.closing")).not.toBeNull();
  expect(document.querySelector(".panel-title")?.textContent).toContain("beta");
  socket.receive({
    type: "workspace_messages",
    workspaceId: "beta",
    messages: [message(42)],
    hasMore: false,
  });
  expect(document.querySelector("#msg-m42.message-highlight")).not.toBeNull();
  wait(410);
  expect(document.querySelector(".sidebar-overlay")).toBeNull();
});
it("retries the current search on reconnect", () => {
  const socket = boot();
  query("lost");
  act(() => socket.drop());
  wait(2001);
  const next = FakeSocket.instances.at(-1)!;
  act(() => next.open());
  wait(201);
  expect(next.frames().filter((f) => f.type === "search")).toMatchObject([{ query: "lost" }]);
  next.receive(hits("lost"));
  expect(document.querySelector(".search-result-snippet")?.textContent).toBe("lost");
});
it("retains the latest directory suggestions when a previous prefix replies late", () => {
  const socket = boot();
  click('[title="新建工作区"]');
  const input = document.querySelector<HTMLInputElement>(".path-field input")!;
  for (const value of ["/a", "/ab"]) {
    fireEvent.change(input, { target: { value } });
    wait(121);
  }
  expect(
    socket
      .frames()
      .filter((f) => f.type === "list_dirs")
      .map((f) => f.prefix),
  ).toEqual(["/a", "/ab"]);
  socket.receive({ type: "dirs", prefix: "/ab", dirs: ["/abc/", "/abd/"] });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  socket.receive({ type: "dirs", prefix: "/a", dirs: ["/a/"] });
  expect(document.querySelector(".dir-suggest-item.active")?.textContent).toBe("/abd/");
  socket.receive({ type: "dirs", prefix: "/ab", dirs: ["/abc/"] });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input.value).toBe("/abc/");
});
it("offers archived project sessions and never broadens a deleted project filter", () => {
  const socket = boot();
  socket.receive({
    type: "project_updated",
    project: {
      id: "p",
      name: "infra",
      root: "/repo",
      createdAt: 1,
      leadWorkspaceId: "archived",
      objectives: [],
    },
  });
  socket.receive({
    type: "workspace_created",
    workspace: {
      id: "archived",
      name: "old",
      hostId: "local",
      cwd: "/repo",
      project: "repo",
      createdAt: 1,
      archivedAt: 2,
      agents: [],
      messages: [],
      projectLink: { projectId: "p", role: "lead" },
    },
  });
  query("release");
  click(".search-filters summary");
  fireEvent.change(document.querySelector('[aria-label="搜索项目"]')!, { target: { value: "p" } });
  wait(201);
  const request = socket
    .frames()
    .filter((f) => f.type === "search")
    .at(-1)!;
  expect(request.filters).toEqual({ projectId: "p" });
  const options = document.querySelectorAll<HTMLOptionElement>('[aria-label="搜索会话"] option');
  expect([...options].map((option) => option.value)).toEqual(["", "archived"]);
  socket.receive({ ...hits("release", "archived"), requestId: request.requestId });
  expect(document.querySelector(".search-result-ws")?.textContent).toBe("archived");
  socket.receive({ type: "project_deleted", projectId: "p" });
  wait(201);
  expect(document.querySelector(".search-result-item")).toBeNull();
  expect(document.querySelector(".search-empty")?.textContent).toContain("已删除");
  expect(socket.frames().filter((f) => f.type === "search")).toHaveLength(2);
});
it("keeps identical queries separate across filter changes and rejects superseded replies", () => {
  const socket = boot();
  query("text");
  const original = socket
    .frames()
    .filter((f) => f.type === "search")
    .at(-1)!;
  socket.receive({ ...hits("text"), requestId: original.requestId });
  const filter = (label: string, value: string) =>
    fireEvent.change(document.querySelector(`[aria-label="${label}"]`)!, { target: { value } });
  click(".search-filters summary");
  filter("搜索会话", "alpha");
  expect(document.querySelector(".search-result-item")).toBeNull();
  filter("消息类型", "agent");
  filter("开始日期", "2026-04-02");
  filter("结束日期", "2026-04-02");
  wait(201);
  const scoped = socket
    .frames()
    .filter((f) => f.type === "search")
    .at(-1)!;
  expect(scoped.requestId).not.toBe(original.requestId);
  expect(scoped.filters).toEqual({
    workspaceId: "alpha",
    kind: "agent",
    since: new Date(2026, 3, 2).getTime(),
    until: new Date(2026, 3, 3).getTime(),
  });
  socket.receive({ ...hits("text", "alpha", "m21"), requestId: scoped.requestId });
  socket.receive({ ...hits("text"), requestId: original.requestId });
  expect(document.querySelector(".search-result-ws")?.textContent).toBe("alpha");
  click(".search-reset");
  wait(201);
  const fresh = socket
    .frames()
    .filter((f) => f.type === "search")
    .at(-1)!;
  expect(fresh.filters).toBeUndefined();
  socket.receive({ ...hits("text"), requestId: original.requestId });
  expect(document.querySelector(".search-result-item")).toBeNull();
  socket.receive({ ...hits("text", "alpha", "m20"), requestId: fresh.requestId });
  expect(document.querySelector(".search-result-ws")?.textContent).toBe("alpha");
});
it("distinguishes the page limit from an exhausted history", () => {
  const socket = boot();
  query("old");
  socket.receive(hits("old", "alpha", "gone"));
  click(".search-result-item");
  for (let before = 20; before > 10; before--) {
    socket.receive({
      type: "workspace_messages",
      workspaceId: "alpha",
      before,
      messages: [message(before - 1)],
      hasMore: true,
    });
  }
  expect(document.querySelector(".search-navigation")?.textContent).toContain("已加载 10 页");
  expect(document.querySelector(".info-toast")).toBeNull();
  query("missing");
  socket.receive(hits("missing", "alpha", "gone"));
  click(".search-result-item");
  socket.receive({
    type: "workspace_messages",
    workspaceId: "alpha",
    before: 10,
    messages: [],
    hasMore: false,
  });
  expect(document.querySelector(".info-toast")?.textContent).toContain("历史记录中找不到这条消息");
  expect(document.querySelector(".search-continue")).toBeNull();
});
it("keeps the target through multiple ten-page chunks and stops on the matching message", () => {
  const socket = boot();
  query("ancient");
  socket.receive(hits("ancient", "alpha", "m-1"));
  click(".search-result-item");
  for (let before = 20; before >= 0; before--) {
    if (before === 10 || before === 0) {
      wait(4000);
      const requests = socket
        .frames()
        .filter((f) => f.type === "load_messages" && f.before != null);
      expect(requests).toHaveLength(20 - before);
      const nav = document.querySelector(".main-panel .search-navigation")!;
      expect(nav.textContent).toContain(`已加载 ${20 - before} 页`);
      fireEvent.click(nav.querySelector(".search-continue")!);
    }
    expect(
      socket
        .frames()
        .filter((f) => f.type === "load_messages")
        .at(-1),
    ).toMatchObject({
      workspaceId: "alpha",
      before,
      limit: 200,
    });
    socket.receive({
      type: "workspace_messages",
      workspaceId: "alpha",
      before,
      messages: [message(before - 1)],
      hasMore: true,
    });
  }
  expect(document.querySelector("#msg-m-1.message-highlight")).not.toBeNull();
  expect(document.querySelector(".search-continue")).toBeNull();
  expect(socket.frames().some((f) => f.before === -1)).toBe(false);
});
it("steps between hits on mobile and returns to the selected result without repeating the search", () => {
  const socket = boot();
  click(".mobile-menu-btn");
  query("text");
  socket.receive({
    type: "search_results",
    query: "text",
    hits: [hits("text", "alpha", "m21").hits[0], hits("text", "alpha", "m20").hits[0]],
  });
  click(".search-result-item");
  expect(document.querySelector(".sidebar-open")).toBeNull();
  expect(document.querySelector(".main-panel .search-navigation")?.textContent).toContain("1 / 2");
  expect(document.querySelector('[aria-label="上一条结果"]:disabled')).not.toBeNull();
  click('[aria-label="下一条结果"]');
  expect(document.querySelector("#msg-m20.message-highlight")).not.toBeNull();
  expect(document.querySelector('[aria-label="下一条结果"]:disabled')).not.toBeNull();
  click('[aria-label="上一条结果"]');
  expect(document.querySelector("#msg-m21.message-highlight")).not.toBeNull();
  click('[aria-label="返回搜索结果"]');
  wait(300);
  expect(document.querySelector<HTMLInputElement>(".sidebar-open .search-bar input")?.value).toBe(
    "text",
  );
  const items = document.querySelectorAll(".sidebar-open .search-result-item");
  expect(items).toHaveLength(2);
  expect(items[0].getAttribute("aria-current")).toBe("true");
  expect(socket.frames().filter((f) => f.type === "search")).toHaveLength(1);
});
it("drops removed sessions from hit navigation and cancels automatic paging on a new query", () => {
  const socket = boot();
  query("old");
  socket.receive({
    type: "search_results",
    query: "old",
    hits: [hits("old", "alpha", "m5").hits[0], hits("old").hits[0]],
  });
  click(".search-result-item");
  socket.receive({ type: "workspace_deleted", workspaceId: "beta" });
  expect(document.querySelector(".search-navigation")?.textContent).toContain("1 / 1");
  expect(document.querySelector('[aria-label="下一条结果"]:disabled')).not.toBeNull();
  query("new");
  socket.receive({
    type: "workspace_messages",
    workspaceId: "alpha",
    before: 20,
    messages: [message(19)],
    hasMore: true,
  });
  expect(document.querySelector(".search-navigation")).toBeNull();
  expect(socket.frames().some((f) => f.before === 19)).toBe(false);
  socket.receive(hits("new"));
  expect(document.querySelector(".search-result-item")).toBeNull();
});
it("follows a workspace URL and its history without dropping other parameters", () => {
  history.replaceState(null, "", "/?ws=beta&tab=x");
  boot();
  expect(document.querySelector(".panel-title")?.textContent).toContain("beta");
  fireEvent.click(
    [...document.querySelectorAll(".task-name-text")].find(
      (el) => el.firstChild?.textContent === "alpha",
    )!,
  );
  expect(location.search).toBe("?ws=alpha&tab=x");
  history.replaceState(null, "", "/?ws=beta&tab=x");
  fireEvent(window, new PopStateEvent("popstate"));
  expect(document.querySelector(".panel-title")?.textContent).toContain("beta");
});
it("updates the workspace URL after the selected workspace is deleted", () => {
  history.replaceState(null, "", "/?ws=beta&tab=x");
  const socket = boot();
  socket.receive({ type: "workspace_deleted", workspaceId: "beta" });
  expect(document.querySelector(".panel-title")?.textContent).toContain("alpha");
  expect(location.search).toBe("?ws=alpha&tab=x");
});
it("waits for a cached workspace to resync before declaring a search miss", () => {
  const socket = boot();
  socket.receive({
    type: "workspace_messages",
    workspaceId: "beta",
    messages: [message(41)],
    hasMore: false,
  });
  query("latest");
  socket.receive(hits("latest"));
  click(".search-result-item");
  socket.receive({
    type: "workspace_messages",
    workspaceId: "beta",
    messages: [message(41), message(42)],
    hasMore: false,
  });
  expect(document.querySelector(".info-toast")).toBeNull();
  expect(document.querySelector("#msg-m42.message-highlight")).not.toBeNull();
});
it("does not count a latest page resync as a second older page", () => {
  const socket = boot();
  const page = {
    type: "workspace_messages",
    workspaceId: "beta",
    messages: [message(41)],
    hasMore: true,
  };
  socket.receive(page);
  query("ancient");
  socket.receive(hits("ancient", "beta", "ancient"));
  click(".search-result-item");
  socket.receive(page);
  expect(socket.frames().filter((f) => f.type === "load_messages" && f.before === 41)).toHaveLength(
    1,
  );
});
it("reveals the current chat when jumping to a search hit from editor-only mode", async () => {
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(
      url.startsWith("api/files/roots?")
        ? new Response(null, { status: 404 })
        : Response.json({ kind: "text", path: "/repo/app.ts", content: "const x = 1;" }),
    ),
  );
  const socket = boot();
  socket.receive({
    type: "new_message",
    workspaceId: "alpha",
    message: { ...message(22), content: "Changed `app.ts`." },
  });
  click(".message-content .file-ref");
  await act(() => vi.dynamicImportSettled());
  click('.titlebar [aria-label="仅编辑器"]');
  expect(document.querySelector('.main-panel[aria-hidden="true"]')).not.toBeNull();

  query("text 20");
  socket.receive(hits("text 20", "alpha", "m20"));
  click(".search-result-item");
  expect(
    document.querySelector(".main-panel:not(.wb-pane-hidden) #msg-m20.message-highlight"),
  ).not.toBeNull();
  expect(document.querySelector(".workbench-editor")).not.toBeNull();
});
it("keeps the most recent highlight for its full duration", () => {
  const socket = boot();
  query("first");
  socket.receive(hits("first", "alpha", "m20"));
  click(".search-result-item");
  wait(1750);
  query("second");
  socket.receive(hits("second", "alpha", "m21"));
  click(".search-result-item");
  wait(200);
  expect(document.querySelector("#msg-m21.message-highlight")).not.toBeNull();
});
it("waits for resync even when a cached workspace contains the hit", () => {
  const socket = boot();
  const page = {
    type: "workspace_messages",
    workspaceId: "beta",
    messages: [message(42)],
    hasMore: false,
  };
  socket.receive(page);
  query("latest");
  socket.receive(hits("latest"));
  click(".search-result-item");
  expect(document.querySelector("#msg-m42.message-highlight")).toBeNull();
  socket.receive({ ...page, messages: [message(43)] });
  expect(document.querySelector(".info-toast")?.textContent).toContain("历史记录中找不到这条消息");
});
it("resyncs the current page when disconnect and reconnect are batched", () => {
  const socket = boot();
  act(() => {
    socket.drop();
    fireEvent(window, new Event("online"));
    openWorkspaces();
  });
  const replacement = FakeSocket.instances.at(-1)!;
  expect(replacement).not.toBe(socket);
  expect(replacement.frames().filter((f) => f.type === "load_messages")).toMatchObject([
    { workspaceId: "alpha" },
  ]);
});
