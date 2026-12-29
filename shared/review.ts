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
  checks: { id: string; name: string; command: string }[];
  check?: CheckResult;
  results?: CheckResult[];
  allPassed?: boolean;
  stale: boolean;
}
