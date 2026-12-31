import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCodeQuote } from "../src/workbench/useCodeQuote";
import { Shortcuts } from "../src/shell/Shortcuts";
import type { Workspace } from "../src/state/useServer";

const current = { id: "a", name: "当前", cwd: "/repo", hostId: "local" } as Workspace;
const owner = { ...current, id: "b", name: "开发", cwd: "/repo/dev" };
const quote = {
  path: "/repo/dev/a.ts",
  from: 3,
  to: 4,
  lang: "ts",
  text: "```\nx",
  crossWorktree: true,
  sourceRoot: { path: owner.cwd, workspaceIds: ["b", "c"] },
};

afterEach(cleanup);

function setup() {
  const drafts: Record<string, string> = { a: "原稿  ", b: "目标草稿" };
  const enterSession = vi.fn();
  const revealComposer = vi.fn();
  function Harness({ sources }: { sources: Workspace[] }) {
    const { askAbout, quoteDialog } = useCodeQuote({
      activeWs: current,
      workspaces: [current, ...sources],
      getText: (id) => drafts[id],
      insertText: (id, text) => (drafts[id] = text),
      enterSession,
      revealComposer,
    });
    return (
      <>
        <button onClick={() => askAbout(quote)}>引用</button>
        {quoteDialog}
      </>
    );
  }
  const view = render(<Harness sources={[owner]} />);
  fireEvent.click(screen.getByText("引用"));
  return {
    drafts,
    enterSession,
    revealComposer,
    update: (sources: Workspace[]) => view.rerender(<Harness sources={sources} />),
  };
}

describe("跨工作树引用", () => {
  it("选择来源会话时仅追加选段，保留两份原稿", () => {
    const { drafts, enterSession } = setup();
    expect(screen.getByRole("dialog").textContent).toContain("/repo/dev/a.ts:3-4");
    expect(screen.getByRole("dialog").textContent).toContain("开发");
    expect(drafts.b).toBe("目标草稿");
    fireEvent.click(screen.getByText("切换到来源会话"));
    expect(enterSession).toHaveBeenCalledWith("b");
    expect(drafts.a).toBe("原稿  ");
    expect(drafts.b).toBe("目标草稿\n\n`a.ts:3-4`\n````ts\n```\nx\n````\n");
  });

  it("来源归档、移除或不唯一时不猜测，留在当前会话使用完整路径", () => {
    const { update, drafts, revealComposer, enterSession } = setup();
    for (const sources of [[{ ...owner, archivedAt: 1 }], [], [owner, { ...owner, id: "c" }]]) {
      update(sources);
      expect(screen.queryByText("切换到来源会话")).toBeNull();
    }
    fireEvent.click(screen.getByText("留在当前会话"));
    expect(drafts.a).toContain("原稿  \n\n`/repo/dev/a.ts:3-4`");
    expect(drafts.b).toBe("目标草稿");
    expect(revealComposer).toHaveBeenCalledOnce();
    expect(enterSession).not.toHaveBeenCalled();
  });

  it("取消不改草稿或切换视图", () => {
    const { drafts, enterSession, revealComposer } = setup();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(drafts).toEqual({ a: "原稿  ", b: "目标草稿" });
    expect(enterSession).not.toHaveBeenCalled();
    expect(revealComposer).not.toHaveBeenCalled();
  });
});

it("快捷键说明不会抢占输入框或其他对话框的问号", () => {
  const view = render(<Shortcuts />);
  fireEvent.keyDown(window, { key: "?" });
  expect(screen.getByRole("dialog").textContent).toContain("Alt+W");
  fireEvent.keyDown(document, { key: "Escape" });
  view.rerender(
    <>
      <Shortcuts />
      <textarea />
    </>,
  );
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "?" });
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(
    <>
      <Shortcuts />
      <section role="dialog" />
    </>,
  );
  fireEvent.keyDown(window, { key: "?" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});
