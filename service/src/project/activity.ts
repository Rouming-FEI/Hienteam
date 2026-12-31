import type { Timeline } from "./timeline";
import type { DeliveryPreview } from "../../../shared/review";
import { currentRevision } from "../repo/task-trees";
import type { ProjectStore } from "./store";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AcceptedChange, ProjectMetrics, TaskMetric } from "../../../shared/collaboration";
import type { Objective } from "./objectives";
import type { ProjectSessions } from "./project-sessions";
import type { TeamStore } from "./teams";
import type { snapshot } from "../repo/review";
import { cycleMetrics } from "./budget-cycle";
import type { Measurement } from "./budget-usage";

type Tree = Awaited<ReturnType<typeof snapshot>>;
type Entry = TaskMetric & {
  createdAt?: number;
  unstarted?: boolean;
  baseline?: { cwd: string; head: string };
  runningSince?: number;
  at?: number;
  revision?: string;
  preview?: string;
  summary?: string;
  change?: Pick<AcceptedChange, "head" | "branch" | "dirty">;
};
export type Receipt = AcceptedChange & { tree: Tree; target?: string };
type Ledger = Record<string, Entry>;

export function save(file: string, value: unknown) {
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function closeInterval(entry: Entry, now: number) {
  if (entry.runningSince === undefined) return;
  const durationMs = Math.max(0, now - entry.runningSince);
  delete entry.runningSince;
  if (entry.durationMs === null) return;
  const { sessionId, agent, model } = entry;
  entry.durationMs += durationMs;
  const parts = (entry.contributions ??= []);
  const part = parts.find((p) => p.sessionId === sessionId && p.model === model);
  if (part) part.durationMs += durationMs;
  else parts.push({ sessionId, agent, model, durationMs });
}

export class Activity {
  constructor(
    private base: string,
    private sessions: ProjectSessions,
    private teams: TeamStore,
    private projects: ProjectStore,
    readonly timeline: Timeline,
  ) {}
  file(pid: string, name: string) {
    return path.join(this.base, ".agent-team", "projects", pid, name + ".json");
  }
  private ledger(pid: string): Ledger {
    const file = this.file(pid, "activity");
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Ledger) : {};
  }
  baseline(pid: string, key: string, cwd?: string) {
    const saved = this.ledger(pid)[key]?.baseline;
    return saved && cwd && path.relative(cwd, saved.cwd) === "" ? saved.head : undefined;
  }
  // Record the checkout before the Worker receives the task. Existing linked
  // worktrees keep their merge-base comparison unless provisioned by a plan.
  private pin(pid: string, entry: Entry) {
    const cwd = this.sessions.workers(pid).find((w) => w.id === entry.sessionId)?.cwd;
    if (!cwd || entry.baseline?.cwd === cwd) return;
    delete entry.baseline;
    const tree = this.teams.get(pid)?.trees?.[entry.key];
    if (tree) {
      entry.baseline = { cwd, head: tree.base };
      return;
    }
    const root = this.projects.get(pid)?.root;
    if (!root || path.relative(root, cwd) || !fs.existsSync(path.join(cwd, ".git"))) return;
    const head = currentRevision(cwd)?.head;
    if (head) entry.baseline = { cwd, head };
  }
  private owner(pid: string, id: string | undefined, o: Objective, tid: string) {
    const w = id && this.sessions.workers(pid).find((w) => w.id === id);
    const a = w && w.agents.size === 1 ? w.resolveAgent() : undefined;
    const team = this.teams.get(pid);
    const role =
      (tid === "t1" && team?.runs[o.area]?.roles[o.id]) ||
      (id && team?.workers[id]?.name) ||
      "其他";
    return {
      sessionId: id,
      agent: a?.info.name ?? (w ? w.name : "未分配"),
      model: a?.info.model ?? "未知",
      role,
    };
  }
  track(pid: string, before: Objective | undefined, next: Objective, report?: string) {
    this.timeline.objective(pid, before, next, this.teams.get(pid), report);
    try {
      this.record(pid, before, next);
    } catch {
      console.error("[activity] Could not record task transition", next.id);
    }
  }
  private record(pid: string, before: Objective | undefined, next: Objective) {
    const now = Date.now();
    let records: Ledger | undefined;
    for (const t of next.tasks) {
      const prev = before?.tasks.find((task) => task.id === t.id);
      if (prev?.state === t.state && prev.session === t.session && prev.text === t.text) continue;
      const key = next.id + "/" + t.id;
      records ??= this.ledger(pid);
      if (!prev) delete records[key];
      const existing = records[key];
      if (!existing && t.state === "todo" && prev?.state === "todo") continue;
      if (!prev && t.state !== "doing" && t.state !== "todo") continue;
      const entry: Entry = existing ?? {
        key,
        createdAt: !prev
          ? now
          : t.id === "t1"
            ? this.teams.get(pid)?.runs[next.area]?.introduced?.[next.id]
            : undefined,
        unstarted: !prev && t.state === "todo",
        title: t.text,
        ...this.owner(pid, t.session, next, t.id),
        durationMs: t.state === "doing" ? 0 : null,
        submissions: 0,
        reworks: 0,
        accepted: false,
        state: t.state,
      };
      // Unlinking a former Worker does not undo an accepted handoff.
      if (entry.accepted && entry.state === t.state && t.text === entry.title && !t.session)
        continue;
      closeInterval(entry, now);
      if (t.state === "doing") {
        if (entry.unstarted) {
          delete entry.unstarted;
          entry.durationMs = 0;
        }
        entry.runningSince = now;
        if (prev?.state === "review") entry.reworks++;
        Object.assign(entry, this.owner(pid, t.session, next, t.id));
        this.pin(pid, entry);
      }
      if (t.state === "review" && prev?.state !== "review") entry.submissions++;
      if (
        t.state !== "done" ||
        prev?.text !== t.text ||
        (prev?.session !== t.session && !!t.session)
      ) {
        entry.accepted = false;
        delete entry.revision;
        delete entry.preview;
        delete entry.summary;
        delete entry.change;
        delete entry.at;
      }
      entry.title = t.text;
      entry.state = t.state;
      records[key] = entry;
    }
    for (const t of before?.tasks ?? [])
      if (!next.tasks.some((x) => x.id === t.id)) {
        records ??= this.ledger(pid);
        delete records[next.id + "/" + t.id];
      }
    if (records) save(this.file(pid, "activity"), records);
  }
  accept(pid: string, key: string, tree: Tree | null, pending = false, preview?: DeliveryPreview) {
    const records = this.ledger(pid);
    const entry = records[key];
    if (!entry || entry.state !== (pending ? "review" : "done"))
      throw Error("任务执行记录缺失，无法保存验收版本。");
    entry.accepted = true;
    entry.at = Date.now();
    if (preview) {
      const file = "delivery-" + randomUUID();
      save(this.file(pid, file), preview);
      entry.preview = file;
      entry.summary = preview.report;
    }
    if (tree) {
      const revision = "accepted-" + randomUUID();
      save(this.file(pid, revision), tree);
      entry.revision = revision;
      entry.change = { head: tree.head, branch: tree.branch, dirty: tree.dirty };
    }
    save(this.file(pid, "activity"), records);
  }
  private current(pid: string, objectives: Objective[]) {
    const all = this.ledger(pid);
    return objectives.flatMap((o) =>
      o.tasks.flatMap((t) => {
        const entry = all[o.id + "/" + t.id];
        return entry &&
          !entry.unstarted &&
          t.state === entry.state &&
          t.text === entry.title &&
          (t.session === entry.sessionId || (entry.accepted && !t.session))
          ? [entry]
          : [];
      }),
    );
  }
  summaries(pid: string, objectives: Objective[]) {
    return new Map(
      this.current(pid, objectives)
        .filter((e) => e.accepted)
        .map((e) => [
          e.key,
          { report: e.summary, receipt: e.preview ?? e.revision, head: e.change?.head },
        ]),
    );
  }
  preview(pid: string, objectives: Objective[], key: string): DeliveryPreview {
    const entry = this.current(pid, objectives).find((e) => e.accepted && e.key === key);
    if (!entry?.preview) throw Error("此任务没有保存的交付预览。");
    return JSON.parse(fs.readFileSync(this.file(pid, entry.preview), "utf8")) as DeliveryPreview;
  }
  accepted(pid: string, objectives: Objective[]): AcceptedChange[] {
    return this.current(pid, objectives)
      .flatMap((entry) => {
        if (!entry.accepted || !entry.change) return [];
        return [
          {
            key: entry.key,
            title: entry.title,
            ...entry.change,
            at: entry.at!,
            phase: this.teams.get(pid)?.trees?.[entry.key]?.phase,
          },
        ];
      })
      .sort((a, b) => b.at - a.at);
  }
  private readTree(pid: string, id: string) {
    const file = this.file(pid, id);
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Tree) : undefined;
  }
  receipt(pid: string, objectives: Objective[], key: string): Receipt {
    const entry = this.current(pid, objectives).find((e) => e.key === key && e.accepted);
    const tree = entry?.revision && this.readTree(pid, entry.revision);
    if (!tree || !entry) throw Error("未找到当前任务的验收版本。");
    const managed = this.teams.get(pid)?.trees?.[key];
    if (managed && (managed.head !== tree.head || managed.phase === "active"))
      throw Error("验收版本已变化。");
    return {
      key,
      phase: managed?.phase,
      target: managed?.target,
      title: entry.title,
      head: tree.head,
      branch: tree.branch,
      dirty: tree.dirty,
      at: entry.at!,
      tree,
    };
  }
  private resources(pid: string): Measurement[] {
    const file = this.file(pid, "resources");
    if (!fs.existsSync(file)) return [];
    const rows = JSON.parse(fs.readFileSync(file, "utf8")) as Measurement[];
    if (!Array.isArray(rows)) throw Error("资源用量读取失败。");
    return rows;
  }

  recordUsage(pid: string, row: Measurement) {
    const project = this.projects.get(pid);
    if (!project || project.archivedAt != null) return;
    const rows = this.resources(pid);
    if (row.key && this.ledger(pid)[row.key]?.reworks > 0) row.rework = true;
    const previous = rows.find(
      (r) =>
        r.key === row.key &&
        r.shared === row.shared &&
        r.plan === row.plan &&
        r.sessionId === row.sessionId &&
        r.role === row.role &&
        r.model === row.model &&
        r.recovery === row.recovery &&
        r.retries > 0 === row.retries > 0 &&
        r.rework === row.rework,
    );
    if (previous) {
      previous.input += row.input;
      previous.output += row.output;
      previous.cacheRead += row.cacheRead;
      previous.cacheWrite += row.cacheWrite;
      previous.durationMs += row.durationMs;
      previous.tools += row.tools;
      previous.retries += row.retries;
      if (row.failures !== undefined) previous.failures = (previous.failures ?? 0) + row.failures;
    } else rows.push(row);
    save(this.file(pid, "resources"), rows);
  }

  budget(pid: string, objectives: Objective[]) {
    const now = Date.now();
    const tasks = this.current(pid, objectives);
    for (const entry of tasks) {
      if (entry.runningSince !== undefined && entry.durationMs !== null)
        entry.durationMs += Math.max(0, now - entry.runningSince);
    }
    return { tasks, rows: this.resources(pid) };
  }

  metrics(pid: string, objectives: Objective[]): ProjectMetrics {
    const now = Date.now();
    const entries = this.current(pid, objectives);
    const tasks = entries
      .filter((e) => e.state !== "dropped")
      .map((e) => {
        // Read the active interval from this in-memory copy only.
        closeInterval(e, now);
        return {
          key: e.key,
          title: e.title,
          sessionId: e.sessionId,
          agent: e.agent,
          model: e.model,
          role: e.role,
          durationMs: e.durationMs,
          contributions: e.contributions,
          submissions: e.submissions,
          reworks: e.reworks,
          accepted: e.accepted && e.state === "done",
          state: e.state,
        };
      });
    const usage = this.sessions.members(pid).map((w) => {
      const u = {
        id: w.id,
        name: w.name,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        turns: 0,
      };
      for (const a of w.agents.values()) {
        const n = a.session.usage;
        u.input += n.input_tokens;
        u.output += n.output_tokens;
        u.cacheRead += n.cache_read_tokens;
        u.cacheWrite += n.cache_creation_tokens;
        u.turns += n.turns;
      }
      return u;
    });
    const historical =
      objectives.flatMap((o) => o.tasks).filter((t) => t.state === "done").length -
      tasks.filter((t) => t.accepted).length;
    const resources = this.resources(pid);
    const accepted = entries.filter((e) => e.accepted && e.state === "done");
    const byId = new Map(objectives.map((o) => [o.id, o]));
    let cycles: ProjectMetrics["cycles"];
    if (accepted.length) {
      try {
        cycles = cycleMetrics(
          accepted.map((e) => ({
            ...e,
            dependsOn: byId.get(e.key.slice(0, e.key.lastIndexOf("/")))!.dependsOn,
          })),
          this.timeline.read(pid),
          resources,
        );
      } catch {
        console.error("[activity] Cannot read cycle history", pid);
      }
    }
    return { tasks, usage, historical, resources, cycles };
  }
}
