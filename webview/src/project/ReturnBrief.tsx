import { useEffect, useState } from "react";
import type { Project } from "../state/useServer";
import type { CollaborationResult } from "../../../shared/collaboration";
import { request } from "./usePlanDraft";
import { counts } from "./digest";
import type { Inbox } from "./inbox";

interface Change {
  total: number;
  stats: ReturnType<typeof counts>;
  truncated: boolean;
  paused: number;
}
export function ReturnBrief({
  projects,
  inbox,
  open,
}: {
  projects: Project[];
  inbox: Inbox;
  open: (pid: string) => void;
}) {
  const [state, update] = useState<Map<string, Change | null>>();
  const [attempt, retry] = useState(0);
  const versions = JSON.stringify(
    projects.filter((p) => p.timelineVersion).map((p) => [p.id, p.timelineVersion]),
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const ids = (JSON.parse(versions) as [string, number][]).map(([id]) => id);
    const result = new Map<string, Change | null>();
    async function load() {
      while (ids.length && !signal.aborted) {
        const projectId = ids.pop()!;
        try {
          const { timeline, confirmed = 0 } = await request<CollaborationResult>(
            "collaboration",
            { projectId, request: { op: "timeline" } },
            signal,
          );
          if (!timeline) throw Error("动态不可用");
          const delta = timeline.filter((e) => e.id > confirmed);
          if (delta.length)
            result.set(projectId, {
              total: delta.length,
              stats: counts(delta),
              truncated: delta.at(-1)!.id > confirmed + 1,
              paused: delta.filter((e) => e.kind === "paused" || e.kind === "held").length,
            });
        } catch {
          if (!signal.aborted) result.set(projectId, null);
        }
      }
    }
    void Promise.all([load(), load()]).then(() => {
      if (!signal.aborted) update(result);
    });
    return () => controller.abort();
  }, [versions, attempt]);
  if (!state?.size) return null;
  const releases = inbox.merge.reduce((n, item) => n + (item.impact ?? 0), 0);
  return (
    <details className="return-brief">
      <summary>离开期间 · {state.size} 个项目有更新或待核对</summary>
      <p>
        当前 {inbox.alert.length} 项异常 · {inbox.merge.length} 项待合并
        {releases ? ` · 涉及 ${releases} 项下游依赖` : ""}
      </p>
      {projects.map((p) => {
        const change = state.get(p.id);
        if (change === undefined) return null;
        if (!change)
          return (
            <p key={p.id}>
              {p.name} · 动态读取失败{" "}
              <button className="work-link" onClick={() => retry((n) => n + 1)}>
                重试
              </button>
            </p>
          );
        return (
          <button key={p.id} className="home-expand" onClick={() => open(p.id)}>
            <strong>{p.name}</strong>
            <span>
              {change.truncated ? "最近 " : ""}
              {change.total} 条 · 完成任务 {change.stats.完成任务} · 返工 {change.stats.返工} ·
              暂停或受阻 {change.paused}
            </span>
          </button>
        );
      })}
      <small>打开项目动态核对后确认交接，未确认的记录仍会保留在摘要中。</small>
    </details>
  );
}
