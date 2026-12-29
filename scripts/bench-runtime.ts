import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { GitScanner } from "../service/src/repo/scanner";
import { HostRegistry } from "../service/src/session/host";
import { Workspace } from "../service/src/workspace/workspace";
import { StreamLog } from "../service/src/workspace/stream-log";

const root = fs.mkdtempSync(path.join(tmpdir(), "hienteam-bench-"));
try {
  const ws = new Workspace("bench", "bench", "bench", "local", root, new HostRegistry());
  ws.setMessages(
    Array.from({ length: 50_000 }, (_, i) => ({
      id: String(i),
      kind: "user",
      agentId: null,
      status: "done",
      content: "text",
      timestamp: Math.floor(i / 2),
    })),
  );
  const started = performance.now();
  let returned = 0;
  for (let i = 0; i < 1000; i++) returned += ws.historyPage(24000 - i * 20, 40).messages.length;
  console.log("history: 50k messages, 1k pages", { returned, ms: performance.now() - started });

  const loop = monitorEventLoopDelay({ resolution: 1 });
  const log = new StreamLog(root);
  const record = {
    timestamp: Date.now(),
    messageId: "m",
    event: { kind: "text_delta", content: "x".repeat(120) },
  };
  loop.enable();
  await delay(5);
  const start = performance.now();
  for (let n = 0; n < 5000; n++) log.append("w" + (n % 4), record);
  log.flush();
  const elapsed = performance.now() - start;
  await delay(5);
  loop.disable();
  console.log("log: 4 workspaces", {
    ...log.stats,
    ms: elapsed,
    eventsPerSecond: Math.round((log.stats.events * 1000) / elapsed),
    maxLoopMs: loop.max / 1e6,
  });

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
  git("init", "-q");
  git(
    "-c",
    "user.name=bench",
    "-c",
    "user.email=bench@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "bench",
  );
  const dirs = Array.from({ length: 8 }, (_, i) => path.join(root, `wt-${i}`));
  for (const dir of dirs) git("worktree", "add", "--detach", "-q", dir);
  const targets = Array.from({ length: 128 }, (_, index) => ({
    cwd: dirs[index % dirs.length],
    git: null,
    pr: null,
  }));
  const scanner = new GitScanner(
    () => targets,
    () => {},
    { checkPullRequests: false, intervalMs: (t) => (t.cwd === dirs[0] ? 0 : 60_000) },
  );
  await scanner.scan();
  console.log("git: 128 workspaces, cold", scanner.stats);
  await scanner.scan();
  console.log("git: one active", scanner.stats);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
