import { useEffect, useRef } from "react";
import type { HistorySearch } from "../shell/useHistorySearch";
import type { WorkspaceDirectory } from "./groups";
import type { SidebarProps } from "./Sidebar";

function dateValue(timestamp: number | undefined) {
  if (timestamp == null) return "";
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function localMidnight(value: string, nextDay = false) {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00`);
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export function HistoryFilters({
  search,
  directory,
}: {
  search: HistorySearch;
  directory: WorkspaceDirectory;
}) {
  const { filters, setFilters } = search;
  const { projectId, workspaceId, kind, since, until } = filters ?? {};
  const options = directory.groups.flatMap((group) =>
    projectId && projectId !== group.project?.id ? [] : [...group.workspaces, ...group.archived],
  );
  if (!projectId) options.push(...directory.archived);
  return (
    <details className="search-filters">
      <summary>
        筛选条件{filters ? `（${Object.values(filters).filter((v) => v != null).length}）` : ""}
      </summary>
      <label>
        项目
        <select
          aria-label="搜索项目"
          value={projectId ?? ""}
          onChange={(e) =>
            setFilters({
              ...filters,
              projectId: e.target.value || undefined,
              workspaceId: undefined,
            })
          }
        >
          <option value="">全部项目</option>
          {[...directory.projects.values()].map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        会话
        <select
          aria-label="搜索会话"
          value={workspaceId ?? ""}
          onChange={(e) => setFilters({ ...filters, workspaceId: e.target.value || undefined })}
        >
          <option value="">全部会话</option>
          {options.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
              {w.archivedAt != null && "（已归档）"}
            </option>
          ))}
        </select>
      </label>
      <label>
        类型
        <select
          aria-label="消息类型"
          value={kind ?? ""}
          onChange={(e) => {
            const value = e.target.value;
            setFilters({
              ...filters,
              kind: value === "user" || value === "agent" ? value : undefined,
            });
          }}
        >
          <option value="">全部消息</option>
          <option value="user">用户消息</option>
          <option value="agent">助手回复</option>
        </select>
      </label>
      <label>
        开始
        <input
          type="date"
          aria-label="开始日期"
          value={dateValue(since)}
          onChange={(e) => setFilters({ ...filters, since: localMidnight(e.target.value) })}
        />
      </label>
      <label>
        结束
        <input
          type="date"
          aria-label="结束日期"
          value={dateValue(until == null ? undefined : until - 1)}
          onChange={(e) => setFilters({ ...filters, until: localMidnight(e.target.value, true) })}
        />
      </label>
      <button
        type="button"
        className="search-reset"
        disabled={!filters}
        onClick={() => setFilters({})}
      >
        重置筛选
      </button>
    </details>
  );
}

export function HistoryResults({
  searchHits,
  historySearch,
  connected,
  onJump,
}: Pick<SidebarProps, "searchHits" | "historySearch" | "connected" | "onJump">) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.focus();
  }, []);
  const message =
    historySearch?.error ??
    (!searchHits
      ? connected
        ? "正在搜索…"
        : "重新连接后将继续搜索"
      : searchHits.length === 0
        ? "没有符合条件的消息"
        : null);
  if (message)
    return (
      <div className="search-empty" role="status">
        {message}
      </div>
    );
  return (
    <div className="search-results">
      {searchHits?.map((r, i) => {
        const active = i === historySearch?.hitIndex;
        return (
          <button
            type="button"
            key={`${r.workspaceId}:${r.messageId}`}
            ref={active ? selected : undefined}
            aria-current={active || undefined}
            className="search-result-item"
            onClick={() => onJump(r.workspaceId, r.messageId)}
          >
            <span className="search-result-ws">{r.workspaceName}</span>
            <span className="search-result-snippet">{r.snippet}</span>
            <span className="search-result-time">
              {new Date(r.timestamp).toLocaleString([], {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </button>
        );
      })}
    </div>
  );
}
