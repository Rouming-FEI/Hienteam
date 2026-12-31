import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { checkEnv, git } from "../repo/review";
import type { Objective } from "./objectives";
import type { ProjectTeam } from "../../../shared/teams";
import type { ReleaseReceipt, ReleaseStatus } from "../../../shared/release";

export interface ReleaseCheck {
  name: string;
  command: string[];
  timeout_seconds: number;
  missing?: boolean;
}

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const schema = z.object({
  schema: z.literal(1),
  area: z.string(),
  id: z.string().uuid(),
  fingerprint: z.string(),
  configVersion: z.number(),
  branch: z.string().optional(),
  head: z.string().optional(),
  state: z.enum(["running", "failed", "verified", "delivered", "interrupted", "stale"]),
  startedAt: z.number(),
  completedAt: z.number().optional(),
  deliveredAt: z.number().optional(),
  manual: z.boolean(),
  results: z.array(
    z.object({
      id: z.string(),
      checkId: z.string(),
      name: z.string(),
      command: z.string(),
      startedAt: z.number(),
      state: z.enum(["running", "passed", "failed", "timeout", "cancelled", "interrupted"]),
      output: z.string(),
      exitCode: z.number().nullable(),
      durationMs: z.number(),
      stale: z.boolean(),
      head: z.string(),
      fingerprint: z.string(),
    }),
  ),
});

export function readReceipt(file: string, area: string): ReleaseReceipt | undefined {
  if (!fs.existsSync(file)) return;
  const receipt = schema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (receipt.area !== area) throw Error("交付记录与计划不匹配。");
  return receipt;
}

export type Checkout = { branch?: string; head?: string; reason?: string } | undefined;
const statusArgs = [
  "status",
  "--porcelain=v2",
  "--branch",
  "--no-renames",
  "--ignore-submodules=none",
  "--untracked-files=normal",
  "-z",
];

function parseCheckout(status: string): Checkout {
  let branch = "",
    head = "",
    dirty = false;
  for (const line of status.split("\0")) {
    if (line.startsWith("# branch.oid ")) head = line.slice(13);
    else if (line.startsWith("# branch.head ")) branch = line.slice(14);
    else if (line && !line.startsWith("# ")) dirty = true;
  }
  if (branch === "(detached)" || head === "(initial)" || !branch || !head)
    return { reason: "请先切换到有提交记录的本地目标分支。" };
  return { branch, head, reason: dirty ? "目标工作树有未提交改动，请先处理后刷新。" : undefined };
}

export async function checkout(root: string): Promise<Checkout> {
  if (!fs.existsSync(path.join(root, ".git"))) {
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory())
      return { reason: "项目目录不可用，请检查项目路径。" };
    return;
  }
  return parseCheckout(await git(root, ...statusArgs).catch(() => ""));
}

export function checkoutNow(root: string): Checkout {
  try {
    return parseCheckout(
      execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...statusArgs], {
        cwd: root,
        timeout: 3000,
        windowsHide: true,
        encoding: "utf8",
        env: checkEnv(),
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    throw Error("无法核对返工来源版本，请检查目标分支。");
  }
}

export function releaseScope(
  area: string,
  team: ProjectTeam,
  objectives: Map<string, Objective>,
  accepted: Map<string, { receipt?: string; head?: string }>,
  checks: ReleaseCheck[],
  current: Checkout,
  receipt: ReleaseReceipt | undefined,
) {
  const run = team.runs[area];
  const code = run.code?.length ?? 0;
  const shared = run.code === undefined;
  const branch = shared || code > 0 ? (run.target ?? current?.branch) : undefined;
  const head = branch && current?.branch === branch ? current.head : undefined;
  const configVersion = team.quality?.version ?? 0;
  const heads: string[] = [];
  const scope: unknown[] = [
    area,
    run.title,
    run.requirement,
    run.revision,
    run.state,
    run.automatic,
    run.code,
    team.paused,
    branch,
    head,
    configVersion,
    checks.map((c) => [c.name, c.command, c.timeout_seconds, !!c.missing]),
  ];
  let total = 0,
    approved = 0,
    merged = 0,
    pending = false,
    incomplete = false;
  for (const [id, role] of Object.entries(run.roles)) {
    const o = objectives.get(id);
    if (!o || o.area !== area || o.status === "dropped" || !o.tasks.length) {
      incomplete = true;
      continue;
    }
    scope.push([
      id,
      role,
      o.updatedAt,
      o.title,
      o.goal,
      o.status,
      o.dependsOn,
      o.decisions.map((d) => [d.id, d.question, d.outcome]),
    ]);
    if (o.status !== "done" || o.decisions.some((d) => !d.outcome)) incomplete = true;
    for (const task of o.tasks) {
      if (task.state === "dropped") continue;
      total++;
      const key = id + "/" + task.id;
      const tree = team.trees?.[key];
      const integrated = tree?.phase === "merged" || tree?.phase === "recycled";
      const approval = accepted.get(key);
      if (approval) approved++;
      if (shared && approval?.head) heads.push(approval.head);
      if (tree?.phase === "pending") pending = true;
      if (task.state !== "done") incomplete = true;
      if (
        task.id === "t1" &&
        run.code?.includes(id) &&
        integrated &&
        tree.head &&
        tree.target === branch &&
        approval
      ) {
        merged++;
        heads.push(tree.head);
      }
      scope.push([
        key,
        task.state,
        task.text,
        approval?.receipt,
        shared ? approval?.head : tree?.head,
        integrated ? "merged" : tree?.phase,
      ]);
    }
  }
  const repo = shared ? !!current || !!receipt?.head || heads.length > 0 : code > 0;
  const queue = repo ? checks : [];
  let reason: string | undefined;
  if (run.state === "cancelled") reason = "计划已取消。";
  else if (run.state || team.paused) reason = "项目或计划已暂停，请先恢复。";
  else if (pending) reason = "请先将已验收的代码合入目标分支。";
  else if (!total || incomplete || merged !== code) reason = "请先完成全部任务、决策和合并。";
  else if (repo && !current) reason = "项目 Git 工作树不可用，请检查目标分支。";
  else if (repo && current?.reason) reason = current.reason;
  else if (repo && !head) reason = `请切回目标分支 ${branch ?? ""}。`;
  else if (queue.some((c) => c.missing)) reason = "项目脚本已变化，请核对测试验收配置。";
  const fingerprint = digest(scope);
  const status: ReleaseStatus = {
    area,
    title: run.title || area,
    state: pending ? "pending" : incomplete || !total || merged !== code ? "working" : "unverified",
    version: fingerprint,
    branch,
    head,
    configVersion,
    approved,
    merged,
    total,
    code,
    checks: queue.map((c) => c.name),
    canVerify: !reason && queue.length > 0,
    canDeliver: !reason && !queue.length,
    reason,
  };
  return { status, fingerprint, heads, queue };
}

export function attachReceipt(status: ReleaseStatus, receipt: ReleaseReceipt) {
  status.receipt = receipt;
  status.state = receipt.state;
  status.version = digest([status.version, receipt.id, receipt.state, receipt.deliveredAt]);
  if (receipt.state === "delivered" || receipt.state === "running") {
    status.canDeliver = false;
    status.canVerify = false;
  }
  if (receipt.state === "verified") status.canDeliver = !status.reason;
  if (receipt.state === "stale")
    status.reason ??= "计划、目标分支、提交或检查配置已变化，请重新核对。";
}
