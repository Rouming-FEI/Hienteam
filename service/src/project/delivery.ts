import * as path from "node:path";
import type { Activity, Receipt } from "./activity";
import type { TeamStore } from "./teams";
import type { BoardRegistry } from "./board-registry";
import type { ProjectHost } from "./project-host";
import type { Objective } from "./objectives";
import type { ReviewTarget } from "./review";
import type { TaskTree } from "../../../shared/teams";
import { mergeReviewed } from "../repo/collaboration";
import { inspectRecycle, recycleTree } from "../repo/task-trees";
import type { RecyclePreview } from "../../../shared/collaboration";
import { digest } from "./release-state";

export class Delivery {
  private merging = new Set<string>();
  constructor(
    private teams: TeamStore,
    private activity: Activity,
    private registry: BoardRegistry,
    private host: ProjectHost,
    private save: (pid: string, o: Objective) => void,
  ) {}

  private update(pid: string, key: string, phase: TaskTree["phase"], head?: string) {
    this.teams.update(pid, (s) => {
      const tree = s.trees![key];
      tree.phase = phase;
      tree.head = head;
    });
    this.registry.changed(pid);
  }

  stage(
    t: ReviewTarget,
    tree: Receipt["tree"] | null,
    preview?: import("../../../shared/review").DeliveryPreview,
  ) {
    const key = t.objectiveId + "/" + t.taskId;
    const managed = this.teams.get(t.projectId)?.trees?.[key];
    if (
      !managed ||
      managed.phase !== "active" ||
      !tree ||
      tree.branch !== managed.branch ||
      tree.base !== managed.base
    )
      throw Error("任务工作树或分支已变化，请恢复原分支后重新验收。");
    if (tree.dirty || tree.head === tree.base)
      throw Error("代码任务需要在独立分支提交全部改动，请退回 Worker 提交后再验收。");
    // Keep the board task in review until Git has integrated this exact commit.
    this.activity.accept(t.projectId, key, tree, true, preview);
    this.update(t.projectId, key, "pending", tree.head);
  }

  ensureIdle(t: ReviewTarget) {
    if (this.merging.has(t.projectId + "/" + t.objectiveId + "/" + t.taskId))
      throw Error("任务正在合并，请稍候。");
  }
  returned(t: ReviewTarget) {
    this.update(t.projectId, t.objectiveId + "/" + t.taskId, "active");
  }

  async merge(pid: string, root: string, r: Receipt, version: string, current: () => boolean) {
    const key = pid + "/" + r.key;
    if (this.merging.has(key)) throw Error("任务正在合并，请稍候。");
    this.merging.add(key);
    try {
      const message = await mergeReviewed(root, r, version, current);
      if (r.phase === "pending") {
        if (!current()) throw Error("本地合并已执行，任务已变化，请刷新核对。");
        const index = r.key.lastIndexOf("/");
        const o = this.registry.objective(pid, r.key.slice(0, index));
        const task = o.tasks.find((t) => t.id === r.key.slice(index + 1));
        if (!task || task.state !== "review" || o.archived || o.status !== "active")
          throw Error("任务状态已变化，请刷新。");
        this.save(pid, {
          ...o,
          tasks: o.tasks.map((t) => (t === task ? { ...t, state: "done" } : t)),
        });
        this.update(pid, r.key, "merged", r.head);
      }
      return message;
    } finally {
      this.merging.delete(key);
    }
  }

  private mergedTree(pid: string, key: string) {
    const tree = this.teams.get(pid)?.trees?.[key];
    if (!tree || tree.phase !== "merged") throw Error("只能回收本项目已合并的自动工作树。");
    return tree;
  }

  private attached(
    pid: string,
    key: string,
    tree: TaskTree,
    revisionId: string,
    current: () => boolean,
  ) {
    const live = this.mergedTree(pid, key);
    if (
      !current() ||
      live.cwd !== tree.cwd ||
      live.branch !== tree.branch ||
      live.target !== tree.target ||
      live.head !== tree.head
    )
      throw Error("项目或工作树已变化，请重新检查。");
    const attached = [...this.host.workspaces()].filter((w) => {
      if (w.isArchived) return false;
      const relative = path.relative(tree.cwd, w.cwd);
      return (
        !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)
      );
    });
    const blockers: string[] = [];
    for (const w of attached) {
      if (w.projectLink?.projectId !== pid || w.projectLink.role !== "worker")
        blockers.push(`其他会话正在使用该目录：${w.name}`);
      else if (!w.isQuiet || w.projectLink.unreported)
        blockers.push(`会话未空闲或尚未汇报：${w.name}`);
      else if (
        this.registry
          .objectivesOf(pid, w.id)
          .some((o) =>
            o.tasks.some(
              (t) => t.session === w.id && (t.state === "doing" || t.state === "review"),
            ),
          )
      )
        blockers.push(`会话仍有进行中或待验收任务：${w.name}`);
    }
    const version = digest([pid, key, revisionId, attached.map((w) => [w.id, w.name]), blockers]);
    return { attached, blockers, version };
  }

  async preflight(
    pid: string,
    root: string,
    key: string,
    current: () => boolean,
  ): Promise<RecyclePreview> {
    const tree = this.mergedTree(pid, key);
    const check = await inspectRecycle(root, tree);
    const { attached, blockers, version } = this.attached(
      pid,
      key,
      tree,
      check.revisionId,
      current,
    );
    return {
      key,
      version,
      cwd: tree.cwd,
      source: tree.branch,
      target: tree.target,
      count: check.count,
      files: check.files,
      blockers: [...check.blockers, ...blockers],
      sessions: attached.map((w) => w.name),
    };
  }

  async recycle(pid: string, root: string, key: string, current: () => boolean, expected?: string) {
    const tree = this.mergedTree(pid, key);
    await recycleTree(root, tree, (revisionId) => {
      const { attached, blockers, version } = this.attached(pid, key, tree, revisionId, current);
      if (expected !== undefined && version !== expected)
        throw Error("工作树或关联会话已变化，请重新检查。");
      if (blockers.length) return false;
      return this.host.archiveWorkspaces(...attached);
    });
    this.update(pid, key, "recycled", tree.head);
    return "工作树已回收，分支和验收差异已保留。";
  }
}
