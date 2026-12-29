import { Icon } from "../panels/Icon";
import type { Server } from "../state/useServer";
import type { Inbox, InboxItem } from "./inbox";

const groups = [
  { id: "reply", title: "待回复", icon: "sessions" },
  { id: "decide", title: "待决策", icon: "branch" },
  { id: "review", title: "待审查", icon: "reviewed" },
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
      {groups.map(({ id, title, icon }) => {
        const items = inbox[id];
        if (!items.length) return null;
        return (
          <section key={id} className={`inbox-group inbox-${id}`} aria-label={title}>
            <h3>
              <Icon name={icon} />
              {title}
              <span>{items.length}</span>
            </h3>
            {items.map((row) => (
              <button
                type="button"
                key={row.key}
                className="inbox-item"
                disabled={snapshot !== "current"}
                onClick={() => onOpen(row)}
              >
                <span className="inbox-item-body">
                  <span className="inbox-text">{row.text}</span>
                  <span className="inbox-meta">
                    {scope === "project"
                      ? "objective" in row
                        ? `目标 · ${row.objective}`
                        : "前往会话"
                      : [
                          row.project,
                          "objective" in row && row.objective,
                          "worker" in row && row.worker,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </span>
                </span>
                <Icon name="chevron" />
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}
