import type { SaveFailure } from "../../../shared/health";
import type { Workspace } from "../workspace/workspace";
import { saveIndex, saveWorkspace } from "../workspace/state";

const RETRY_MS = 5000;

export class WorkspacePersistence {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly failures = new Map<string, SaveFailure>();
  private lastSuccess: number | null = null;

  constructor(
    private readonly baseDir: string,
    private readonly workspaces: ReadonlyMap<string, Workspace>,
    private readonly historyChanged: () => void,
    private readonly notify: () => void,
  ) {}

  status() {
    return {
      lastSuccess: this.lastSuccess,
      pending: this.timers.size,
      failures: [...this.failures.values()],
    };
  }

  exportPending() {
    return [...this.failures.keys()].map((id) => {
      const ws = this.workspaces.get(id)!;
      return {
        id,
        name: ws.name,
        archivedAt: ws.archivedAt,
        agents: [...ws.agents.values()].map(({ info: { id, name, model } }) => ({
          id,
          name,
          model,
        })),
        messages: ws.messagesLoaded
          ? ws.messages.map(({ id, kind, agentId, status, content, timestamp, images }) => ({
              id,
              kind,
              agentId,
              status,
              content,
              timestamp,
              images,
            }))
          : undefined,
      };
    });
  }

  schedule(id: string): void {
    if (!this.timers.has(id)) this.defer(id, 500, false);
  }

  private defer(id: string, delay: number, all: boolean): void {
    this.timers.set(
      id,
      setTimeout(() => {
        const error = this.attempt(id, all);
        if (error && this.failures.get(id)?.attempts === 1)
          console.error(`[state] ${id}: retrying save`, error);
      }, delay),
    );
  }

  forget(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (this.failures.delete(id)) this.notify();
  }

  // Synchronous callers (in particular archive) must not discard state on failure.
  flush(id: string, all = false): void {
    const error = this.attempt(id, all);
    if (error) throw error;
  }

  saveArchives(live: readonly Workspace[], archivedAt: number): void {
    for (const [i, ws] of live.entries()) {
      ws.archivedAt = archivedAt;
      const error = this.attempt(ws.id, true);
      if (!error) continue;
      // The failed write already has a retry. Roll back earlier writes through
      // the same scheduler so a second disk error stays visible and retryable.
      ws.archivedAt = null;
      for (let j = 0; j < i; j++) {
        const saved = live[j];
        saved.archivedAt = null;
        this.attempt(saved.id, false);
      }
      throw error;
    }
  }

  private attempt(id: string, all: boolean): Error | undefined {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const ws = this.workspaces.get(id);
    if (!ws) return;
    const changed = ws.takeChanged();
    const previous = this.failures.get(id);
    try {
      if (
        saveWorkspace(this.baseDir, ws.getState(), all || previous ? "all" : changed) ||
        previous
      ) {
        this.historyChanged();
      }
    } catch (cause) {
      ws.touch(changed);
      const now = Date.now();
      this.failures.set(id, {
        workspaceId: id,
        since: previous?.since ?? now,
        attempts: (previous?.attempts ?? 0) + 1,
        retryAt: now + RETRY_MS,
      });
      this.defer(id, RETRY_MS, true);
      if (!previous) this.notify();
      return cause instanceof Error ? cause : new Error(String(cause));
    }
    this.lastSuccess = Date.now();
    if (this.failures.delete(id)) this.notify();
    return;
  }

  saveIndex(): void {
    saveIndex(this.baseDir, [...this.workspaces.keys()]);
  }

  flushAll(closing: boolean): boolean {
    for (const ws of this.workspaces.values()) {
      if (!ws.messagesLoaded && !this.timers.has(ws.id)) continue;
      const error = this.attempt(ws.id, true);
      if (error) console.error(`[state] ${ws.id}: not saved`, error);
    }
    if (closing) {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
    }
    this.saveIndex();
    return !this.failures.size;
  }
}
