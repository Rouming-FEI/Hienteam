import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { Workspace } from "../../src/workspace/workspace";
import { HostRegistry } from "../../src/session/host";
import { closeHistory, loadWorkspaceMessages } from "../../src/workspace/state";
import { WorkspacePersistence } from "../../src/server/persistence";

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    closeHistory(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  vi.useFakeTimers();
  const base = fs.mkdtempSync(path.join(tmpdir(), "save-failure-"));
  roots.push(base);
  const ws = new Workspace("ws", "demo", "p", "local", base, new HostRegistry());
  ws.setMessages([
    {
      id: "m",
      kind: "user",
      agentId: null,
      content: "private text",
      timestamp: 1,
      status: "queued",
      queuedPrompt: "hidden internal prompt",
    },
  ]);
  const errorPath = path.join(base, ".agent-team", "cache");
  fs.mkdirSync(path.dirname(errorPath));
  fs.writeFileSync(errorPath, "blocked");
  const notify = vi.fn();
  const changed = vi.fn();
  const db = new WorkspacePersistence(base, new Map([[ws.id, ws]]), changed, notify);
  return { base, ws, db, notify, changed, unblock: () => fs.unlinkSync(errorPath) };
}

describe("workspace persistence", () => {
  it("keeps dirty history, exports the conversation without internal prompts and recovers after disk failure", () => {
    const { base, ws, db, notify, changed, unblock } = setup();
    db.schedule(ws.id);
    vi.advanceTimersByTime(500);
    expect(db.status().failures).toMatchObject([{ workspaceId: ws.id, attempts: 1 }]);
    expect(JSON.stringify(db.status())).not.toContain(base);
    expect(JSON.stringify(db.exportPending())).toContain("private text");
    expect(JSON.stringify(db.exportPending())).not.toContain("hidden internal prompt");
    db.schedule(ws.id);
    vi.advanceTimersByTime(5000);
    expect(db.status().failures).toMatchObject([{ attempts: 2 }]);
    expect(notify).toHaveBeenCalledTimes(1);
    unblock();
    vi.advanceTimersByTime(5000);
    expect(loadWorkspaceMessages(base, ws.id)[0].content).toBe("private text");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(db.status().failures).toEqual([]);
    expect(db.exportPending()).toEqual([]);
  });

  it("does not recreate removed workspaces after a failed immediate write", () => {
    const { base, ws, db, unblock } = setup();
    expect(() => db.flush(ws.id, true)).toThrow();
    db.forget(ws.id);
    unblock();
    vi.advanceTimersByTime(60_000);
    expect(db.status().failures).toEqual([]);
    expect(fs.existsSync(path.join(base, ".agent-team", "cache"))).toBe(false);
  });
});
