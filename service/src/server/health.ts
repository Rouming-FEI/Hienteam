import * as fs from "node:fs/promises";
import * as path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { RuntimeHealth } from "../../../shared/health";
import type { AppConfig } from "../config/config";
import { backendForModel, type Backend } from "../config/presets";
import type { Workspace } from "../workspace/workspace";
import { historyFile, historyIndexFile } from "../workspace/state";

async function size(file: string): Promise<number> {
  try {
    const info = await fs.lstat(file);
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) return 0;
    let bytes = 0;
    for await (const entry of await fs.opendir(file)) {
      bytes += await size(path.join(file, entry.name));
    }
    return bytes;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
}

export function cursorConfigured(configured?: string, environment?: string) {
  return !!(configured || environment);
}

export class RuntimeMonitor {
  config: RuntimeHealth["config"] = "loaded";
  private readonly loop = monitorEventLoopDelay({ resolution: 10 });
  private readonly outcomes: Partial<
    Record<Backend, { lastErrorAt?: number; lastSuccessAt?: number }>
  > = {};
  private storage: RuntimeHealth["storage"] = null;
  private measureAfter = 0;

  constructor(private readonly baseDir: string) {
    this.loop.enable();
  }

  close(): void {
    this.loop.disable();
  }

  record(model: string, failed: boolean) {
    const backend = backendForModel(model);
    const result = (this.outcomes[backend] ??= {});
    result[failed ? "lastErrorAt" : "lastSuccessAt"] = Date.now();
  }

  private async sampleStorage() {
    const history = historyFile(this.baseDir);
    const index = historyIndexFile(this.baseDir);
    try {
      const [db, wal, idx, idxWal, uploads, logs] = await Promise.all([
        size(history),
        size(`${history}-wal`),
        size(index),
        size(`${index}-wal`),
        size(path.join(this.baseDir, "uploads")),
        size(path.join(this.baseDir, ".agent-team", "logs")),
      ]);
      this.storage = { history: db + wal, index: idx + idxWal, uploads, logs };
    } catch {
      this.storage = null;
    } finally {
      this.measureAfter = Date.now() + 60_000;
    }
  }

  snapshot(config: AppConfig, workspaces: Iterable<Workspace>, starts: number, demo = false) {
    if (Date.now() >= this.measureAfter) {
      this.measureAfter = Infinity;
      void this.sampleStorage();
    }
    const agents = { running: 0, waiting: 0, limited: 0, starts, retries: 0 };
    for (const ws of workspaces) {
      if (ws.isArchived) continue;
      for (const a of ws.agents.values()) {
        if (a.session.isRunning) agents.running++;
        else if ((a.runState ?? a.session.runState) === "waiting") agents.waiting++;
        if (a.retryPending) {
          agents.retries++;
          if (a.pausedUntil && a.pausedUntil > Date.now()) agents.limited++;
        }
      }
    }
    const backends: RuntimeHealth["backends"] = (["claude", "codex", "agy", "cursor"] as const).map(
      (name) => ({
        name,
        access: demo
          ? "demo"
          : config.projects.disabled_backends?.includes(name)
            ? "disabled"
            : name === "cursor"
              ? cursorConfigured(config.cursor?.api_key, process.env.CURSOR_API_KEY)
                ? "configured"
                : "missing"
              : name === "claude" &&
                  (Object.keys(config.accounts).length || Object.keys(config.providers).length)
                ? "configured"
                : "local",
        ...this.outcomes[name],
      }),
    );
    const loopP99Ms = Math.round(this.loop.percentile(99) / 1e6);
    this.loop.reset();
    return {
      uptimeSeconds: Math.floor(process.uptime()),
      node: process.version,
      config: this.config,
      storage: this.storage,
      agents,
      backends,
      loopP99Ms,
    };
  }
}
