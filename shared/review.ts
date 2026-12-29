export interface DecisionRecipient {
  role: "lead" | "worker";
  name: string;
  sessionId?: string;
  tasks?: string[];
  state: "sent" | "queued" | "failed" | "unknown";
  reason?: string;
  retryToken?: string;
}
export interface DecisionReceipt {
  action: "decide" | "decisionReceipt" | "retryDecision";
  notified: number;
  missed: number;
  recipients: DecisionRecipient[];
  warning?: string;
}

export type ReviewCheckState =
  "running" | "passed" | "failed" | "cancelled" | "timeout" | "interrupted";
export interface CheckResult {
  id: string;
  checkId: string;
  name: string;
  command: string;
  head: string;
  fingerprint: string;
  startedAt: number;
  state: ReviewCheckState;
  exitCode: number | null;
  output: string;
  durationMs: number;
  stale: boolean;
}
export type AcceptanceMode = "manual" | "supervised" | "autonomous";
export interface ProjectCheck {
  source: string;
  name: string;
  timeout: number;
  automatic: boolean;
}
export interface QualitySettings {
  version: number;
  mode: AcceptanceMode;
  checks: ProjectCheck[];
  critical: string[];
}
export interface CheckTrial {
  id: string;
  source: string;
  state: ReviewCheckState;
  output: string;
  durationMs: number;
  exitCode: number | null;
}
export interface CheckCatalog {
  sources: { id: string; command: string; description: string }[];
  fixed: string[];
  trial?: CheckTrial;
  warning?: string;
}
export interface DeliveryInfo {
  url?: string;
  before?: string;
  after?: string;
  criteria: { text: string; passed: boolean }[];
  issues: string[];
}
export interface DeliveryPreview {
  delivery?: DeliveryInfo;
  report?: string;
  automatic: boolean;
  at: number;
  results: CheckResult[];
  ai?: ReviewProgress["ai"];
}
export interface ReviewGate {
  mode: AcceptanceMode;
  reason?: string;
  final?: {
    title: string;
    requirement: string;
    steps: {
      text: string;
      state: string;
      receipt?: string;
      report?: string;
      objectiveId: string;
      taskId: string;
    }[];
  };
}
export interface ReviewPolicy {
  enabled: boolean;
  reviewer: string;
  maxReworks: number;
}
export const defaultReview: ReviewPolicy = {
  enabled: false,
  reviewer: "代码审查员",
  maxReworks: 1,
};
export interface ReviewProgress {
  attempt: string;
  phase: "queued" | "testing" | "reviewing" | "waiting" | "ready" | "manual" | "returned";
  message: string;
  maxReworks: number;
  history: { at: number; feedback: string }[];
  ai?: { verdict: "pass" | "changes"; summary: string; issues: string[]; reviewer: string };
  fingerprint?: string;
}
export function isReviewRunning(progress?: ReviewProgress) {
  return !!progress && ["queued", "testing", "reviewing", "waiting"].includes(progress.phase);
}

export interface ReviewEvidence {
  delivery?: DeliveryInfo;
  gate?: ReviewGate;
  pendingMerge?: boolean;
  managed?: boolean;
  automation?: ReviewProgress;
  automationEnabled?: boolean;
  version: string;
  report?: string;
  canReturn: boolean;
  tree: {
    dirty?: number;
    cwd: string;
    head: string;
    branch: string;
    base: string;
    fingerprint: string;
    diff: string;
    truncated: boolean;
  } | null;
  checks: { id: string; name: string; command: string; automatic?: boolean }[];
  check?: CheckResult;
  results?: CheckResult[];
  allPassed?: boolean;
  stale: boolean;
}
