import type { BudgetAlert, BudgetPolicy, BudgetUsage } from "./budget";

export type ToolScope = "standard" | "read" | "isolated";
export interface WorkerRole {
  name: string;
  model: string;
  effort: string;
  prompt: string;
  tools: ToolScope;
}
export interface CoordinationPolicy {
  enabled: boolean;
  retries: number;
  reassign: boolean;
  fallbackModel: string;
  stallMinutes: number;
}
export const defaultCoordination: CoordinationPolicy = {
  enabled: false,
  retries: 1,
  reassign: true,
  fallbackModel: "",
  stallMinutes: 30,
};
export interface Recovery {
  session: string;
  previous?: string;
  retries: number;
  message: string;
  handoff?: string;
  requested?: string;
  requestTurn?: string;
  warnedAt?: number;
  at: number;
}
export interface Assistance {
  session: string;
  helper: string;
  role: string;
  question: string;
  state: "working" | "answered" | "failed";
  answer?: string;
  at: number;
}
export interface TeamConfig {
  coordination?: CoordinationPolicy;
  worktrees?: boolean;
  review?: import("./review").ReviewPolicy;
  name: string;
  concurrency: number;
  roles: WorkerRole[];
}
export interface PlanRun {
  reworkOf?: string;
  introduced?: Record<string, number>;
  title?: string;
  requirement?: string;
  state?: "paused" | "cancelled";
  revision?: number;
  next?: number;
  code?: string[];
  target?: string;
  automatic: boolean;
  roles: Record<string, string>;
  profiles: WorkerRole[];
  held: Record<string, string>;
  starts?: Record<string, { at: number; count: number; updatedAt: number }>;
}
export interface TaskTree {
  cwd: string;
  branch: string;
  base: string;
  target: string;
  phase: "active" | "pending" | "merged" | "recycled";
  head?: string;
}
export interface ProjectTeam {
  budgets?: Record<string, BudgetPolicy>;
  budgetAlerts?: BudgetAlert[];
  budgetUsage?: Record<string, BudgetUsage>;
  recovery?: Record<string, Recovery>;
  assistance?: Record<string, Assistance>;
  quality?: import("./review").QualitySettings;
  trees?: Record<string, TaskTree>;
  reviews?: Record<string, import("./review").ReviewProgress>;
  config: TeamConfig;
  paused: boolean;
  runs: Record<string, PlanRun>;
  workers: Record<string, WorkerRole>;
}

export function dispatchedCount(
  team: ProjectTeam,
  objectives: Iterable<{
    id: string;
    area: string;
    archived?: boolean;
    tasks: { id: string; state: string }[];
  }>,
) {
  let count = Object.values(team.assistance ?? {}).filter((a) => a.state === "working").length;
  for (const o of objectives) {
    const run = team.runs[o.area];
    if (
      !o.archived &&
      run?.automatic &&
      run.roles[o.id] &&
      o.tasks.some((t) => t.id === "t1" && t.state === "doing")
    )
      count++;
  }
  return count;
}

export const roleTools = { standard: "项目协作", read: "只读看板", isolated: "仅当前任务" };
export function role(name: string, prompt = "", tools: ToolScope = "standard"): WorkerRole {
  return { name, model: "", effort: "", prompt, tools };
}
const design = role("架构师", "明确用户流程、模块边界、接口与验收条件。");
const tests = role("测试工程师", "验证验收条件，补充自动化用例，汇报复现步骤与测试结果。", "read");
const reviewer = role("代码审查员", "检查实现和回归风险，列出可复现的问题与证据。", "read");
export const builtInTeams: TeamConfig[] = [
  {
    name: "Web 开发团队",
    concurrency: 2,
    roles: [
      design,
      role("前端开发", "实现页面交互、响应式布局和界面测试。"),
      role("后端开发", "实现服务接口和数据存取，验证请求与响应。"),
      role("全栈开发", "完成端到端功能、联调并验证关键用户路径。"),
      tests,
      reviewer,
    ],
  },
  {
    name: "UE 游戏开发团队",
    concurrency: 2,
    roles: [
      design,
      role("玩法开发", "实现玩法与网络同步，检查权威端和客户端行为。"),
      role("引擎开发", "按项目引擎版本实现模块，验证编译目标和运行性能。"),
      role("UI 开发", "实现游戏界面与输入反馈，检查分辨率和缩放。"),
      tests,
      reviewer,
    ],
  },
  {
    name: "代码重构团队",
    concurrency: 1,
    roles: [design, role("开发", "分步重构并保持现有行为和对外接口。"), tests, reviewer],
  },
];
export function resolveRole(config: Pick<TeamConfig, "roles">, name: string): WorkerRole {
  return config.roles.find((r) => r.name === name) ?? role(name);
}
