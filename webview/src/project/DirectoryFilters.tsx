import { useEffect, useState } from "react";
import type { Project, Workspace } from "../state/useServer";
import { Icon } from "../panels/Icon";
import { isBroken } from "./board";
import { sessionState } from "../panels/scope";
import { runLabels } from "../workspace/agents";

function ids(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(value)) return value.filter((id): id is string => typeof id === "string");
  } catch {
    /* Local preferences are optional. */
  }
  return [];
}
function save(key: string, values: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    /* Storage may be disabled. */
  }
}
const starred = "projectStars";
const visits = "recentProjects";
export function ProjectPicker({
  projects,
  active,
  choose,
  running,
  compact,
}: {
  projects: Project[];
  active?: string;
  choose: (id: string) => void;
  running: Set<string | undefined>;
  compact: boolean;
}) {
  const [query, search] = useState("");
  const [favorites, update] = useState(() => ids(starred));
  const [recent, record] = useState(() => ids(visits));
  useEffect(() => {
    if (!active || recent[0] === active) return;
    const next = [active, ...recent.filter((id) => id !== active)].slice(0, 20);
    record(next);
    save(visits, next);
  }, [active, recent]);
  const rank = (id: string) =>
    favorites.includes(id) ? -1 : recent.includes(id) ? recent.indexOf(id) : recent.length;
  const visible = projects
    .filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => rank(a.id) - rank(b.id));
  return (
    <>
      {projects.length > 1 && (
        <input
          className="project-find"
          type="search"
          aria-label="查找项目"
          placeholder="搜索项目 · 收藏和最近优先"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!visible.length && !!projects.length && <small>没有匹配的项目</small>}
      {visible.map((p) => {
        const pinned = favorites.includes(p.id);
        const label = (pinned ? "取消收藏" : "收藏") + "项目：" + p.name;
        return (
          <div key={p.id} className="project-choice">
            <button
              type="button"
              role={compact ? "menuitem" : undefined}
              aria-current={active === p.id ? "page" : undefined}
              onClick={() => {
                search("");
                choose(p.id);
              }}
            >
              <Icon name="cube" />
              <span className="clip">{p.name}</span>
              {running.has(p.id) && <i className="home-dot" title="有 Agent 正在工作" />}
            </button>
            <button
              type="button"
              className="project-star"
              title={label}
              aria-label={label}
              aria-pressed={pinned}
              onClick={() => {
                const next = pinned ? favorites.filter((id) => id !== p.id) : [...favorites, p.id];
                update(next);
                save(starred, next);
              }}
            >
              <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                <path
                  d="M10 2 12.5 7 18 8 14 12 15 18 10 15 5 18 6 12 2 8 7.5 7Z"
                  stroke="currentColor"
                  fill={pinned ? "currentColor" : "none"}
                />
              </svg>
            </button>
          </div>
        );
      })}
    </>
  );
}
export function useSessionFilters() {
  const [query, search] = useState("");
  const [state, select] = useState("");
  const term = query.trim().toLowerCase();
  const matches = (w: Workspace, p?: Project) => {
    if (state && (w.awaitsUser && w.archivedAt == null ? "reply" : sessionState(w)) !== state)
      return false;
    if (!term) return true;
    const contains = (s?: string) => s?.toLowerCase().includes(term);
    return (
      [
        p?.name,
        w.name,
        w.projectLink?.role,
        p?.team?.workers[w.id]?.name,
        ...w.agents.map((a) => a.name),
      ].some(contains) ||
      p?.objectives.some(
        (o) =>
          !isBroken(o) &&
          o.tasks.some(
            (t) =>
              t.session === w.id &&
              (contains(t.text) ||
                contains(o.title) ||
                contains(p.team?.runs[o.area]?.roles[o.id])),
          ),
      )
    );
  };
  const filters = (
    <div className="session-filter">
      <input
        type="search"
        aria-label="搜索会话"
        placeholder="项目、任务、会话或角色"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <select aria-label="筛选运行状态" value={state} onChange={(e) => select(e.target.value)}>
        <option value="">全部状态</option>
        {Object.entries({ ...runLabels, reply: "等你回复", archived: "已归档" }).map(
          ([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ),
        )}
      </select>
    </div>
  );
  return { matches, filters };
}
