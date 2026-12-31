import type { CheckResult } from "./review";

export const releaseLabels = {
  working: "待完成任务",
  pending: "有任务待本地合并",
  unverified: "尚未整体验证",
  running: "整体验证中",
  failed: "整体验证失败",
  interrupted: "整体验证中断",
  stale: "交付记录已过期",
  verified: "已验证，待确认交付",
  delivered: "已确认交付",
};

export interface ReleaseReceipt {
  schema: 1;
  area: string;
  id: string;
  fingerprint: string;
  configVersion: number;
  branch?: string;
  head?: string;
  state: Exclude<keyof typeof releaseLabels, "working" | "pending" | "unverified">;
  startedAt: number;
  completedAt?: number;
  deliveredAt?: number;
  manual: boolean;
  results: CheckResult[];
}

export interface ReleaseStatus {
  area: string;
  title: string;
  state: keyof typeof releaseLabels;
  version: string;
  branch?: string;
  head?: string;
  reason?: string;
  approved: number;
  merged: number;
  total: number;
  code: number;
  configVersion: number;
  checks: string[];
  canVerify: boolean;
  canDeliver: boolean;
  receipt?: ReleaseReceipt;
}

export function releaseSummary(s: ReleaseStatus) {
  const r = s.receipt;
  const lines = [
    `${s.title}（${s.area}）：${releaseLabels[s.state]}`,
    `任务验收 ${s.approved}/${s.total}` + (s.code ? `，本地合并 ${s.merged}/${s.code}` : ""),
  ];
  if (s.branch) lines.push(`目标：${s.branch} ${s.head ?? ""}`);
  lines.push(`检查配置 v${s.configVersion}：${s.checks.join("、") || "无需运行项目检查"}`);
  if (s.reason) lines.push(s.reason);
  if (r) {
    if (s.state === "stale")
      lines.push(`原记录：${r.branch ?? "非代码计划"} ${r.head ?? ""}，配置 v${r.configVersion}`);
    for (const check of r.results) {
      const label = check.stale
        ? "已过期"
        : check.state === "passed"
          ? "通过"
          : check.state === "running"
            ? "运行中"
            : "未通过";
      lines.push(
        `${check.name}：${label}` + (check.exitCode != null ? `，退出码 ${check.exitCode}` : ""),
      );
    }
    if (r.deliveredAt)
      lines.push(
        `${r.manual ? "手动确认（未运行整体验证）" : "验证后确认"}：${new Date(r.deliveredAt).toLocaleString("zh-CN")}`,
      );
  }
  return lines.join("\n");
}
