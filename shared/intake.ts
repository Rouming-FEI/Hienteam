import type { AcceptedChange } from "./collaboration";
import type { ExecutionPlan } from "./execution-plan";
import type { Priority } from "./protocol/projects";
import type { TeamConfig } from "./teams";

export type IntakeSource =
  | { kind: "issue"; moduleId: string; issueId: string }
  | { kind: "message"; workspaceId: string; messageId: string };
export type IntakeRef = { id: string; version: string };
export type IntakeState = "open" | "parked" | "planned" | "accepted" | "closed";
export interface Demand extends IntakeRef {
  text: string;
  priority: Priority;
  state: IntakeState;
  updatedAt: number;
  parents: string[];
  sources: IntakeSource[];
  areas: string[];
}
export type StepScope = {
  paths?: string;
  owner?: string;
  criteria?: string;
  parallel?: boolean;
};
export type PlanScopes = Record<string, StepScope>;
export interface IntakeLaunch {
  items?: IntakeRef[];
  scopes?: PlanScopes;
}
export interface Workflow {
  team?: TeamConfig;
  name: string;
  requirement: string;
  plan: ExecutionPlan;
  scopes?: PlanScopes;
  automatic: boolean;
  worktrees: boolean;
}
export type WorkflowScope = "personal" | "project";
export interface SavedWorkflow extends Workflow, IntakeRef {
  scope: WorkflowScope;
}
export type IssueOrigin = Extract<IntakeSource, { kind: "issue" }>;
export type IntakeIssue = {
  mode: "open" | "blocked" | "reopen" | "restore";
  version?: string;
  text?: string;
  reason?: string;
};
export interface IntakeSnapshot {
  issues?: Record<string, IntakeIssue>;
  items: Demand[];
  scopes: Record<string, PlanScopes>;
  templates: SavedWorkflow[];
  accepted: AcceptedChange[];
}
export type IntakeOp =
  | { op: "read" }
  | {
      op: "reopenIssue";
      item: IntakeRef;
      source: IssueOrigin;
      mode: "reopen" | "restore";
      version: string;
    }
  | { op: "add"; texts: string[]; source?: IntakeSource; priority: Priority }
  | { op: "edit"; item: IntakeRef; text: string; priority: Priority }
  | { op: "state"; item: IntakeRef; state: Exclude<IntakeState, "planned"> }
  | { op: "link"; item: IntakeRef; area: string }
  | { op: "merge"; items: IntakeRef[]; text: string; priority: Priority }
  | { op: "split"; item: IntakeRef; texts: string[] }
  | { op: "save"; scope: WorkflowScope; item?: IntakeRef; value: Workflow }
  | { op: "delete"; scope: WorkflowScope; item: IntakeRef };

export const intakeLimits = { batch: 32, text: 2000, paths: 500, owner: 60, criteria: 600 };
export const demandStates: Record<IntakeState, string> = {
  open: "待规划",
  parked: "已搁置",
  planned: "已关联计划",
  accepted: "已验收",
  closed: "已关闭",
};
export const demandPriorities: Record<Priority, string> = { high: "高", normal: "普通", low: "低" };

export function intakeRef({ id, version }: IntakeRef): IntakeRef {
  return { id, version };
}

export function sourceKey(source: IntakeSource) {
  return source.kind === "issue"
    ? JSON.stringify(["issue", source.moduleId, source.issueId])
    : JSON.stringify(["message", source.workspaceId, source.messageId]);
}
