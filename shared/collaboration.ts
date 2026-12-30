export const memoryCategories = ["架构", "方案", "接口", "偏好", "问题", "决策"] as const;
export interface MemoryItem {
  id: string;
  version: string;
  category: (typeof memoryCategories)[number];
  title: string;
  body: string;
  pinned: boolean;
  source: "手动" | "目标" | "决策" | "笔记";
  updatedAt: number;
}
export interface Contribution {
  sessionId?: string;
  agent: string;
  model: string;
  durationMs: number;
}
export interface TaskMetric {
  contributions?: Contribution[];
  key: string;
  title: string;
  sessionId?: string;
  agent: string;
  model: string;
  role: string;
  durationMs: number | null;
  submissions: number;
  reworks: number;
  accepted: boolean;
  state: string;
}
export interface SessionUsage {
  id: string;
  name: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;
}
export interface ResourceUsage {
  plan?: string;
  planTitle?: string;
  objectiveId?: string;
  objectiveTitle?: string;
  key?: string;
  title?: string;
  shared?: boolean;
  sessionId: string;
  agent: string;
  role: string;
  model: string;
  recovery?: boolean;
  rework?: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  durationMs: number;
  tools: number;
  retries: number;
}
export interface ProjectMetrics {
  tasks: TaskMetric[];
  usage: SessionUsage[];
  resources?: ResourceUsage[];
  historical: number;
}
export interface Checkout {
  key: string;
  cwd: string;
  branch: string;
  head: string;
  dirty: number;
  ahead: number;
  behind: number;
  files: string[];
  sessions: string[];
  tasks: string[];
  error?: string;
}
export interface AcceptedChange {
  phase?: import("./teams").TaskTree["phase"];
  key: string;
  title: string;
  head: string;
  branch: string;
  dirty: number;
  at: number;
}
export interface Patch {
  title: string;
  head: string;
  branch: string;
  diff: string;
  truncated: boolean;
}
export interface MergePreview {
  version: string;
  source: string;
  sourceHead: string;
  target: string;
  targetHead: string;
  conflicts: string[];
  canMerge: boolean;
  message: string;
  files: string[];
}
export interface ProjectEvent {
  id: number;
  at: number;
  kind:
    | "planned"
    | "paused"
    | "resumed"
    | "cancelled"
    | "revised"
    | "held"
    | "retry"
    | "reassigned"
    | "stalled"
    | "assistance"
    | "started"
    | "suspended"
    | "submitted"
    | "rework"
    | "pending"
    | "merged"
    | "done"
    | "decision"
    | "resolved"
    | "report"
    | "check"
    | "ai";
  title: string;
  detail?: string;
  area?: string;
  objectiveId?: string;
  taskId?: string;
  sessionId?: string;
  agent?: string;
}
export interface Incident {
  kind: "派发受阻" | "进度停滞" | "额度不足" | "验收异常" | "合并冲突" | "决策通知" | "协助中断";
  objectiveId: string;
  taskId?: string;
  decisionId?: string;
  title: string;
  detail: string;
  session?: string;
  canReplace?: boolean;
}
export type TaskRound = import("./review").DeliveryPreview & {
  feedback?: string;
  pending?: boolean;
};
export interface TaskHistory {
  events: ProjectEvent[];
  metrics?: TaskMetric;
  usage: ResourceUsage[];
  rounds: TaskRound[];
  patch?: Patch;
  warning?: string;
}
export interface CollaborationResult {
  threads?: import("./discussions").Discussion[];
  management?: import("./management").Management;
  task?: TaskHistory;
  incidents?: Incident[];
  models?: { id: string; label: string }[];
  timeline?: ProjectEvent[];
  items?: MemoryItem[];
  metrics?: ProjectMetrics;
  trees?: Checkout[];
  accepted?: AcceptedChange[];
  overlaps?: string[];
  patch?: Patch;
  preview?: MergePreview;
  message?: string;
}
