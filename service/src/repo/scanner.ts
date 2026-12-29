import type { GitInfo, PrInfo } from "../../../shared/protocol/workspaces";
import { gitStatus, getPrInfo } from "./git";

// What the scanner keeps up to date: anything that works in a folder.
export interface GitTarget {
  cwd: string;
  git: GitInfo | null;
  pr: PrInfo | null;
}

interface FolderState {
  git: GitInfo | null;
  pr: PrInfo | null;
  prBranch: string | null;
  prFetchedAt: number;
  checkedAt: number;
}

const CONCURRENCY = 4;

interface Folder<T> {
  cwd: string;
  targets: T[];
  interval: number;
}

export class GitScanner<T extends GitTarget> {
  private scanning = false;
  private cache = new Map<string, FolderState>();
  private readonly requested = new Set<string>();
  readonly stats = { durationMs: 0, skipped: 0, scanned: 0, deferred: 0 };

  constructor(
    private targets: () => T[],
    private onChange: (target: T) => void,
    private readonly options: {
      checkPullRequests?: boolean;
      intervalMs?: (target: T) => number;
    } = {},
  ) {}

  // The folder's last known state, to seed a new target from the first frame.
  cached(cwd: string): { git: GitInfo | null; pr: PrInfo | null } | undefined {
    return this.cache.get(cwd);
  }

  requestPrRefresh(cwd: string): void {
    this.requested.add(cwd);
  }

  async scan(): Promise<void> {
    if (this.scanning) {
      this.stats.skipped++;
      return;
    }
    const start = performance.now();
    this.scanning = true;
    try {
      const folders = new Map<string, Folder<T>>();
      for (const t of this.targets()) {
        const interval = this.options.intervalMs?.(t) ?? 0;
        const folder = folders.get(t.cwd);
        if (folder) {
          folder.targets.push(t);
          folder.interval = Math.min(folder.interval, interval);
        } else {
          folders.set(t.cwd, { cwd: t.cwd, targets: [t], interval });
        }
      }
      for (const cwd of this.cache.keys()) if (!folders.has(cwd)) this.cache.delete(cwd);
      for (const cwd of this.requested) if (!folders.has(cwd)) this.requested.delete(cwd);
      const now = Date.now();
      const jobs: Folder<T>[] = [];
      for (const folder of folders.values()) {
        const entry = this.cache.get(folder.cwd);
        if (this.requested.has(folder.cwd)) folder.interval = -1;
        if (!entry || now - entry.checkedAt >= folder.interval) jobs.push(folder);
        else this.publish(folder, entry);
      }
      jobs.sort((a, b) => a.interval - b.interval);
      this.stats.scanned = jobs.length;
      this.stats.deferred = folders.size - jobs.length;
      let next = 0;
      const run = async () => {
        while (next < jobs.length) await this.scanFolder(jobs[next++]);
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, run));
    } finally {
      this.stats.durationMs = Math.round(performance.now() - start);
      this.scanning = false;
    }
  }

  private async scanFolder(folder: Folder<T>): Promise<void> {
    const { cwd } = folder;
    const force = this.requested.delete(cwd);
    const first = !this.cache.has(cwd);
    const entry = this.cache.get(cwd) ?? {
      git: null,
      pr: null,
      prBranch: null,
      prFetchedAt: 0,
      checkedAt: 0,
    };
    this.cache.set(cwd, entry);

    // Keep the cached objects when nothing changed so targets can be
    // compared by identity below.
    const git = await gitStatus(cwd);
    entry.checkedAt = Date.now();
    if (first || !sameGit(entry.git, git)) entry.git = git;
    const branch = entry.git?.branch ?? null;

    const branchChanged = branch !== entry.prBranch;
    if (
      this.options.checkPullRequests !== false &&
      (force || branchChanged || Date.now() - entry.prFetchedAt >= 60_000)
    ) {
      entry.prFetchedAt = Date.now();
      entry.prBranch = branch;
      const pr = await getPrInfo(cwd, branch);
      // A failed lookup keeps the previous PR unless the branch moved, so a
      // flaky gh call does not make the link flicker.
      const next = pr ?? (branchChanged ? null : entry.pr);
      if (!samePr(entry.pr, next)) entry.pr = next;
    }

    this.publish(folder, entry);
  }

  private publish({ cwd, targets }: Folder<T>, entry: FolderState): void {
    for (const t of targets) {
      if (t.cwd !== cwd) continue;
      if (t.git === entry.git && t.pr === entry.pr) continue;
      t.git = entry.git;
      t.pr = entry.pr;
      this.onChange(t);
    }
  }
}

function sameGit(a: GitInfo | null, b: GitInfo | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.branch === b.branch && a.dirty === b.dirty && a.ahead === b.ahead && a.behind === b.behind
  );
}

function samePr(a: PrInfo | null, b: PrInfo | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.url === b.url &&
    a.base === b.base &&
    a.title === b.title &&
    a.state === b.state &&
    a.draft === b.draft &&
    a.checks === b.checks
  );
}
