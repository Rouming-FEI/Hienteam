export interface SaveFailure {
  workspaceId: string;
  since: number;
  attempts: number;
  retryAt: number;
}

export interface RuntimeHealth {
  uptimeSeconds: number;
  connections: number;
  node: string;
  build: string;
  config: "loaded" | "invalid" | "restart";
  storage: { history: number; index: number; uploads: number; logs: number } | null;
  index: { mode: "worker" | "local" | "idle" | "failed"; pending: number };
  saves: { lastSuccess: number | null; pending: number; failures: SaveFailure[] };
  agents: { running: number; waiting: number; limited: number; starts: number; retries: number };
  backends: {
    name: string;
    access: "local" | "configured" | "missing" | "disabled" | "demo";
    lastErrorAt?: number;
    lastSuccessAt?: number;
  }[];
  git: { durationMs: number; skipped: number; scanned: number; deferred: number };
  logs: { events: number; writes: number; bytes: number; dropped: number; writeMs: number };
  loopP99Ms: number;
}
