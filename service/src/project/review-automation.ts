import { hasAssignment } from "../../../shared/progress";
import { snapshot } from "../repo/review";
import { isReviewRunning, type ReviewProgress } from "../../../shared/review";
import { dispatchedCount, type WorkerRole } from "../../../shared/teams";
import { clean } from "../repo/review";
import type { Workspace } from "../workspace/workspace";
import type { BoardRegistry } from "./board-registry";
import type { ProjectHost } from "./project-host";
import type { ReviewService, ReviewTarget } from "./review";
import { verdictSchema, type TeamStore } from "./teams";

export const REVIEW_PROMPT = "独立代码审查";
type Evidence = Awaited<ReturnType<ReviewService["batch"]>>;
const pause = () => new Promise<void>((done) => setTimeout(done, 300));
const taskKey = (t: ReviewTarget) => t.objectiveId + "/" + t.taskId;
const jobKey = (t: ReviewTarget) => t.projectId + "/" + taskKey(t);
const attempt = (t: ReviewTarget) => t.attempt ?? String(t.updatedAt);

function prompt(
  target: ReviewTarget,
  role: WorkerRole,
  { tree, results, report, delivery }: Evidence,
  goal: string,
  history: ReviewProgress["history"],
) {
  return [
    REVIEW_PROMPT,
    role.prompt,
    "只审查本任务相关改动，不修改文件、不运行命令、不代为验收。依据原始需求和实际证据核对任务。复审时逐项核实之前的返工意见是否已解决。查找影响正确性或回归的问题，给出文件、复现场景和修复建议。证据不足时说明还需要人工核对的内容。",
    '仅返回 JSON。通过时 {"verdict":"pass","summary":"简要依据","issues":[]}，需修改时 {"verdict":"changes","summary":"结论","issues":["具体问题"]}。最多 8 项。',
    JSON.stringify({
      goal,
      task: target.text,
      previousFeedback: history.map((h) => h.feedback),
      report,
      criteria: delivery?.criteria,
      issues: delivery?.issues,
      checks: results.map((r) => ({ name: r.name, state: r.state, output: r.output.slice(-800) })),
      base: tree.base,
      head: tree.head,
      diff: tree.diff,
      truncated: tree.truncated,
    }),
  ].join("\n\n");
}
function parseVerdict(w: Workspace, role: WorkerRole) {
  const turn = w.lastDelivered().find((t) => t.input.from?.name === REVIEW_PROMPT);
  if (!turn || turn.stopped || turn.since || turn.replies.some((r) => r.status === "error"))
    throw Error("审查会话中断，请人工核对或重试。");
  const raw = turn.replies
    .map((r) => r.content)
    .join("")
    .trim()
    .replace(/^```(?:json)?\s*|\s*```$/gi, "");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = null;
  }
  const result = verdictSchema.safeParse(value);
  if (!result.success || (result.data.verdict === "pass") !== !result.data.issues.length)
    throw Error("AI 未返回有效审查结论，请人工核对或重试。");
  return {
    ...result.data,
    summary: clean(result.data.summary),
    issues: result.data.issues.map(clean),
    reviewer: role.name,
  };
}

export class ReviewAutomation {
  private jobs = new Map<string, AbortController>();
  private queues = new Map<string, Promise<void>>();
  private closed = false;
  constructor(
    private teams: TeamStore,
    private registry: BoardRegistry,
    private reviews: ReviewService,
    private host: ProjectHost,
    private launch: (
      target: ReviewTarget,
      role: WorkerRole,
      prompt: string,
    ) => { reviewer: Workspace; abort: () => void },
  ) {}

  enabled(pid: string) {
    return !!this.teams.get(pid)?.config.review?.enabled;
  }
  progress(t: ReviewTarget) {
    const state = this.teams.get(t.projectId)?.reviews?.[taskKey(t)];
    return state?.attempt === attempt(t) ? state : undefined;
  }
  private save(t: ReviewTarget, state: ReviewProgress) {
    this.teams.update(t.projectId, (s) => {
      (s.reviews ??= {})[taskKey(t)] = state;
    });
    this.registry.changed(t.projectId);
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.abort();
    this.jobs.clear();
  }
  recover(pid: string) {
    const states = Object.entries(this.teams.get(pid)?.reviews ?? {}).filter(
      ([key, value]) => isReviewRunning(value) && !this.jobs.has(pid + "/" + key),
    );
    if (!states.length) return;
    this.teams.update(pid, (s) => {
      for (const [key, item] of states)
        s.reviews![key] = {
          ...item,
          phase: "manual",
          message: "服务已重启，上次自动验收中断，请重新运行或人工处理。",
        };
    });
    this.registry.changed(pid);
  }
  stop(t: ReviewTarget) {
    const job = this.jobs.get(jobKey(t));
    const state = this.progress(t);
    if (!job || !state) throw Error("自动验收已结束。");
    job.abort();
    this.jobs.delete(jobKey(t));
    this.save(t, { ...state, phase: "manual", message: "已停止自动验收，请人工处理。" });
  }
  begin(t: ReviewTarget) {
    const config = this.teams.get(t.projectId)?.config;
    const policy = config?.review;
    if (this.closed) return;
    const id = jobKey(t);
    const existing = this.teams.get(t.projectId)?.reviews?.[taskKey(t)];
    if (!policy?.enabled) {
      if (existing && existing.attempt !== attempt(t)) {
        this.jobs.get(id)?.abort();
        this.teams.update(t.projectId, (team) => {
          delete team.reviews![taskKey(t)];
        });
        this.registry.changed(t.projectId);
      }
      return;
    }
    if (this.jobs.has(id) && existing?.attempt === attempt(t)) throw Error("自动验收进行中。");
    this.jobs.get(id)?.abort();
    const control = new AbortController();
    const { signal } = control;
    const signature = () => {
      const team = this.teams.get(t.projectId);
      return JSON.stringify([
        team?.config.review,
        team?.quality?.version,
        team?.config.roles.find((r) => r.name === policy.reviewer),
      ]);
    };
    const original = signature();
    const confirmPolicy = () => {
      if (this.closed || signal.aborted || original !== signature())
        throw Error("验收配置已更新，请重新运行自动验收。");
    };
    const role = config?.roles.find((r) => r.name === policy.reviewer);
    let state: ReviewProgress = {
      attempt: attempt(t),
      maxReworks: policy.maxReworks,
      history: existing?.history ?? [],
      phase: "queued",
      message: "等待运行检查",
    };
    const change = (patch: Partial<ReviewProgress>) => {
      if (signal.aborted || this.closed) throw Error("自动验收已停止。");
      state = { ...state, ...patch };
      this.save(t, state);
    };
    this.jobs.set(id, control);
    const worktree = t.cwd ?? t.root;
    this.save(t, state);
    // Serialize checks in a shared checkout. Other repositories proceed independently.
    const before = this.queues.get(worktree);
    // Pin the submitted checkout before waiting for another job to release it.
    const initial =
      before && t.cwd
        ? snapshot(t.root, t.cwd, t.base).then(
            (tree) => tree.fingerprint,
            () => null,
          )
        : undefined;
    const batch = Promise.resolve(before).then(async () => {
      confirmPolicy();
      change({ phase: "testing", message: "正在运行项目检查" });
      return this.reviews.batch(t, signal, await initial);
    });
    const done = batch
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (this.queues.get(worktree) === done) this.queues.delete(worktree);
      });
    this.queues.set(worktree, done);
    const run = async () => {
      const evidence = await batch;
      confirmPolicy();
      const { results, tree } = evidence;
      change({ fingerprint: tree.fingerprint });
      const failures = results.filter((r) => r.state !== "passed");
      let feedback = failures
        .map((r) =>
          [
            r.name + (r.state === "timeout" ? " 超时" : " 失败"),
            r.command,
            r.output.slice(-1200),
          ].join("\n"),
        )
        .join("\n\n");
      if (!feedback && policy.reviewer) {
        if (!role) throw Error("审查角色不可用，请检查团队配置。");
        const { goal } = this.registry.objective(t.projectId, t.objectiveId);
        const { reviewer, abort } = this.launch(
          t,
          role,
          prompt(t, role, evidence, goal, state.history),
        );
        change({ phase: "reviewing", message: role.name + " 正在独立审查" });
        signal.addEventListener("abort", abort, { once: true });
        try {
          const until = Date.now() + 10 * 60_000;
          while (!reviewer.isQuiet) {
            if (signal.aborted || reviewer.isArchived || !this.host.workspace(reviewer.id))
              throw Error("审查会话已停止。");
            if (Date.now() >= until) {
              abort();
              throw Error("AI 审查超时，请人工核对。");
            }
            await pause();
          }
          const ai = parseVerdict(reviewer, role);
          await this.reviews.confirmTree(t, tree.fingerprint, signal);
          change({ ai });
          if (ai.verdict === "changes")
            feedback = ["AI 审查需修改", ai.summary, ...ai.issues].join("\n");
        } finally {
          signal.removeEventListener("abort", abort);
          if (!this.closed && this.host.workspace(reviewer.id) && reviewer.isIdle)
            this.host.archiveWorkspaces(reviewer);
        }
      }
      confirmPolicy();
      if (!feedback) {
        if (
          this.teams.get(t.projectId)?.quality?.mode &&
          this.teams.get(t.projectId)?.quality?.mode !== "manual"
        ) {
          await this.reviews.confirmTree(t, tree.fingerprint, signal);
          confirmPolicy();
          const reason = this.reviews.autoAccept(t, tree);
          change({
            phase: "ready",
            message: reason ?? (t.managed ? "已自动验收，等待合并。" : "已自动验收。"),
          });
        } else
          change({
            phase: "ready",
            message: (role ? "检查与 AI 审查通过" : "检查通过") + "，等待人工验收。",
          });
        return;
      }
      if (state.history.length >= policy.maxReworks) {
        change({
          phase: "manual",
          message: policy.maxReworks
            ? "已达到自动返工上限，请人工处理。"
            : "未开启自动返工，请人工处理。",
        });
        return;
      }
      const worker = t.session && this.host.workspace(t.session);
      if (!worker || worker.isArchived) throw Error("原 Worker 不可用，请人工处理。");
      const available = () => {
        const team = this.teams.get(t.projectId)!;
        const run = team.runs[t.objectiveId.split("/")[0]];
        if (run?.state === "cancelled") throw Error("计划已取消，已停止自动返工。");
        return (
          !team.paused &&
          !run?.state &&
          worker.isQuiet &&
          !hasAssignment(this.registry.objectives(t.projectId), worker.id) &&
          (!run?.automatic ||
            dispatchedCount(team, this.registry.objectives(t.projectId)) < team.config.concurrency)
        );
      };
      if (!available()) {
        change({ phase: "waiting", message: "等待项目或计划恢复、Worker 空闲或并发名额" });
        const until = Date.now() + 10 * 60_000;
        while (!available()) {
          if (signal.aborted || Date.now() >= until) throw Error("返工等待超时，请人工处理。");
          await pause();
        }
      }
      await this.reviews.confirmTree(t, tree.fingerprint, signal);
      if (!available()) throw Error("原 Worker 或并发名额已被占用，请人工处理。");
      const note = (
        "自动返工 " +
        (state.history.length + 1) +
        " / " +
        policy.maxReworks +
        "\n" +
        feedback
      ).slice(0, 2000);
      confirmPolicy();
      this.reviews.returnForFix(t, note);
      change({
        phase: "returned",
        message: "已退回原 Worker 修改",
        history: [...state.history, { at: Date.now(), feedback: note }],
      });
    };
    void run()
      .catch((err) => {
        if (!signal.aborted && !this.closed)
          change({
            phase: "manual",
            message:
              err instanceof Error && /^[\u4e00-\u9fff]/.test(err.message)
                ? err.message
                : "自动验收未完成，请人工核对工作树和审查配置。",
          });
      })
      .finally(() => {
        if (this.jobs.get(id) === control) this.jobs.delete(id);
      });
  }
}
