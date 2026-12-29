import * as path from "node:path";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { git, snapshot } from "./review";
import { gitStatus } from "./git";
import type { Receipt } from "../project/activity";
import type { Workspace } from "../workspace/workspace";
import type { Objective } from "../project/objectives";
import type { Checkout, MergePreview } from "../../../shared/collaboration";

const split = (s: string) => s.split("\0").filter(Boolean);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
async function roots(root: string) {
  const list = await git(root, "worktree", "list", "--porcelain", "-z");
  return list
    .split("\0\0")
    .filter((entry) => entry.startsWith("worktree ") && !entry.includes("\0bare\0"))
    .map((entry) => {
      const cwd = path.normalize(entry.split("\0")[0].slice(9));
      return { cwd, key: "tree:" + digest(cwd) };
    });
}
export async function overview(root: string, workers: Workspace[], objectives: Objective[]) {
  const dirs = await roots(root).catch(() => []);
  const trees: Checkout[] = [];
  for (const dir of dirs) {
    const linked = workers.filter((w) => path.relative(dir.cwd, w.cwd) === "");
    const ids = new Set(linked.map((w) => w.id));
    const tasks = objectives.flatMap((o) =>
      o.tasks
        .filter((t) => t.session && ids.has(t.session) && t.state !== "dropped")
        .map((t) => t.text),
    );
    const base = { ...dir, sessions: linked.map((w) => w.name), tasks };
    try {
      const status = await gitStatus(dir.cwd);
      if (!status) throw Error();
      const head = (await git(dir.cwd, "rev-parse", "HEAD")).trim();
      const ref =
        path.relative(dir.cwd, root) === ""
          ? head
          : (await git(root, "merge-base", "HEAD", head)).trim();
      const [tracked, others] = await Promise.all([
        git(
          dir.cwd,
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--name-only",
          "--no-renames",
          "-z",
          ref,
          "--",
        ),
        git(dir.cwd, "ls-files", "--others", "--exclude-standard", "-z"),
      ]);
      trees.push({
        ...base,
        ...status,
        branch: status.branch ?? "HEAD",
        head,
        files: [...new Set([...split(tracked), ...split(others)])],
      });
    } catch {
      trees.push({
        ...base,
        branch: "未知",
        head: "",
        dirty: 0,
        ahead: 0,
        behind: 0,
        files: [],
        error: "工作树不可读或没有提交",
      });
    }
  }
  const counts = new Map<string, number>();
  for (const t of trees) for (const file of t.files) counts.set(file, (counts.get(file) ?? 0) + 1);
  const overlaps = [...counts].filter(([, count]) => count > 1).map(([name]) => name);
  return { trees, overlaps };
}
export async function livePatch(root: string, key: string) {
  const dir = (await roots(root)).find((t) => t.key === key);
  if (!dir) throw Error("工作树已移除，请刷新。");
  const tree = await snapshot(root, dir.cwd);
  return {
    title: tree.branch,
    head: tree.head,
    branch: tree.branch,
    diff: tree.diff,
    truncated: tree.truncated,
  };
}

export async function previewMerge(root: string, receipt: Receipt): Promise<MergePreview> {
  const { tree } = receipt;
  const [target, source] = await Promise.all([snapshot(root, root), snapshot(root, tree.cwd)]);
  if (receipt.target && receipt.target !== target.branch)
    throw Error("请先切回计划目标分支 " + receipt.target + "。");
  if (path.relative(target.cwd, source.cwd) === "")
    throw Error("该任务在项目主工作树内完成，无需合并。");
  if (tree.head !== source.head || source.branch !== tree.branch)
    throw Error("来源分支或提交已变化，请重新验收。");
  const files = split(
    await git(
      root,
      "diff",
      "--name-only",
      "-z",
      "--no-ext-diff",
      "--no-textconv",
      source.base,
      source.head,
      "--",
    ),
  );
  const version = digest(
    JSON.stringify([
      receipt.key,
      receipt.at,
      source.fingerprint,
      target.fingerprint,
      target.branch,
    ]),
  );
  let message = "",
    conflicts: string[] = [];
  if (source.head === source.base && receipt.phase !== "pending") message = "项目已包含此提交。";
  else if (tree.dirty) message = "验收时有未提交改动，请先提交并重新验收。";
  else if (source.dirty || target.dirty) message = "请先处理来源或目标工作树中的未提交改动。";
  else if (target.branch === "HEAD") message = "目标工作树尚未切换到分支。";
  else {
    try {
      await git(
        root,
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        target.head,
        source.head,
      );
    } catch (err) {
      const result = err as { code?: number; stdout?: string };
      if (result.code !== 1 || !result.stdout)
        throw Error("Git 无法完成冲突预览，请检查仓库状态和 Git 版本。");
      conflicts = split(result.stdout).slice(1);
      message = "存在合并冲突，请先在来源分支处理。";
    }
  }
  return {
    version,
    canMerge: !message,
    message:
      message ||
      (source.head === source.base ? "目标已包含该提交，确认后同步交付状态。" : "未发现合并冲突。"),
    files,
    conflicts,
    source: source.branch,
    sourceHead: source.head,
    target: target.branch,
    targetHead: target.head,
  };
}
const merging = new Set<string>();
export async function mergeReviewed(
  root: string,
  receipt: Receipt,
  version: string,
  stillAccepted: () => boolean,
) {
  const cwd = await fs.realpath(root);
  if (merging.has(cwd)) throw Error("此仓库已有合并正在执行。");
  merging.add(cwd);
  try {
    const preview = await previewMerge(root, receipt);
    if (!preview.canMerge) throw Error(preview.message);
    if (preview.version !== version || !stillAccepted())
      throw Error("分支或验收记录已更新，请重新预览。");
    try {
      await git(root, "merge", "--no-edit", "--no-autostash", "--ff", preview.sourceHead);
      // A successful Git command can leave a non-fast-forward merge uncommitted.
      const branch = (await git(root, "symbolic-ref", "--short", "HEAD")).trim();
      if (branch !== preview.target) throw Error("Target branch changed");
      await git(root, "merge-base", "--is-ancestor", preview.sourceHead, "HEAD");
    } catch {
      throw Error("本地合并未完成，请检查 Git 身份、分支及工作树状态。");
    }
    return "已将 " + preview.source + " 合入本地 " + preview.target + "。";
  } finally {
    merging.delete(cwd);
  }
}
