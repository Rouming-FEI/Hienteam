import { describe, expect, it } from "vitest";
import { HostRegistry } from "../../src/session/host";
import { Workspace, type Message } from "../../src/workspace/workspace";
import { summarizeMessages } from "../../src/workspace/summary";
import { FakeHost } from "./fakes";

function message(timestamp: number, index: number): Message {
  return { id: String(index), timestamp, kind: "user", agentId: null, content: "", status: "done" };
}

function workspace(...times: number[]) {
  const registry = new HostRegistry();
  registry.register(new FakeHost());
  const ws = new Workspace("ws", "test", "proj", "local", "/tmp", registry);
  ws.setMessages(times.map(message));
  return ws;
}

describe("workspace history pages", () => {
  it("returns a full older page plus all neighbours at the cursor, without charging them to the limit", () => {
    const ws = workspace(1, 2, 2, 3, 3, 3, 5);
    const page = (before: number) => {
      const { messages, hasMore } = ws.historyPage(before, 2);
      return [messages.map((m) => m.id), hasMore];
    };
    expect(page(Infinity)).toEqual([["5", "6"], true]);
    expect(page(4)).toEqual([["4", "5"], true]);
    expect(page(3)).toEqual([["1", "2", "3", "4", "5"], true]);
    expect(page(2)).toEqual([["0", "1", "2"], false]);
    expect(page(1)).toEqual([["0"], false]);
    expect(page(0)).toEqual([[], false]);
  });

  it("orders pages by time without changing the transcript or the order of ties", () => {
    const ws = workspace(1, 4, 2, 5, 4, 3, 7, 4);
    const page = ws.historyPage(4, 2);
    expect(page.messages.map((m) => m.id)).toEqual(["2", "5", "1", "4", "7"]);
    expect(page.hasMore).toBe(true);
    expect(ws.historyPage(Infinity, 2).messages.map((m) => m.id)).toEqual(["3", "6"]);
    expect(ws.getMessages().map((m) => m.timestamp)).toEqual([1, 4, 2, 5, 4, 3, 7, 4]);

    const future = Date.now() + 86_400_000;
    ws.setMessages([1, future, future, future + 1].map(message));
    ws.postSystemMessage("clock reset");
    const appended = ws.historyPage(future, 1);
    expect(appended.messages.map((m) => m.id)).toEqual([ws.messages[4].id, "1", "2"]);
    expect(appended.hasMore).toBe(true);
    ws.postSystemMessage("still behind");
    const more = ws.historyPage(future, 2);
    expect(more.messages.map((m) => m.id)).toEqual([
      ws.messages[4].id,
      ws.messages[5].id,
      "1",
      "2",
    ]);
  });

  it("invalidates the older cache if appended turns fall outside the newest page", () => {
    const future = Date.now() + 86_400_000;
    const ws = workspace(...Array.from({ length: 26 }, (_, i) => future + i));
    const cache = ws.historyPage(Infinity, 26).messages;
    ws.postSystemMessage("after clock reset");
    const page = ws.historyPage(Infinity, 25);
    expect(page.messages).toEqual(cache.slice(1));
    expect(page).toMatchObject({ hasMore: true, resetOlder: true });
    const older = ws.historyPage(page.messages[0].timestamp, 25);
    expect(older.messages.map((m) => m.content)).toEqual(["after clock reset", "", ""]);
    expect(older.hasMore).toBe(false);
  });

  it.each([{ times: [20, 1, 3, 4] }, { times: [20, 1, 3, 4, 1, 4, 3, 4, 1, 20] }])(
    "recovers every ID when paging past a rollback in $times",
    ({ times }) => {
      const ws = workspace(...times);
      const seen = new Set<string>();
      let before = Infinity;
      for (;;) {
        const { messages, hasMore } = ws.historyPage(before, 2);
        for (const m of messages) seen.add(m.id);
        if (!hasMore) break;
        expect(messages[0].timestamp).toBeLessThan(before);
        before = messages[0].timestamp;
      }
      expect(seen).toEqual(new Set(ws.messages.map((m) => m.id)));
    },
  );

  it("removes a cancelled input from an already indexed timeline", () => {
    const ws = workspace(9, 1, 2);
    const input = ws.getMessages()[1];
    input.status = "queued";
    input.queuedFor = "agent";
    expect(ws.historyPage(2, 2).messages).toContain(input);
    expect(ws.cancelQueued(input.id)).toBe(true);
    expect(ws.historyPage(2, 2).messages.map((m) => m.id)).toEqual(["2"]);
  });

  it.each([false, true])("reuses the time index across pages (rollback: %s)", (rollback) => {
    const ws = workspace(2, 1);
    ws.unloadMessages();
    let reads = 0;
    const messages = Array.from({ length: 4096 }, (_, i) => ({
      ...message(i, i),
      get timestamp() {
        reads++;
        return rollback && i === 0 ? 5000 : i;
      },
    }));
    ws.setMessages(messages);
    ws.historyPage(Infinity, 2);
    reads = 0;
    const page = ws.historyPage(1800, 3);
    expect(page.messages.map((m) => m.id)).toEqual(["1797", "1798", "1799", "1800"]);
    expect(reads).toBeLessThan(64);
  });

  it("leaves the original event body available for details after summarizing a page", () => {
    const ws = workspace(1, 2);
    const reply = ws.messages[1];
    reply.kind = "agent";
    reply.events = [{ kind: "thinking", content: "unabridged reasoning" }];
    const page = ws.historyPage(3, 2);
    expect(page.hasMore).toBe(false);
    expect(summarizeMessages(page.messages)[1]).toMatchObject({
      detail: "summary",
      events: [{ content: "" }],
    });
    expect(ws.getMessages()[1].events?.[0].content).toBe("unabridged reasoning");
  });
});
