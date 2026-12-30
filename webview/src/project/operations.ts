import { useCallback, useEffect, useState } from "react";
import type { CollaborationResult } from "../../../shared/collaboration";
import type { WorkProps } from "./work";
import { request } from "./usePlanDraft";

export function operation(
  projectId: string,
  op: string,
  params: object = {},
  signal?: AbortSignal,
) {
  return request<CollaborationResult>(
    "collaboration",
    { projectId, request: { op, ...params } },
    signal,
  );
}
export function useOperations(
  { project, ready, fixture }: WorkProps,
  op: string,
  params: object = {},
) {
  const [data, set] = useState<CollaborationResult>();
  const [revision, reload] = useState(0);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [notice, tell] = useState("");
  const enabled = ready && !fixture;
  const refresh = useCallback(() => reload((n) => n + 1), []);
  const payload = JSON.stringify(params);
  const id = project.id;
  useEffect(() => {
    if (!enabled) return;
    const c = new AbortController();
    operation(id, op, JSON.parse(payload) as object, c.signal)
      .then((v) => {
        if (!c.signal.aborted) {
          set(v);
          warn("");
        }
      })
      .catch((e: unknown) => {
        if (!c.signal.aborted) warn(e instanceof Error ? e.message : "读取失败，请刷新。");
      });
    return () => c.abort();
  }, [enabled, id, op, payload, revision, project.timelineVersion]);
  async function act(fn: () => Promise<{ message?: string } | void>) {
    if (!enabled || busy) return false;
    lock(true);
    warn("");
    tell("");
    try {
      const r = await fn();
      tell(r?.message || "操作已完成");
      refresh();
      return true;
    } catch (e) {
      warn(e instanceof Error ? e.message : "操作失败，请重试。");
      return false;
    } finally {
      lock(false);
    }
  }
  return {
    data,
    refresh,
    disabled: !enabled || busy,
    act,
    error,
    notice,
    loading: enabled && !data && !error,
  };
}
