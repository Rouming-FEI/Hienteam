import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { ProjectEvent } from "../../../shared/collaboration";
import type { ProjectTeam } from "../../../shared/teams";
import type { CheckResult } from "../../../shared/review";
import { clean } from "../repo/review";
import type { Objective } from "./objectives";
import type { ReviewTarget } from "./review";
import type { BoardRegistry } from "./board-registry";
import type { Workspace } from "../workspace/workspace";
import { save } from "./activity";

type Entry = Omit<ProjectEvent, "id" | "at">;
const summary = (text: string) => clean(text).replace(/\s+/g, " ").trim().slice(0, 360);

export class Timeline {
  private versions = new Map<string, number>();
  constructor(
    private file: (pid: string) => string,
    private registry: BoardRegistry,
    private worker: (id: string) => Workspace | undefined,
  ) {}
  read(pid: string): ProjectEvent[] {
    const file = this.file(pid);
    if (!fs.existsSync(file)) return [];
    const entries = JSON.parse(fs.readFileSync(file, "utf8")) as ProjectEvent[];
    if (!Array.isArray(entries)) throw Error("项目动态读取失败。");
    return entries;
  }
  private taskFile(pid: string, id: string, tid: string) {
    return (
      this.file(pid) +
      "." +
      createHash("sha256")
        .update(id + "/" + tid)
        .digest("hex") +
      ".jsonl"
    );
  }
  history(pid: string, id: string, tid: string) {
    const file = this.taskFile(pid, id, tid);
    const older: ProjectEvent[] = fs.existsSync(file)
      ? fs
          .readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as ProjectEvent)
      : [];
    const events = this.read(pid).filter((e) => e.objectiveId === id && e.taskId === tid);
    return Array.from(new Map([...events, ...older].map((e) => [e.id, e])).values()).sort(
      (a, b) => b.id - a.id,
    );
  }
  version(pid: string) {
    if (!this.versions.has(pid)) {
      try {
        this.versions.set(pid, this.read(pid)[0]?.id ?? 0);
      } catch {
        return -1;
      }
    }
    return this.versions.get(pid) || undefined;
  }
  // A damaged history must never roll back a successful assignment or team update.
  private record(pid: string, collect: () => Entry[], publish = false) {
    try {
      const events = collect();
      if (!events.length) return;
      const entries = this.read(pid);
      let id = entries[0]?.id ?? 0;
      const at = Date.now();
      for (const e of events)
        entries.unshift({
          ...e,
          id: ++id,
          at,
          title: summary(e.title),
          detail: e.detail && summary(e.detail),
        });
      save(this.file(pid), entries.slice(0, 1200));
      this.versions.set(pid, id);
      if (publish) this.registry.publish(pid);
      for (const e of entries.slice(0, events.length).reverse()) {
        if (e.objectiveId && e.taskId)
          fs.appendFileSync(this.taskFile(pid, e.objectiveId, e.taskId), JSON.stringify(e) + "\n");
      }
    } catch {
      console.error("[timeline] Could not record project activity", pid);
    }
  }
  private task(o: Objective, tid: string) {
    const t = o.tasks.find((t) => t.id === tid);
    const w = t?.session ? this.worker(t.session) : undefined;
    return {
      title: t?.text ?? o.title,
      objectiveId: o.id,
      area: o.area,
      taskId: tid,
      sessionId: t?.session,
      agent: w?.agents.size === 1 ? w.resolveAgent()?.info.name : w?.name,
    };
  }
  private locate(pid: string, key: string) {
    const cut = key.lastIndexOf("/");
    return this.task(this.registry.objective(pid, key.slice(0, cut)), key.slice(cut + 1));
  }
  objective(
    pid: string,
    before: Objective | undefined,
    next: Objective,
    team?: ProjectTeam,
    report?: string,
  ) {
    this.record(pid, () => {
      const changes: Entry[] = [];
      for (const t of next.tasks) {
        const old = before?.tasks.find((item) => item.id === t.id);
        if (old?.state === t.state && (t.state !== "doing" || t.session === old.session)) continue;
        const phase = team?.trees?.[next.id + "/" + t.id]?.phase;
        const kind =
          t.state === "doing"
            ? old?.state === "review"
              ? "rework"
              : "started"
            : t.state === "todo" && old?.state === "doing"
              ? "suspended"
              : t.state === "review"
                ? "submitted"
                : t.state === "done" && old
                  ? phase === "pending"
                    ? "merged"
                    : "done"
                  : undefined;
        if (kind)
          changes.push({
            ...this.task(next, t.id),
            kind,
            detail: kind === "submitted" || kind === "rework" ? report : undefined,
          });
      }
      for (const d of next.decisions) {
        const old = before?.decisions.find((item) => item.id === d.id);
        if (!old || old.outcome !== d.outcome)
          changes.push({
            kind: d.outcome ? "resolved" : "decision",
            title: d.question,
            detail: d.outcome,
            objectiveId: next.id,
            area: next.area,
          });
      }
      return changes;
    });
  }
  team(pid: string, prev: ProjectTeam | undefined, next: ProjectTeam) {
    this.record(pid, () => {
      const changes: Entry[] = [];
      for (const [area, run] of Object.entries(next.runs)) {
        const old = prev?.runs[area];
        const kind = !old
          ? "planned"
          : old.state !== run.state
            ? (run.state ?? "resumed")
            : old.revision !== run.revision
              ? "revised"
              : undefined;
        if (kind)
          changes.push({
            kind,
            area,
            title: run.title || "执行计划",
            detail:
              kind === "planned" || kind === "revised"
                ? Object.keys(run.roles).length + " 项任务"
                : undefined,
          });
        for (const [id, reason] of Object.entries(run.held)) {
          if (old?.held[id] !== reason)
            changes.push({ ...this.locate(pid, id + "/t1"), kind: "held", detail: reason });
        }
      }
      for (const [id, r] of Object.entries(next.recovery ?? {})) {
        const old = prev?.recovery?.[id];
        if (old?.at === r.at && old.message === r.message) continue;
        const kind =
          r.previous && r.previous !== old?.previous
            ? "reassigned"
            : r.warnedAt && r.warnedAt !== old?.warnedAt
              ? "stalled"
              : "retry";
        changes.push({
          ...this.locate(pid, id + "/t1"),
          kind,
          detail: kind === "reassigned" && r.handoff ? r.message + " · " + r.handoff : r.message,
        });
      }
      for (const [id, a] of Object.entries(next.assistance ?? {})) {
        const old = prev?.assistance?.[id];
        if (old?.helper === a.helper && old.state === a.state) continue;
        changes.push({
          ...this.locate(pid, id + "/t1"),
          kind: "assistance",
          agent: a.role,
          detail: a.answer || a.question,
        });
      }
      for (const [key, tree] of Object.entries(next.trees ?? {}))
        if (tree.phase === "pending" && prev?.trees?.[key]?.phase !== "pending")
          changes.push({ ...this.locate(pid, key), kind: "pending" });
      for (const [key, review] of Object.entries(next.reviews ?? {})) {
        const old = prev?.reviews?.[key];
        if (review.ai && (!old?.ai || old.attempt !== review.attempt))
          changes.push({
            ...this.locate(pid, key),
            kind: "ai",
            agent: review.ai.reviewer,
            sessionId: undefined,
            detail:
              (review.ai.verdict === "pass" ? "通过" : "需要修改") + " · " + review.ai.summary,
          });
      }
      return changes;
    });
  }
  report(pid: string, w: Workspace, text: string) {
    this.record(
      pid,
      () => {
        const tasks = this.registry
          .objectivesOf(pid, w.id)
          .flatMap((o) =>
            o.tasks
              .filter((t) => t.session === w.id && t.state === "doing")
              .map((t) => this.task(o, t.id)),
          );
        return [
          {
            kind: "report",
            ...(tasks.length === 1
              ? tasks[0]
              : {
                  title: "工作进展",
                  sessionId: w.id,
                  agent: w.agents.size === 1 ? w.resolveAgent()?.info.name : w.name,
                }),
            detail: text,
          },
        ];
      },
      true,
    );
  }
  check(t: ReviewTarget, run: CheckResult) {
    const states = {
      passed: "通过",
      failed: "未通过",
      timeout: "超时",
      cancelled: "已取消",
      interrupted: "已中断",
      running: "执行中",
    };
    this.record(
      t.projectId,
      () => [
        {
          kind: "check",
          title: t.text,
          objectiveId: t.objectiveId,
          taskId: t.taskId,
          area: t.objectiveId.split("/")[0],
          detail: run.name + " · " + (run.stale ? "结果已过期" : states[run.state]),
        },
      ],
      true,
    );
  }
}
