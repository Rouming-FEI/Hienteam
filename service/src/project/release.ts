import { randomUUID } from "node:crypto";
import type { ReleaseReceipt, ReleaseStatus } from "../../../shared/release";
import type { CheckResult } from "../../../shared/review";
import { clean, executeCheck, git } from "../repo/review";
import { save, type Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import type { Project, ProjectStore } from "./store";
import type { TeamStore } from "./teams";
import {
  attachReceipt,
  checkout,
  checkoutNow,
  digest,
  readReceipt,
  releaseScope,
  type Checkout,
  type ReleaseCheck,
} from "./release-state";

interface Job {
  receipt: ReleaseReceipt;
  cancel?: () => void;
  stopped?: boolean;
  stale?: boolean;
}

export class ReleaseService {
  private locks = new Set<string>();
  private jobs = new Map<string, Job>();
  private closed = false;

  constructor(
    private store: ProjectStore,
    private teams: TeamStore,
    private registry: BoardRegistry,
    private activity: Activity,
    private occupied: (root: string) => boolean,
    private checks: (pid: string, root: string) => ReleaseCheck[],
  ) {}

  busy(root: string) {
    return this.locks.has(root) || this.jobs.has(root);
  }

  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.cancel?.();
  }

  async exclusive<T>(root: string, action: () => Promise<T>) {
    if (this.closed || this.occupied(root))
      throw Error("当前目录正在处理验收、交付或 Git 操作，请稍后再试。");
    this.locks.add(root);
    try {
      return await action();
    } finally {
      this.locks.delete(root);
    }
  }

  private ensure(project: Project) {
    if (this.closed || this.store.get(project.id) !== project || project.archivedAt != null)
      throw Error("项目已关闭或归档，请刷新。");
  }

  assertFailed(project: Project, area: string, version: string) {
    this.ensure(project);
    if (this.occupied(project.root)) throw Error("当前目录正在处理验收或交付，请稍后再试。");
    const [scope] = this.projectScopes(project, checkoutNow(project.root), area);
    if (!scope || scope.status.state !== "failed" || scope.status.version !== version)
      throw Error("返工来源已变化，请重新核对交付记录。");
  }

  private async scopes(project: Project, only?: string) {
    return this.projectScopes(project, await checkout(project.root), only);
  }

  private projectScopes(project: Project, current: Checkout, only?: string) {
    const { id, root } = project;
    this.ensure(project);
    const team = this.teams.get(id);
    if (!team) return [];
    const all = this.registry.objectives(id);
    const objectives = new Map(all.map((o) => [o.id, o]));
    const approvals = this.activity.summaries(id, all);
    const checks = this.checks(id, root);
    return Object.keys(team.runs)
      .filter((area) => !only || only === area)
      .map((area) => {
        const file = this.activity.file(id, "release-" + digest(area));
        const receipt = readReceipt(file, area);
        const scope = releaseScope(area, team, objectives, approvals, checks, current, receipt);
        const { status, fingerprint } = scope;
        if (receipt) {
          const job = this.jobs.get(root);
          const obsolete = fingerprint !== receipt.fingerprint || !!status.reason;
          if (receipt.state === "running" && job?.receipt.id === receipt.id) {
            if (obsolete) job.stale = true;
          } else if (receipt.state === "running" || (obsolete && receipt.state !== "stale")) {
            receipt.state = obsolete ? "stale" : "interrupted";
            for (const result of receipt.results) {
              if (result.state === "running") result.state = "interrupted";
              if (obsolete) result.stale = true;
            }
            save(file, receipt);
          }
          attachReceipt(status, receipt);
        }
        return { ...scope, file };
      });
  }

  async list(project: Project): Promise<ReleaseStatus[]> {
    if (!Object.keys(this.teams.get(project.id)?.runs ?? {}).length) return [];
    return (await this.scopes(project)).map(({ status }) => status);
  }

  stop(project: Project, area: string, runId: string) {
    const job = this.jobs.get(project.root);
    if (!job || job.receipt.area !== area || job.receipt.id !== runId)
      throw Error("验证任务已结束，请刷新。");
    job.stopped = true;
    job.cancel?.();
  }

  async change(
    project: Project,
    action: "verifyRelease" | "deliverRelease",
    area: string,
    version: string,
  ) {
    const { root } = project;
    await this.exclusive(root, async () => {
      const [scope] = await this.scopes(project, area);
      if (!scope || scope.status.version !== version) throw Error("交付状态已变化，请刷新后重试。");
      const { status, fingerprint, heads, queue, file } = scope;
      const verify = action === "verifyRelease";
      if (verify ? !status.canVerify : !status.canDeliver)
        throw Error(status.reason || "当前计划还不能执行这项交付操作。");
      if (heads.length) {
        if (!status.head || heads.some((head) => !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(head)))
          throw Error("无法核对计划的合并记录。");
        const missing = await git(
          root,
          "rev-list",
          "--max-count=1",
          ...heads,
          "--not",
          status.head,
          "--",
        ).catch(() => "unknown");
        if (missing) throw Error("目标分支未包含全部已验收提交，请先合并或恢复合并结果。");
        const [latest] = await this.scopes(project, area);
        if (
          latest?.status.version !== version ||
          !(verify ? latest.status.canVerify : latest.status.canDeliver)
        )
          throw Error("交付状态已变化，请刷新后重试。");
      }
      const now = Date.now();
      const receipt: ReleaseReceipt = {
        schema: 1,
        id: randomUUID(),
        area,
        configVersion: status.configVersion,
        fingerprint,
        branch: status.branch,
        head: status.head,
        startedAt: now,
        state: "running",
        manual: false,
        results: [],
      };
      if (!verify) {
        const confirmed = status.state === "verified" ? status.receipt! : receipt;
        confirmed.manual = status.state !== "verified";
        confirmed.state = "delivered";
        confirmed.deliveredAt = now;
        save(file, confirmed);
        this.registry.publish(project.id);
        return;
      }
      const job: Job = { receipt };
      save(file, receipt);
      this.jobs.set(root, job);
      void this.run(project, job, queue, file).catch((e) => {
        if (!this.closed) console.error("[release] Could not save verification", e);
      });
      this.registry.publish(project.id);
    });
  }

  private async run(project: Project, job: Job, queue: ReleaseCheck[], file: string) {
    const { root } = project;
    const { receipt } = job;
    try {
      for (const check of queue) {
        const result: CheckResult = {
          id: randomUUID(),
          checkId: digest([check.name, check.command, check.timeout_seconds]),
          name: check.name,
          command: clean(check.command.join(" ")).slice(0, 500),
          startedAt: Date.now(),
          state: "running",
          output: "",
          exitCode: null,
          durationMs: 0,
          stale: false,
          head: receipt.head!,
          fingerprint: receipt.fingerprint,
        };
        receipt.results.push(result);
        save(file, receipt);
        const handle = executeCheck(root, check.command, check.timeout_seconds * 1000);
        job.cancel = handle.cancel;
        Object.assign(result, await handle.finished);
        job.cancel = undefined;
        if (this.closed) return;
        const [latest] = await this.scopes(project, receipt.area);
        if (latest?.status.receipt?.id !== receipt.id) throw Error("验证记录已被替换。");
        if (job.stale || latest.fingerprint !== receipt.fingerprint || latest.status.reason) {
          receipt.state = "stale";
          for (const r of receipt.results) r.stale = true;
          break;
        }
        if (job.stopped || result.state === "cancelled") {
          receipt.state = "interrupted";
          break;
        }
        if (result.state !== "passed") {
          receipt.state = "failed";
          break;
        }
      }
      if (receipt.state === "running") receipt.state = "verified";
      receipt.completedAt = Date.now();
      save(file, receipt);
    } finally {
      this.jobs.delete(root);
      if (!this.closed) this.registry.publish(project.id);
    }
  }
}
