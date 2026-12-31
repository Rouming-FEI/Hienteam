import { useEffect, useState } from "react";
import type { ProjectEvent, CollaborationResult } from "../../../shared/collaboration";
import { request } from "./usePlanDraft";
import type { WorkProps } from "./work";

export function useTimeline({ project, ready, fixture }: WorkProps) {
  const { id: projectId, timelineVersion: version = 0 } = project;
  const [cursor, setCursor] = useState(0);
  const [through, setThrough] = useState(ready ? version : 0);
  const [events, setEvents] = useState<ProjectEvent[]>([]);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [saving, save] = useState(false);
  const [notice, report] = useState("");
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
        const confirmed = result.confirmed ?? 0;
        setEvents(result.timeline);
        setCursor((old) => Math.max(old, confirmed));
        setThrough((old) => old || version);
        fail(false);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [projectId, version, enabled, attempt]);
  const latest = events[0]?.id ?? 0;
  const loaded = enabled && !failed && latest >= version;
  const boundary = through || latest;
  async function confirm() {
    if (saving || !enabled || !boundary || boundary <= cursor || latest < boundary) return;
    save(true);
    report("");
    try {
      const result = await request<{ confirmed: number }>("operator", {
        projectId,
        request: { op: "confirm", through: boundary },
      });
      setCursor((old) => Math.max(old, result.confirmed));
      setThrough(latest > boundary ? latest : 0);
      report("已确认本次交接");
    } catch (e) {
      report(e instanceof Error ? e.message : "未能确认交接，请重试。");
    } finally {
      save(false);
    }
  }
  return {
    events,
    cursor,
    through: boundary,
    loaded,
    failed,
    saving,
    notice,
    confirm,
    reload: () => {
      fail(false);
      retry((n) => n + 1);
    },
  };
}
export type HistoryData = ReturnType<typeof useTimeline>;
