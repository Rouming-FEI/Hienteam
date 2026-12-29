// GitScanner with git/gh stubbed: when the PR lookup (a network call) runs,
// what survives a failed lookup, and which targets are told about changes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { GitInfo, PrInfo } from "../../../shared/protocol/workspaces";

const git = vi.hoisted(() => ({
  status: new Map<string, GitInfo | null>(),
  pr: new Map<string, PrInfo | null>(),
  prCalls: [] as Array<[string, string | null]>,
  calls: [] as string[],
  statusGate: null as Promise<void> | null,
}));

vi.mock("../../src/repo/git", () => ({
  gitStatus: async (cwd: string) => {
    git.calls.push(cwd);
    if (git.statusGate) await git.statusGate;
    return git.status.get(cwd) ?? null;
  },
  getPrInfo: (cwd: string, branch: string | null) => {
    git.prCalls.push([cwd, branch]);
    return Promise.resolve(git.pr.get(`${cwd}@${branch}`) ?? null);
  },
}));

import { GitScanner, type GitTarget } from "../../src/repo/scanner";

const info = (branch: string, dirty = 0): GitInfo => ({ branch, dirty, ahead: 0, behind: 0 });
const pr = (n: number): PrInfo => ({
  number: n,
  url: `u${n}`,
  title: `t${n}`,
  state: "open",
  draft: false,
  checks: null,
});

interface T extends GitTarget {
  id: string;
}
const target = (id: string, cwd: string): T => ({ id, cwd, git: null, pr: null });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
  git.status.clear();
  git.pr.clear();
  git.prCalls.length = 0;
  git.calls.length = 0;
  git.statusGate = null;
});
afterEach(() => vi.useRealTimers());

describe("GitScanner", () => {
  it("bounds simultaneous probes and scans a shared root at its highest priority", async () => {
    const folders = Array.from({ length: 10 }, (_, i) => target(String(i), `/r${i}`));
    const s = new GitScanner(() => [...folders, target("selected", "/r9")], vi.fn(), {
      intervalMs: (t) => (t.id === "selected" ? 0 : 60_000),
    });
    const scan = s.scan();
    expect(git.calls).toHaveLength(4);
    expect(git.calls[0]).toBe("/r9");
    await s.scan();
    await scan;
    expect(git.calls).toHaveLength(10);
    expect(s.stats.skipped).toBe(1);
    git.calls.length = 0;
    await s.scan();
    expect(git.calls).toEqual(["/r9"]);
    s.requestPrRefresh("/r4");
    await s.scan();
    expect(git.calls.slice(1)).toEqual(["/r4", "/r9"]);
    vi.advanceTimersByTime(60_000);
    await s.scan();
    expect(git.calls).toHaveLength(13);
  });

  it("keeps manual refreshes requested in flight and does not publish to a moved target", async () => {
    const a = target("a", "/a");
    const b = target("b", "/b");
    git.status.set("/a", info("old"));
    const scanner = new GitScanner(() => [a, b], vi.fn(), { intervalMs: () => 60_000 });
    const scan = scanner.scan();
    scanner.requestPrRefresh("/b");
    a.cwd = "/moved";
    await scan;
    expect(a.git).toBeNull();
    await scanner.scan();
    expect(git.calls.filter((cwd) => cwd === "/b")).toHaveLength(2);
  });

  it("refreshes local changes without querying a PR in offline mode", async () => {
    const t = target("a", "/r");
    const scanner = new GitScanner(() => [t], vi.fn(), { checkPullRequests: false });
    git.status.set(t.cwd, info("feat"));
    await scanner.scan();
    scanner.requestPrRefresh(t.cwd);
    vi.advanceTimersByTime(61_000);
    git.status.set(t.cwd, info("next", 2));
    await scanner.scan();
    expect(t.git).toEqual(info("next", 2));
    expect(git.prCalls).toEqual([]);
  });

  it("looks a PR up once a minute, again on request or branch change", async () => {
    const t = target("a", "/r");
    const changed: string[] = [];
    const s = new GitScanner(
      () => [t],
      (x) => changed.push(x.id),
    );
    git.status.set("/r", info("feat"));
    git.pr.set("/r@feat", pr(1));

    await s.scan();
    expect(git.prCalls).toEqual([["/r", "feat"]]);
    expect(t.pr).toMatchObject({ url: "u1" });
    expect(changed).toEqual(["a"]);

    await s.scan();
    expect(git.prCalls).toHaveLength(1);
    expect(changed).toEqual(["a"]);

    // A turn ended: refresh on the next scan instead of waiting a minute.
    s.requestPrRefresh("/r");
    await s.scan();
    expect(git.prCalls).toHaveLength(2);

    vi.setSystemTime(1_000_000 + 60_000);
    await s.scan();
    expect(git.prCalls).toHaveLength(3);

    git.status.set("/r", info("other"));
    await s.scan();
    expect(git.prCalls.at(-1)).toEqual(["/r", "other"]);
    expect(t.pr).toBeNull();
    expect(t.git).toMatchObject({ branch: "other" });
    expect(changed).toEqual(["a", "a"]);
  });

  it("publishes a retargeted PR even when only its base changes", async () => {
    const t = target("a", "/r");
    const bases: (string | null | undefined)[] = [];
    const s = new GitScanner(
      () => [t],
      (x) => bases.push(x.pr?.base),
    );
    git.status.set("/r", info("feat"));
    git.pr.set("/r@feat", { ...pr(1), base: "main" });
    await s.scan();
    git.pr.set("/r@feat", { ...pr(1), base: "release" });
    s.requestPrRefresh(t.cwd);
    await s.scan();
    expect(bases).toEqual(["main", "release"]);
  });

  it("keeps the last PR through a failed lookup on the same branch", async () => {
    const t = target("a", "/r");
    const s = new GitScanner(
      () => [t],
      () => {},
    );
    git.status.set("/r", info("feat"));
    git.pr.set("/r@feat", pr(1));
    await s.scan();
    const first = t.pr;

    git.pr.delete("/r@feat");
    s.requestPrRefresh("/r");
    await s.scan();
    expect(t.pr).toBe(first);
  });

  it("scans a shared folder once, seeds new targets from the cache and forgets gone folders", async () => {
    const a = target("a", "/r");
    const b = target("b", "/r");
    let live: T[] = [a, b];
    const changed: string[] = [];
    const s = new GitScanner(
      () => live,
      (x) => changed.push(x.id),
    );
    git.status.set("/r", info("feat", 1));
    git.pr.set("/r@feat", pr(1));
    await s.scan();
    expect(git.prCalls).toHaveLength(1);
    expect(changed).toEqual(["a", "b"]);
    expect(a.git).toBe(b.git);
    expect(s.cached("/r")).toMatchObject({ git: { dirty: 1 }, pr: { url: "u1" } });

    // Same status, new object from git: targets keep the identical object.
    git.status.set("/r", info("feat", 1));
    await s.scan();
    expect(changed).toEqual(["a", "b"]);

    live = [];
    await s.scan();
    expect(s.cached("/r")).toBeUndefined();
  });

  it("skips a tick while the previous pass is still running", async () => {
    const t = target("a", "/r");
    const s = new GitScanner(
      () => [t],
      () => {},
    );
    git.status.set("/r", info("feat"));
    let open!: () => void;
    git.statusGate = new Promise<void>((r) => (open = r));
    const first = s.scan();
    await s.scan();
    open();
    await first;
    expect(git.prCalls).toHaveLength(1);
  });
});
