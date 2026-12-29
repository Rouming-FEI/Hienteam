import { useEffect, useRef, useState } from "react";
import type { ProjectEvent, CollaborationResult } from "../../../shared/collaboration";
import { request } from "./usePlanDraft";
import type { WorkProps } from "./work";

function cursorFor(key: string) {
  try {
    const value = localStorage.getItem(key);
    return value !== null && Number.isSafeInteger(+value) && +value >= 0 ? +value : null;
  } catch {
    return null;
  }
}

export function useTimeline({ project, ready, fixture }: WorkProps) {
  const { id: projectId, timelineVersion: version } = project;
  const key = "projectTimeline:" + projectId;
  const [cursor, setCursor] = useState(() => cursorFor(key));
  const [through, setThrough] = useState<number | null>(ready ? (version ?? 0) : null);
  if (through === null && ready) setThrough(version ?? 0);
  const [events, setEvents] = useState<ProjectEvent[]>([]);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const seen = useRef<number | null>(null);
  const enabled = ready && !fixture;
  useEffect(() => {
    if (!enabled || !version) return;
    const controller = new AbortController();
    const { signal } = controller;
    request<CollaborationResult>(
      "collaboration",
      { projectId, request: { op: "timeline" } },
      signal,
    )
      .then((result) => {
        if (signal.aborted) return;
        if (!result.timeline) throw Error("没有项目动态");
        setEvents(result.timeline);
        fail(false);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [projectId, version, enabled, attempt]);
  const latest = events[0]?.id ?? 0;
  const loaded = enabled && !failed && latest >= (version ?? 0);
  useEffect(() => {
    if (loaded && document.visibilityState !== "hidden") seen.current = latest;
    const visible = () => {
      if (document.visibilityState === "hidden") return;
      setCursor(cursorFor(key));
      setThrough(ready ? (version ?? 0) : null);
      if (loaded) seen.current = latest;
    };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [loaded, latest, key, ready, version]);
  useEffect(() => {
    const leave = () => {
      const id = seen.current;
      if (id === null) return;
      try {
        if (id > (cursorFor(key) ?? -1)) localStorage.setItem(key, String(id));
      } catch {
        /* Local history is optional. */
      }
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") leave();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      leave();
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [key]);
  return {
    events,
    cursor,
    through: through ?? 0,
    loaded,
    failed,
    reload: () => {
      fail(false);
      retry((n) => n + 1);
    },
  };
}
export type HistoryData = ReturnType<typeof useTimeline>;
