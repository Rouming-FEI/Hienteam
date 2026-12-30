import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { captureDelivery, type ProjectQuality } from "./quality";
import type { DeliveryInfo, DeliveryPreview } from "../../../shared/review";
import { decisionRequests, type DecisionService } from "./decisions";
import type { Objective, Task } from "./objectives";
import type { ReviewCheck } from "../config/config";
import {
  isReviewRunning,
  type ReviewProgress,
  type ReviewEvidence,
  type CheckResult as Run,
} from "../../../shared/review";
import { clean, executeCheck, snapshot, whitespaceCheck } from "../repo/review";

const locator = z.object({
  projectId: z.string().min(1),
  objectiveId: z.string().min(1),
  taskId: z.string().min(1),
  updatedAt: z.number(),
});
const revision = locator.extend({ version: z.string().min(1) });
export const requestSchema = z.discriminatedUnion("action", [
  ...decisionRequests,
  locator.extend({ action: z.literal("inspect") }).strict(),
  revision.extend({ action: z.literal("automate") }).strict(),
  revision.extend({ action: z.literal("takeover") }).strict(),
  revision.extend({ action: z.literal("run"), checkId: z.string().min(1) }).strict(),
  locator.extend({ action: z.literal("cancel"), runId: z.string().uuid() }).strict(),
  revision.extend({ action: z.literal("accept"), manual: z.boolean().optional() }).strict(),
  revision
    .extend({ action: z.literal("return"), feedback: z.string().trim().min(1).max(2000) })
    .strict(),
]);

export type Locator = z.infer<typeof locator>;
export type ReviewTarget = Locator & {
  root: string;
  base?: string;
  managed?: boolean;
  pendingMerge?: boolean;
  cwd?: string;
  session?: string;
  identity: string;
  attempt?: string;
  text: string;
};
type Request = z.infer<typeof requestSchema>;
type Decision = Extract<Request, { action: "accept" | "return" }>;
type RecordData = {
  report?: string;
  delivery?: DeliveryInfo;
  check?: Run;
  results?: Run[];
  decision?: { action: string; at: number; feedback?: string; manual?: boolean };
};
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const conflict = () => new Error("任务、代码或检查结果已更新，请刷新后重试。");

export class ReviewService {
  automation?: {
    progress: (target: ReviewTarget) => ReviewProgress | undefined;
    enabled: (pid: string) => boolean;
    begin: (target: ReviewTarget) => void;
    stop: (target: ReviewTarget) => void;
  };
  private jobs = new Map<string, { id: string; cwd: string; cancel: () => void }>();
  private closed = false;
  private readonly dir: string;
  constructor(
    base: string,
    private readonly checks: ReviewCheck[],
    private readonly resolve: (request: Locator, continuing?: boolean) => ReviewTarget,
    private readonly decide: (
      target: ReviewTarget,
      request: Decision,
      tree: Awaited<ReturnType<typeof snapshot>> | null,
      preview?: DeliveryPreview,
    ) => void,
    private readonly decisions?: DecisionService,
    private readonly onCheck?: (target: ReviewTarget, run: Run) => void,
    private quality?: ProjectQuality,
  ) {
    this.dir = path.join(base, ".agent-team", "reviews");
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.cancel();
  }
  private key(target: ReviewTarget) {
    const { projectId, objectiveId, taskId, updatedAt, identity, root, cwd, text, session } =
      target;
    return hash([
      projectId,
      objectiveId,
      taskId,
      target.attempt ?? String(updatedAt),
      identity,
      root,
      cwd,
      text,
      session,
    ]);
  }
  private attemptFile(pid: string, oid: string) {
    return path.join(this.dir, "active-" + hash([pid, oid]) + ".json");
  }
  private taskKey(task: Task) {
    return hash([task.id, task.session, task.text]);
  }

  // A sibling edit advances the objective's timestamp, but does not start
  // a new review. Older board readers reject extra fields in the TOML.
  private attempts(pid: string, objective: Objective) {
    const file = this.attemptFile(pid, objective.id);
    if (fs.existsSync(file)) {
      const map = JSON.parse(fs.readFileSync(file, "utf8")) as {
        updatedAt: number;
        ids: Record<string, string>;
      };
      if (map.updatedAt === objective.updatedAt) return map.ids;
    }
    return undefined;
  }

  attempt(pid: string, objective: Objective, task: Task) {
    return this.attempts(pid, objective)?.[this.taskKey(task)];
  }

  track(pid: string, before: Objective | undefined, next: Objective) {
    this.decisions?.track(pid, before, next);
    const pending = next.tasks.filter((t) => t.state === "review");
    if (!pending.length) return;
    const previous = before && this.attempts(pid, before);
    const continuing = new Set(
      before?.tasks.filter((t) => t.state === "review").map((t) => this.taskKey(t)),
    );
    const ids: Record<string, string> = {};
    for (const task of pending) {
      const key = this.taskKey(task);
      ids[key] =
        before && continuing.has(key)
          ? (previous?.[key] ?? String(before.updatedAt))
          : randomUUID();
    }
    this.write(this.attemptFile(pid, next.id), { updatedAt: next.updatedAt, ids });
  }
  private read(key: string): RecordData {
    const file = path.join(this.dir, key + ".json");
    if (!fs.existsSync(file)) return {};
    const info = JSON.parse(fs.readFileSync(file, "utf8")) as RecordData;
    // Older records have only the latest check. Keep the most recent run
    // of each preset, in execution order, across reloads.
    if (!info.results && info.check) info.results = [info.check];
    delete info.check;
    for (const run of info.results ?? []) {
      if (run.state === "running" && this.jobs.get(key)?.id !== run.id) run.state = "interrupted";
    }
    return info;
  }
  private store(target: ReviewTarget, data: RecordData) {
    const file = path.join(this.dir, this.key(target) + ".json");
    const { projectId, objectiveId, taskId, updatedAt, session, text } = target;
    this.write(file, { ...data, projectId, objectiveId, taskId, updatedAt, session, text });
  }
  private write(file: string, data: object) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = file + "." + randomUUID() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  report(target: ReviewTarget, text: string, delivery?: DeliveryInfo) {
    this.store(target, {
      report: clean(text).slice(0, 6000),
      delivery: captureDelivery(target.cwd, delivery),
    });
  }
  private roundsFile(pid: string, oid: string, tid: string) {
    return path.join(this.dir, "rounds-" + hash([pid, oid, tid]) + ".json");
  }
  rounds(pid: string, oid: string, tid: string, current?: ReviewTarget) {
    const file = this.roundsFile(pid, oid, tid);
    const rows: import("../../../shared/collaboration").TaskRound[] = fs.existsSync(file)
      ? (JSON.parse(
          fs.readFileSync(file, "utf8"),
        ) as import("../../../shared/collaboration").TaskRound[])
      : [];
    if (current) {
      const info = this.read(this.key(current));
      if (!info.decision)
        rows.unshift({
          pending: true,
          at: current.updatedAt,
          report: info.report,
          delivery: info.delivery,
          results: info.results ?? [],
          automatic: false,
          ai: this.automation?.progress(current)?.ai,
        });
    }
    return rows;
  }
  failedChecks(target: ReviewTarget) {
    return (this.read(this.key(target)).results ?? [])
      .filter((c) => c.state !== "passed" && c.state !== "running")
      .map((c) => c.name);
  }
  busy(cwd: string) {
    return !!this.quality?.busy(cwd) || [...this.jobs.values()].some((j) => j.cwd === cwd);
  }
  private available(
    target: ReviewTarget,
    base: string,
  ): {
    id: string;
    name: string;
    command: string[];
    timeout_seconds: number;
    automatic?: boolean;
    missing?: boolean;
  }[] {
    return [
      { id: "git", name: "Git 空白检查", command: whitespaceCheck(base), timeout_seconds: 30 },
      ...this.checks
        .filter((c) => path.relative(c.root, target.root) === "")
        .map((c) => ({ ...c, id: hash(c) })),
      ...(this.quality?.checks(target.projectId, target.cwd ?? target.root) ?? []).map((c) => ({
        ...c,
        id: hash(c),
      })),
    ];
  }
  private startChecks(
    target: ReviewTarget,
    tree: Awaited<ReturnType<typeof snapshot>>,
    record: RecordData,
    queue: ReturnType<ReviewService["available"]>,
    signal?: AbortSignal,
  ): Promise<void> {
    const key = this.key(target);
    const choice = queue.shift()!;
    if (choice.missing) throw Error("工作树中缺少脚本，请检查测试配置。");
    const run: Run = {
      id: randomUUID(),
      checkId: choice.id,
      name: choice.name,
      command: clean(choice.command.join(" ")),
      startedAt: Date.now(),
      state: "running",
      output: "",
      exitCode: null,
      durationMs: 0,
      stale: false,
      head: tree.head,
      fingerprint: tree.fingerprint,
    };
    record.results = [...(record.results ?? []).filter((r) => r.checkId !== choice.id), run];
    this.store(target, record);
    const job = executeCheck(tree.cwd, choice.command, choice.timeout_seconds * 1000);
    let stopped = false;
    this.jobs.set(key, {
      id: run.id,
      cwd: tree.cwd,
      cancel: () => {
        stopped = true;
        job.cancel();
      },
    });
    return job.finished
      .then(async (outcome) => {
        const after = await snapshot(target.root, tree.cwd, target.base).catch(() => null);
        if (this.closed) return;
        const saved = this.read(key);
        const pending = saved.results?.find((r) => r.id === run.id);
        if (!pending) return;
        Object.assign(pending, outcome, {
          stale: pending.stale || after?.fingerprint !== run.fingerprint,
        });
        this.store(target, saved);
        this.onCheck?.(target, pending);
        if (stopped || signal?.aborted || pending.stale || !queue.length) return;
        // Continue after a test failure to collect the rest of the report.
        // A changed assignment or checkout ends the batch.
        try {
          this.verify(target, !!signal);
        } catch {
          return;
        }
        return this.startChecks(target, tree, saved, queue, signal);
      })
      .finally(() => {
        if (this.jobs.get(key)?.id === run.id) this.jobs.delete(key);
      });
  }
  presets(root: string) {
    return this.checks.filter((c) => path.relative(c.root, root) === "").map((c) => c.name);
  }

  async batch(target: ReviewTarget, signal: AbortSignal, expected?: string | null) {
    if (!target.cwd) throw Error("原 Worker 的工作目录不可用。");
    const tree = await snapshot(target.root, target.cwd, target.base);
    if (expected !== undefined && expected !== tree.fingerprint)
      throw Error("排队期间工作树已变化，请人工核对或重新验收。");
    this.verify(target, true);
    if (signal.aborted || this.busy(tree.cwd)) throw Error("该工作树已有检查正在运行。");
    const key = this.key(target);
    const record = this.read(key);
    if (record.decision) throw conflict();
    const choices = this.available(target, tree.base).filter((c) => c.automatic !== false);
    if (choices.some((c) => c.missing)) throw Error("工作树中缺少脚本，请检查测试配置。");
    const cancel = () => this.jobs.get(key)?.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await this.startChecks(target, tree, record, [...choices], signal);
      this.verify(target, true);
      const results =
        this.read(key).results?.filter((r) => choices.some((c) => c.id === r.checkId)) ?? [];
      if (
        signal.aborted ||
        results.length !== choices.length ||
        results.some(
          (r) =>
            r.stale ||
            r.fingerprint !== tree.fingerprint ||
            !["passed", "failed", "timeout"].includes(r.state),
        )
      )
        throw conflict();
      return { tree, results, report: record.report, delivery: record.delivery };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  async confirmTree(target: ReviewTarget, fingerprint: string, signal: AbortSignal) {
    const tree = target.cwd && (await snapshot(target.root, target.cwd, target.base));
    if (signal.aborted || !tree || tree.fingerprint !== fingerprint) throw conflict();
    this.verify(target, true);
  }
  private allPassed(
    target: ReviewTarget,
    tree: Awaited<ReturnType<typeof snapshot>>,
    info: RecordData,
  ) {
    return this.available(target, tree.base).every((c) => {
      const result = info.results?.find((r) => r.checkId === c.id);
      return result
        ? !result.stale && result.state === "passed" && result.fingerprint === tree.fingerprint
        : c.automatic === false;
    });
  }
  autoAccept(t: ReviewTarget, tree: Awaited<ReturnType<typeof snapshot>>) {
    this.verify(t, true);
    const key = this.key(t);
    const info = this.read(key);
    const gate = this.quality?.gate(t, info.delivery);
    if (!gate || gate.reason) return gate?.reason ?? "等待人工验收。";
    if (info.decision || this.jobs.has(key) || !this.allPassed(t, tree, info)) throw conflict();
    this.applyDecision(
      t,
      info,
      {
        projectId: t.projectId,
        objectiveId: t.objectiveId,
        taskId: t.taskId,
        updatedAt: t.updatedAt,
        version: key,
        action: "accept",
      },
      tree,
      true,
    );
    return undefined;
  }
  returnForFix(target: ReviewTarget, feedback: string) {
    this.verify(target, true);
    const info = this.read(this.key(target));
    if (info.decision) throw conflict();
    const { projectId, objectiveId, taskId, updatedAt } = target;
    this.applyDecision(target, info, {
      action: "return",
      feedback,
      projectId,
      objectiveId,
      taskId,
      updatedAt,
      version: this.key(target),
    });
  }

  private verify(target: ReviewTarget, continuing = false) {
    // Automatic work can outlive an edit to a sibling. The attempt and assignment must still match.
    if (
      this.closed ||
      this.key(this.resolve(target, continuing && !!target.attempt)) !== this.key(target)
    )
      throw conflict();
  }
  async handle(request: Request, authorized = () => true) {
    if (this.closed || !authorized()) throw conflict();
    if (
      request.action === "decide" ||
      request.action === "decisionReceipt" ||
      request.action === "retryDecision"
    ) {
      if (!this.decisions) throw conflict();
      return { ...this.decisions.handle(request) };
    }
    const target = this.resolve(request);
    const key = this.key(target);
    if (request.action === "cancel") {
      const job = this.jobs.get(key);
      if (!job || job.id !== request.runId) throw conflict();
      job.cancel();
      return { action: "cancel" as const };
    }
    const tree = target.cwd
      ? await snapshot(target.root, target.cwd, target.base).catch(() => null)
      : null;
    if (!authorized()) throw conflict();
    this.verify(target);
    const info = this.read(key);
    const results = info.results ?? [];
    const choices = tree ? this.available(target, tree.base) : [];
    const available = new Set(choices.map((c) => c.id));
    let changed = false;
    for (const run of results) {
      if (!run.stale && (run.fingerprint !== tree?.fingerprint || !available.has(run.checkId))) {
        run.stale = true;
        changed = true;
      }
    }
    if (changed && tree) this.store(target, info);
    const check = results.at(-1);
    const stale = !!check?.stale;
    const allPassed = !!tree && this.allPassed(target, tree, info);
    const gate = this.quality?.gate(target, info.delivery);
    const progress = this.automation?.progress(target);
    const automation =
      progress?.fingerprint &&
      progress.fingerprint !== tree?.fingerprint &&
      !isReviewRunning(progress)
        ? {
            ...progress,
            phase: "manual" as const,
            ai: undefined,
            message: "工作树已变化，原审查结论已过期，请重新检查。",
          }
        : progress;
    const version = hash([
      gate,
      automation,
      key,
      tree?.fingerprint,
      target.pendingMerge,
      results.map((r) => [r.id, r.state, r.stale]),
      choices.map((c) => c.id),
    ]);
    if (request.action === "inspect") {
      return {
        version,
        gate,
        delivery: info.delivery,
        automation,
        managed: target.managed,
        pendingMerge: target.pendingMerge,
        automationEnabled: this.automation?.enabled(target.projectId),
        tree,
        stale,
        check,
        results,
        allPassed,
        report: info.report,
        canReturn: !!target.session,
        checks: choices.map((c) => ({
          id: c.id,
          name: c.name,
          command: clean(c.command.join(" ")),
          automatic: c.automatic,
        })),
      } satisfies ReviewEvidence;
    }
    if (
      request.version !== version ||
      (target.pendingMerge ? request.action !== "return" : !!info.decision)
    )
      throw conflict();
    if (request.action === "takeover") {
      if (!this.automation || !isReviewRunning(progress)) throw conflict();
      this.automation.stop(target);
      return { action: "takeover" as const };
    }
    if (check?.state === "running" || isReviewRunning(progress)) throw conflict();
    if (request.action === "automate") {
      if (!this.automation?.enabled(target.projectId))
        throw Error("请先在团队配置中开启自动验收。");
      this.automation.begin(target);
      return { action: "automate" as const };
    }
    if (request.action === "run") {
      const queue = choices.filter((c) => request.checkId === "all" || c.id === request.checkId);
      if (!tree || !queue.length || queue.some((c) => c.missing))
        throw new Error("检查不可用，确认工作树和服务端配置后重试。");
      if (this.busy(tree.cwd)) throw new Error("该工作树已有检查正在运行。");
      void this.startChecks(target, tree, info, queue).catch(() =>
        console.error("[review] Could not save check result"),
      );
      return { action: "run" as const };
    }
    if (
      request.action === "accept" &&
      (!allPassed || (automation && automation.phase !== "ready")) &&
      !request.manual
    ) {
      throw new Error("还有检查未通过、未运行或已过期，请明确确认手动验收。");
    }
    if (request.action === "return" && !target.session) throw new Error("原 Worker 不可用。");
    this.applyDecision(target, info, request, tree);
    return { action: request.action };
  }
  private applyDecision(
    target: ReviewTarget,
    info: RecordData,
    request: Decision,
    tree: Awaited<ReturnType<typeof snapshot>> | null = null,
    automatic = false,
  ) {
    const previous = info.decision;
    const progress = this.automation?.progress(target);
    info.decision = {
      action: request.action,
      at: Date.now(),
      ...(request.action === "return"
        ? { feedback: clean(request.feedback) }
        : { manual: !!request.manual }),
    };
    this.store(target, info);
    try {
      this.decide(
        target,
        request,
        tree,
        request.action === "accept"
          ? {
              at: info.decision.at,
              delivery: info.delivery,
              report: info.report,
              automatic,
              results: info.results ?? [],
              ai: progress?.fingerprint === tree?.fingerprint ? progress?.ai : undefined,
            }
          : undefined,
      );
    } catch (e) {
      info.decision = previous;
      this.store(target, info);
      throw e;
    }
    // Never roll back a delivered decision if its secondary audit copy failed.
    try {
      const { projectId: pid, objectiveId: oid, taskId: tid } = target;
      this.write(this.roundsFile(pid, oid, tid), [
        {
          at: info.decision.at,
          automatic,
          feedback: info.decision.feedback,
          delivery: info.delivery,
          report: info.report,
          results: info.results ?? [],
          ai: progress?.ai,
        },
        ...this.rounds(pid, oid, tid),
      ]);
    } catch {
      console.error("[review] Could not archive review round", target.taskId);
    }
  }
}
