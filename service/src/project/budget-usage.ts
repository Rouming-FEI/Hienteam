import {
  budgetLabels,
  type BudgetAlert,
  type BudgetPolicy,
  type BudgetUsage,
  type Counter,
} from "../../../shared/budget";
import type { ResourceUsage, TaskMetric } from "../../../shared/collaboration";

export type Measurement = ResourceUsage & { failures?: number };
export type Duration = Pick<TaskMetric, "key" | "durationMs">;

export function measure(
  rows: Measurement[],
  tasks: Duration[],
  concurrency: number,
  area?: string,
): BudgetUsage {
  let tokens = 0;
  let rework = 0;
  let elapsed: number | null = null;
  let failures: number | null = null;
  const errors = new Map<string, number>();
  for (const row of rows) {
    if (area && row.plan !== area) continue;
    const amount = row.input + row.output;
    tokens += amount;
    if (row.rework) rework += amount;
    if (row.key && row.failures !== undefined) {
      const n = (errors.get(row.key) ?? 0) + row.failures;
      errors.set(row.key, n);
      failures = Math.max(failures ?? 0, n);
    }
  }
  for (const { key, durationMs } of tasks) {
    if (durationMs === null || (area && !key.startsWith(area + "/"))) continue;
    elapsed = Math.max(elapsed ?? 0, durationMs);
  }
  return {
    tokens: tokens || null,
    minutes: elapsed === null ? null : elapsed / 60000,
    failures,
    rework: tokens ? (rework * 100) / tokens : null,
    concurrency,
  };
}

export function thresholdAlerts(policy: BudgetPolicy, usage: BudgetUsage, area?: string) {
  const alerts: BudgetAlert[] = [];
  const { rules, grant } = policy;
  if (rules.mode === "observe") return alerts;
  for (const code of Object.keys(budgetLabels) as Counter[]) {
    const value = usage[code];
    const limit = rules[code];
    if (!limit || value === null || value < limit || grant?.includes(code)) continue;
    const label = budgetLabels[code];
    alerts.push({
      code,
      area,
      blocked: rules.mode === "block",
      message:
        `${label}已达 ${Number(value.toFixed(2))} / ${limit}。` +
        (code === "concurrency" ? "名额释放后自动恢复。" : "请核对用量或调整阈值。"),
    });
  }
  return alerts;
}

export function restrictedModel(
  policy: BudgetPolicy,
  role: string,
  models: string[],
  area?: string,
): BudgetAlert | undefined {
  const { rules } = policy;
  if (rules.mode === "observe" || rules.roles?.includes(role)) return;
  const model = models.find((m) => rules.models?.includes(m));
  if (!model) return;
  return {
    code: "model",
    area,
    blocked: rules.mode === "block",
    message: `${role || "未指定角色"}使用受限模型 ${model}，请改派或调整角色许可。`,
  };
}
