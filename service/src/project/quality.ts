import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  CheckCatalog,
  CheckTrial,
  DeliveryInfo,
  ProjectCheck,
  ReviewGate,
} from "../../../shared/review";
import type { ReviewTarget } from "./review";
import type { Activity } from "./activity";
import type { TeamStore } from "./teams";
import type { BoardRegistry } from "./board-registry";
import type { TaskRequest } from "./task-board";
import { clean, executeCheck } from "../repo/review";
import type { ProjectStore } from "./store";
import type { ReviewCheck } from "../config/config";
import { ReleaseService } from "./release";

export function sources(root: string) {
  const list: CheckCatalog["sources"] = [];
  const file = path.join(root, "package.json");
  let warning: string | undefined;
  if (fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as {
        scripts?: Record<string, unknown>;
      };
      for (const [name, body] of Object.entries(data.scripts ?? {})) {
        if (!/^[a-zA-Z0-9][\w.:/-]{0,149}$/.test(name) || typeof body !== "string") continue;
        list.push({
          id: "script:" + name,
          command: "node --run " + name,
          description: clean(body).slice(0, 300),
        });
      }
    } catch {
      warning = "无法读取根目录的 package.json，请检查脚本配置。";
    }
  }
  list.push({ id: "node:test", command: "node --test", description: "运行 Node.js 内置测试" });
  return { sources: list, warning };
}
function args(source: string) {
  return source === "node:test" ? ["node", "--test"] : ["node", "--run", source.slice(7)];
}
export function projectChecks(checks: ProjectCheck[], cwd: string) {
  const known = checks.length ? sources(cwd).sources : [];
  return checks.map((c) => ({
    name: c.name,
    command: args(c.source),
    timeout_seconds: c.timeout,
    automatic: c.automatic,
    missing: !known.some((s) => s.id === c.source),
  }));
}

export class ProjectQuality {
  readonly release: ReleaseService;
  private trials = new Map<string, { data: CheckTrial; cancel: () => void; cwd: string }>();
  constructor(
    private teams: TeamStore,
    private registry: BoardRegistry,
    private activity: Activity,
    store: ProjectStore,
    checks: ReviewCheck[],
    busy: (cwd: string) => boolean,
  ) {
    this.release = new ReleaseService(store, teams, registry, activity, busy, (pid, root) => [
      ...checks.filter((c) => path.relative(c.root, root) === ""),
      ...this.checks(pid, root),
    ]);
  }
  close() {
    this.release.close();
    for (const job of this.trials.values()) job.cancel();
    this.trials.clear();
  }
  busy(cwd: string) {
    if (this.release.busy(cwd)) return true;
    return [...this.trials.values()].some((job) => job.cwd === cwd && job.data.state === "running");
  }
  checks(pid: string, cwd: string) {
    return projectChecks(this.teams.get(pid)?.quality?.checks ?? [], cwd);
  }
  catalog(pid: string, root: string, fixed: string[]): CheckCatalog {
    return { ...sources(root), fixed, trial: this.trials.get(pid)?.data };
  }
  configure(
    request: Extract<TaskRequest, { action: "configureQuality" }>,
    root: string,
    fixed: string[],
  ) {
    const { projectId: pid, version, mode, checks, critical, review } = request;
    const available = sources(root).sources;
    if (checks.some((c) => !available.some((s) => s.id === c.source)))
      throw Error("项目脚本已变化，请刷新检查列表。");
    const names = ["Git 空白检查", ...fixed, ...checks.map((c) => c.name)];
    if (
      new Set(names).size !== names.length ||
      new Set(checks.map((c) => c.source)).size !== checks.length
    )
      throw Error("检查名称或脚本重复。");
    if (mode !== "manual" && !review.enabled) throw Error("请先启用提交后自动验收。");
    this.teams.update(pid, (s) => {
      if (version !== (s.quality?.version ?? 0)) throw Error("配置已变化，请重新加载。");
      if (
        review.enabled &&
        review.reviewer &&
        !s.config.roles.some((r) => r.name === review.reviewer)
      )
        throw Error("审查角色已变化，请重新选择。");
      s.quality = { version: version + 1, mode, checks, critical };
      s.config.review = review;
    });
    this.registry.changed(pid);
  }
  trial(pid: string, root: string, source: string, version: number) {
    const settings = this.teams.get(pid)?.quality;
    const c = settings?.checks.find((c) => c.source === source);
    if (!c || settings?.version !== version || !sources(root).sources.some((s) => s.id === source))
      throw Error("检查不可用，请先保存最新配置。");
    if (this.busy(root)) throw Error("该项目已有试跑任务。");
    const job = executeCheck(root, args(source), c.timeout * 1000);
    const data: CheckTrial = {
      id: randomUUID(),
      source,
      state: "running",
      output: "",
      durationMs: 0,
      exitCode: null,
    };
    this.trials.set(pid, { cwd: root, data, cancel: job.cancel });
    void job.finished.then((result) => Object.assign(data, result));
    return data;
  }
  stop(pid: string, id: string) {
    const trial = this.trials.get(pid);
    if (!trial || trial.data.id !== id || trial.data.state !== "running")
      throw Error("试跑已结束。");
    trial.cancel();
  }
  gate(t: ReviewTarget, delivery?: DeliveryInfo): ReviewGate {
    const { projectId: pid, objectiveId, taskId } = t;
    const team = this.teams.get(pid);
    const quality = team?.quality;
    const mode = team?.config.review?.enabled ? (quality?.mode ?? "manual") : "manual";
    if (mode === "manual") return { mode, reason: "等待你确认。" };
    const key = objectiveId + "/" + taskId;
    const o = this.registry.objective(pid, objectiveId);
    const run = team?.runs[o.area];
    if (mode === "autonomous") {
      if (!run?.roles[o.id]) return { mode, reason: "独立任务需要人工验收。" };
      const all = this.registry.objectives(pid);
      const steps = all
        .filter((s) => s.area === o.area && s.status !== "dropped" && run.roles[s.id])
        .flatMap((s) =>
          s.tasks
            .filter((item) => item.state !== "dropped")
            .map((item) => ({
              objectiveId: s.id,
              taskId: item.id,
              text: item.text,
              state: item.state,
              key: s.id + "/" + item.id,
            })),
        );
      if (
        !steps.some(
          (s) => s.key !== key && s.state !== "done" && team?.trees?.[s.key]?.phase !== "pending",
        )
      ) {
        const reports = this.activity.summaries(pid, all);
        const needsMerge =
          t.managed || steps.some((s) => team?.trees?.[s.key]?.phase === "pending");
        return {
          mode,
          reason: needsMerge
            ? "仅验收本任务。请先将全部代码合入目标分支，再进行整体验证。"
            : "最后一项，请核对整体需求。任务验收不会自动确认交付。",
          final: {
            title: run.title || o.title,
            requirement: run.requirement || o.goal,
            steps: steps.map((s) => {
              const summary = reports.get(s.key);
              return {
                ...s,
                state: s.key === key ? "本次提交" : s.state === "done" ? "已完成" : "待合并",
                report: summary?.report,
                receipt: summary?.receipt,
              };
            }),
          },
        };
      }
    }
    if (run?.state || team?.paused) return { mode, reason: "项目或计划已暂停或取消，请人工确认。" };
    if (quality?.critical.includes(key) || (mode === "supervised" && o.priority === "high"))
      return { mode, reason: "关键任务，等待你确认。" };
    if (o.decisions.some((d) => !d.outcome))
      return { mode, reason: "还有待决策事项，请人工确认。" };
    if (!delivery?.criteria.length) return { mode, reason: "未提供验收清单，请人工确认。" };
    if (delivery.issues.length || delivery.criteria.some((c) => !c.passed))
      return { mode, reason: "有未完成的验收标准或已知问题，请人工确认。" };
    if (!t.session) return { mode, reason: "原 Worker 不可用，请人工确认。" };
    return { mode };
  }
}

function link(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol)) return value;
  } catch {
    /* Workspace-relative screenshot. */
  }
}
function screenshot(cwd: string | undefined, value?: string) {
  if (!value) return;
  if (link(value)) return value;
  if (!cwd || path.isAbsolute(value)) return;
  try {
    const base = fs.realpathSync(cwd);
    const file = fs.realpathSync(path.resolve(base, value));
    const rel = path.relative(base, file);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return;
    const ext = path.extname(file).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
    const bytes = fs.readFileSync(file);
    const type = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      ? "png"
      : bytes[0] === 255 && bytes[1] === 216
        ? "jpeg"
        : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
          ? "webp"
          : undefined;
    if (type) return "data:image/" + type + ";base64," + bytes.toString("base64");
  } catch {
    /* A missing attachment should keep the rest of the report available. */
  }
}
export function captureDelivery(
  cwd: string | undefined,
  info?: DeliveryInfo,
): DeliveryInfo | undefined {
  if (!info) return;
  const issues = info.issues.map(clean);
  const url = link(info.url),
    before = screenshot(cwd, info.before),
    after = screenshot(cwd, info.after);
  if (info.url && !url) issues.push("预览地址不可用");
  if ((info.before && !before) || (info.after && !after))
    issues.push("截图缺失或不可用，请检查图片路径、格式和大小。");
  return {
    url,
    before,
    after,
    criteria: info.criteria.map((c) => ({ ...c, text: clean(c.text) })),
    issues,
  };
}
