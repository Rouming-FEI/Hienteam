import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { TaskTree } from "../../../shared/teams";
import { checkEnv, git } from "./review";

// Plan creation and initial assignment are synchronous. Read the revision
// before publishing either change to the board or sending a Worker prompt.
export function currentRevision(cwd: string) {
  try {
    const [head, branch] = execFileSync("git", ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"], {
      cwd,
      env: checkEnv(),
      windowsHide: true,
      timeout: 3000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/);
    return { head, branch };
  } catch {
    return undefined;
  }
}

// A paused task can gain prerequisites after its branch has already been created.
export function checkPrerequisites(tree: TaskTree, heads: string[]) {
  if (!heads.length) return;
  let missing: string;
  try {
    missing = execFileSync("git", ["rev-list", "--max-count=1", ...heads, "--not", "HEAD"], {
      cwd: tree.cwd,
      env: checkEnv(),
      windowsHide: true,
      timeout: 3000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw Error("无法核对前置提交，请检查工作树 " + tree.branch + "。");
  }
  if (missing)
    throw Error(
      "当前工作树缺少前置提交 " +
        missing.slice(0, 8) +
        "，请先将 " +
        tree.target +
        " 同步到 " +
        tree.branch +
        " 后再继续。",
    );
}

export function planTarget(cwd: string) {
  const branch = currentRevision(cwd)?.branch;
  if (!branch || branch === "HEAD") throw Error("请先切换到有提交记录的 Git 目标分支。");
  return branch;
}

async function revision(root: string) {
  const [head, branch] = (await git(root, "rev-parse", "HEAD", "--abbrev-ref", "HEAD"))
    .trim()
    .split(/\r?\n/);
  if (!branch || branch === "HEAD") throw Error("请先切换到项目目标分支。");
  return { head, branch };
}

export async function prepareTree(
  root: string,
  existing: TaskTree | undefined,
  target: string | undefined,
  dependencies: string[],
): Promise<TaskTree> {
  const current = await revision(root).catch(() => {
    throw Error("请先确认项目是有提交记录的 Git 分支。");
  });
  if (target && current.branch !== target)
    throw Error("请切回计划目标分支 " + target + " 再派发。");
  for (const sha of dependencies)
    await git(root, "merge-base", "--is-ancestor", sha, current.head).catch(() => {
      throw Error("目标分支缺少前置任务提交，请先恢复合并结果。");
    });
  if (existing) {
    if (
      existing.phase !== "active" ||
      existing.target !== current.branch ||
      (await revision(existing.cwd)).branch !== existing.branch
    )
      throw Error("任务工作树已变化，请核对工作目录与分支。");
    return existing;
  }
  const id = randomUUID().slice(0, 12);
  const branch = "hienteam/" + id;
  const cwd = path.join(path.dirname(root), ".hienteam-worktrees", id);
  await git(root, "worktree", "add", "-q", "-b", branch, cwd, current.head).catch(() => {
    throw Error("创建任务工作树失败，请检查 Git 和项目同级目录。");
  });
  return { cwd, branch, base: current.head, target: current.branch, phase: "active" };
}

export async function recycleTree(root: string, tree: TaskTree, canRemove: () => boolean) {
  if (tree.phase !== "merged" || !tree.head) throw Error("只能回收已合并的任务工作树。");
  const [target, source, changes] = await Promise.all([
    revision(root),
    revision(tree.cwd),
    git(tree.cwd, "status", "--porcelain", "--ignored", "--untracked-files=all", "-z"),
  ]);
  if (
    changes ||
    source.head !== tree.head ||
    source.branch !== tree.branch ||
    target.branch !== tree.target
  )
    throw Error("分支已变化或目录仍有本地文件（含忽略文件），请先检查工作树。");
  await git(root, "merge-base", "--is-ancestor", tree.head, target.head).catch(() => {
    throw Error("目标分支未包含已验收版本。");
  });
  if (!canRemove()) throw Error("工作树还有活动会话或任务，暂时无法回收。");
  await git(root, "worktree", "remove", tree.cwd).catch(() => {
    throw Error("工作树未移除，请检查文件占用和 Git 状态。");
  });
}
