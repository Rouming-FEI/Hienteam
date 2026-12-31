import type { ProjectMetrics } from "./collaboration";

export const budgetLabels = {
  tokens: "Token 上限",
  minutes: "单任务执行分钟",
  failures: "单任务失败次数",
  rework: "返工 Token 占比（%）",
  concurrency: "跨项目并发上限",
};
export type Counter = keyof typeof budgetLabels;
export type BudgetRules = Partial<Record<Counter, number>> & {
  mode: "observe" | "alert" | "block";
  models?: string[];
  roles?: string[];
};
export type BudgetPolicy = {
  version: number;
  rules: BudgetRules;
  grant?: Counter[];
};
export type BudgetUsage = Record<Counter, number | null> & { concurrency: number };
export interface BudgetAlert {
  area?: string;
  code: Counter | "model" | "unavailable";
  message: string;
  blocked: boolean;
}
export type CycleMetric = NonNullable<ProjectMetrics["cycles"]>[string];
