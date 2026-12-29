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
export interface ReviewEvidence {
  version: string;
  report?: string;
  canReturn: boolean;
  tree: {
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
