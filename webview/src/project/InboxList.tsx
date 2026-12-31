import { useState } from "react";
import { InlineMd } from "../chat/markdown";
import { useWorkTime } from "./work";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import type { Server } from "../state/useServer";
import { priorityOrder, type Inbox, type InboxItem } from "./inbox";

const groups = [
  { id: "alert", title: "执行异常" },
  { id: "merge", title: "待合并" },
  { id: "reply", title: "待回复" },
  { id: "decide", title: "待决策" },
  { id: "review", title: "待审查" },
] as const;

export function InboxList({
  inbox,
  snapshot,
  onOpen,
  scope,
}: {
  inbox: Inbox;
  snapshot: Server["snapshot"];
  onOpen: (row: InboxItem) => void;
  scope?: "project" | "all";
}) {
  const now = useWorkTime();
  const [selected, select] = useState("");
  const available = groups.filter(({ id }) => inbox[id].length);
  const filter = available.some(({ id }) => id === selected) ? selected : "";
  const rows = available
    .filter(({ id }) => !filter || id === filter)
    .flatMap(({ id, title }) => inbox[id].map((row) => ({ id, title, row })))
    .sort(
      (a, b) => Number(b.id === "alert") - Number(a.id === "alert") || priorityOrder(a.row, b.row),
    );
  return (
    <div className="inbox-list">
      {snapshot === "loading" && <p role="status">正在加载待办…</p>}
      {snapshot === "stale" && !scope && (
        <p className="inbox-warning" role="status">
          正在重新连接，当前显示上次同步的待办
        </p>
      )}
      {inbox.unreadable > 0 && (
        <p className="inbox-warning" role="status">
          {inbox.unreadable} 个目标读取失败
        </p>
      )}
      {snapshot === "current" && !inbox.count && !inbox.unreadable && <p role="status">暂无待办</p>}
      {scope === "all" && available.length > 1 && (
        <div className="inbox-filters">
          <button aria-pressed={!filter} onClick={() => select("")}>
            全部 {inbox.count}
          </button>
          {available.map(({ id, title }) => (
            <button key={id} aria-pressed={filter === id} onClick={() => select(id)}>
              {title} {inbox[id].length}
            </button>
          ))}
        </div>
      )}
      {rows.map(({ id, title, row }) => (
        <section className={`inbox-group inbox-${id}`} key={row.key}>
          <button
            type="button"
            className="inbox-item"
            disabled={snapshot !== "current"}
            onClick={() => onOpen(row)}
          >
            <span className="inbox-item-body">
              <span className="inbox-text">{row.text}</span>
              <span className="inbox-meta">
                <strong>{title}</strong>
                {[
                  scope !== "project" && row.project,
                  "objective" in row &&
                    (scope === "project" ? `目标 · ${row.objective}` : row.objective),
                  "worker" in row && row.worker,
                  row.priority === 1 && "高优先级",
                  row.impact && `影响下游 ${row.impact} 项`,
                  row.updatedAt &&
                    `${id === "reply" ? "提问" : "更新"}于 ${formatRelative(row.updatedAt, now)}`,
                ]
                  .filter(Boolean)
                  .map((part, i) => (
                    <span key={i}> · {part}</span>
                  ))}
              </span>
              {row.detail && (
                <span className="inbox-reason">
                  {id === "reply" ? <InlineMd>{row.detail}</InlineMd> : row.detail}
                </span>
              )}
            </span>
            <Icon name="chevron" />
          </button>
        </section>
      ))}
    </div>
  );
}
