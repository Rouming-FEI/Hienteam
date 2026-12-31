import { useMemo, useState } from "react";
import { Icon } from "../panels/Icon";
import { AnchoredMenu } from "../shell/AnchoredMenu";
import { BrandMark, SessionAvatar } from "../shell/Identity";
import type { WorkspaceGroup } from "../sidebar/groups";
import type { Objective, Project, Server, Workspace } from "../state/useServer";
import { sessionState } from "../panels/scope";
import { runLabels } from "../workspace/agents";
import { stages } from "./boardShared";
import { compareObjectives, isBroken, progress, relations, stage, type Stage } from "./board";
import { createInboxSelector, type Inbox, type InboxItem } from "./inbox";
import { InboxList } from "./InboxList";
import { planArea } from "./digest";
import { ProjectWork } from "./ProjectWork";
import { readPosition, useScrollMemory, type Position, type ProjectPage } from "./location";
import type { IntakeSource } from "../../../shared/intake";
import { ReturnBrief } from "./ReturnBrief";
import { ProjectPicker, useSessionFilters } from "./DirectoryFilters";
import "../styles/operations.css";

interface Props {
  projects: Project[];
  groups: WorkspaceGroup[];
  project?: Project;
  workspaces: Workspace[];
  inbox: Inbox;
  snapshot: Server["snapshot"];
  fixture: boolean;
  onProject: (id: string, position?: Position, replace?: boolean) => void;
  position: Position;
  onSource: (source: IntakeSource) => void;
  onBoard: (projectId: string, objectiveId?: string, taskId?: string) => void;
  onSession: (id: string) => void;
  onItem: (item: InboxItem) => void;
  onCreate: () => void;
  onStatus: (anchor: HTMLElement) => void;
}

function projectGoals(project: Project) {
  const objectives = project.objectives.filter((o): o is Objective => !isBroken(o));
  const links = relations(objectives, project.team?.trees);
  return objectives
    .flatMap((o) => {
      if (o.archived || o.status !== "active" || planArea(o.area)) return [];
      const state = stage(o, links.get(o.id)!)!;
      return [{ objective: o, state, ...progress(o) }];
    })
    .sort(
      (a, b) =>
        stages[a.state].order - stages[b.state].order ||
        compareObjectives(a.objective, b.objective),
    );
}

function Goals({
  project,
  disabled,
  onBoard,
}: {
  project: Project;
  disabled: boolean;
  onBoard: Props["onBoard"];
}) {
  const goals = useMemo(() => projectGoals(project), [project]);
  const [filter, setFilter] = useState<Stage | "">("");
  const [expanded, setExpanded] = useState(false);
  const visible = goals.filter((g) => !filter || filter === g.state);
  const limit = 6;
  return (
    <section className="home-goals" aria-label="项目目标">
      <div className="home-heading">
        <h2>
          项目目标 <span>{visible.length}</span>
        </h2>
        <button
          type="button"
          className="home-compact home-board-link"
          disabled={disabled}
          onClick={() => onBoard(project.id)}
        >
          <Icon name="board" />
          目标看板
        </button>
        <label className={`home-filter${filter ? " selected" : ""}`}>
          <Icon name="filter" />
          <span>{filter ? stages[filter].label : "全部状态"}</span>
          <Icon name="chevronDown" />
          <select
            aria-label="筛选目标状态"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as Stage | "");
              setExpanded(false);
            }}
          >
            <option value="">全部状态</option>
            {Object.entries(stages).map(([value, s]) => (
              <option key={value} value={value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {visible.length ? (
        <div className="home-goal-labels" aria-hidden="true">
          <span>目标</span>
          <span>状态</span>
          <span>任务进度</span>
        </div>
      ) : (
        <p className="home-empty">{filter ? "没有符合条件的目标" : "暂无进行中的目标"}</p>
      )}
      {(expanded ? visible : visible.slice(0, limit)).map(
        ({ objective: o, state, done, total }) => (
          <button
            type="button"
            key={o.id}
            className="home-goal home-row"
            data-state={state}
            disabled={disabled}
            onClick={() => onBoard(project.id, o.id)}
          >
            <span className="home-identity">
              <span className="home-glyph">
                <Icon
                  name={o.area === "cli" ? "code" : o.dependsOn.length ? "network" : "layers"}
                />
              </span>
              <span className="home-copy">
                <strong title={o.title}>{o.title}</strong>
                <small>{o.area}</small>
              </span>
            </span>
            <span className="home-stage">
              {state === "decision" ? (
                <Icon name="branch" />
              ) : state === "merge" || state === "review" || state === "blocked" ? (
                <Icon name={state === "blocked" ? "link" : "reviewed"} />
              ) : (
                <i aria-hidden="true" />
              )}
              {stages[state].label}
            </span>
            <span className="home-progress">
              {total > 0 && (
                <span aria-hidden="true">
                  <i style={{ width: (done / total) * 100 + "%" }} />
                </span>
              )}
              {total ? `${done}/${total}` : "—"}
            </span>
          </button>
        ),
      )}
      {visible.length > limit && (
        <button
          type="button"
          className="home-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起目标" : `展开其余 ${visible.length - limit} 个目标`}
          <Icon name="chevronDown" />
        </button>
      )}
    </section>
  );
}

const sessionStates = {
  reply: "等你回复",
  ...runLabels,
  archived: "已归档",
};

function Sessions({
  workspaces,
  disabled,
  onSession,
  projects,
}: Pick<Props, "workspaces" | "onSession"> & {
  disabled: boolean;
  projects?: Map<string, Project>;
}) {
  const [expanded, setExpanded] = useState(false);
  const limit = 3;
  const compact = !projects && workspaces.length > limit;
  return (
    <section className="home-team" aria-label={projects ? "全部会话" : "团队会话"}>
      {!projects && (
        <h2>
          团队会话 <span>{workspaces.length}</span>
        </h2>
      )}
      {workspaces.length === 0 && <p className="home-empty">暂无会话</p>}
      {(!compact || expanded ? workspaces : workspaces.slice(0, limit)).map((w) => {
        const state = w.awaitsUser && w.archivedAt == null ? "reply" : sessionState(w);
        const project = w.projectLink && projects?.get(w.projectLink.projectId);
        return (
          <button
            type="button"
            className="home-row home-session"
            key={w.id}
            disabled={disabled}
            data-state={state}
            onClick={() => onSession(w.id)}
          >
            <SessionAvatar workspace={w} />
            <span className="home-copy">
              <strong title={w.name}>{w.name}</strong>
              <small>
                {[project?.name, ...w.agents.map((a) => a.name)].filter(Boolean).join(" · ") ||
                  "尚未添加 Agent"}
              </small>
            </span>
            {Boolean(w.unread) && <span className="home-unread">{w.unread}</span>}
            <span className="home-run">
              <i />
              {sessionStates[state]}
            </span>
            <Icon name="chevron" />
          </button>
        );
      })}
      {compact && (
        <button
          type="button"
          className="home-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起会话" : `展开其余 ${workspaces.length - limit} 个会话`}
          <Icon name="chevronDown" />
        </button>
      )}
    </section>
  );
}

function byActivity(a: Workspace, b: Workspace) {
  return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
}

function SessionDirectory({
  projects,
  workspaces,
  onSession,
  snapshot,
}: Pick<Props, "projects" | "workspaces" | "onSession" | "snapshot">) {
  const { matches, filters } = useSessionFilters();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const current: Workspace[] = [];
  const past: Workspace[] = [];
  for (const w of workspaces) {
    const project = w.projectLink && byId.get(w.projectLink.projectId);
    if (!matches(w, project)) continue;
    if (w.archivedAt != null || project?.archivedAt != null) past.push(w);
    else current.push(w);
  }
  const props = { projects: byId, onSession, disabled: snapshot !== "current" };
  return (
    <div className="home-directory">
      {filters}
      <Sessions {...props} workspaces={current.sort(byActivity)} />
      {past.length > 0 && (
        <details>
          <summary>已归档 {past.length}</summary>
          <Sessions {...props} workspaces={past.sort(byActivity)} />
        </details>
      )}
    </div>
  );
}

export function ProjectHome({
  projects: allProjects,
  groups,
  project,
  workspaces,
  inbox,
  snapshot,
  fixture,
  onProject,
  position,
  onSource,
  onBoard,
  onSession,
  onItem,
  onCreate,
  onStatus,
}: Props) {
  const page = position.page ?? "project";
  const main = useScrollMemory(project?.id ?? "", position);
  const navigate = (next: Position, replace = false) => onProject(project?.id ?? "", next, replace);
  const setPage = (page: ProjectPage) => navigate({ ...position, page });
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const ready = snapshot === "current";
  const overview = page === "project";
  const projectInbox = useMemo(() => createInboxSelector(project ? [project] : []), [project]);
  const pending = useMemo(() => projectInbox(workspaces), [projectInbox, workspaces]);
  const projects = allProjects.filter((p) => p.archivedAt == null);
  const independent = groups.flatMap((g) => (g.project ? [] : g.workspaces)).sort(byActivity);
  const running = new Set(groups.filter((g) => g.running).map((g) => g.project?.id));
  const team = groups.find((g) => project && g.project?.id === project.id)?.workspaces ?? [];
  const lead = team.find((w) => w.id === project?.leadWorkspaceId);
  const chooseProject = (id: string) => {
    setMenu(null);
    onProject(id, { ...readPosition(id, false), page: "project" });
  };
  const count = snapshot === "loading" ? "…" : inbox.count;
  const nav = (compact: boolean) => (
    <>
      <button
        type="button"
        role={compact ? "menuitem" : undefined}
        aria-label="待办中心"
        aria-current={page === "inbox" ? "page" : undefined}
        onClick={() => {
          setMenu(null);
          setPage("inbox");
        }}
      >
        <Icon name="checklist" />
        待办中心<span className="home-count">{count}</span>
      </button>
      <button
        type="button"
        role={compact ? "menuitem" : undefined}
        aria-current={page === "sessions" ? "page" : undefined}
        onClick={() => {
          setMenu(null);
          setPage("sessions");
        }}
      >
        <Icon name="sessions" />
        全部会话
      </button>
      <div className="home-nav-label">
        项目
        <button
          type="button"
          role={compact ? "menuitem" : undefined}
          disabled={!ready}
          aria-label="新建项目或会话"
          title="新建项目或会话"
          onClick={() => {
            setMenu(null);
            onCreate();
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
      <ProjectPicker
        projects={projects}
        active={overview ? project?.id : undefined}
        running={running}
        compact={compact}
        choose={chooseProject}
      />
      {independent.length > 0 && <div className="home-nav-label">独立会话</div>}
      {independent.map((w) => (
        <button
          type="button"
          key={w.id}
          role={compact ? "menuitem" : undefined}
          disabled={!ready}
          onClick={() => onSession(w.id)}
        >
          <Icon name="sessions" />
          <span className="clip">{w.name}</span>
        </button>
      ))}
    </>
  );
  return (
    <div className="home-layout">
      <aside className="home-sidebar">
        <div className="home-brand">
          <BrandMark />
          Hienteam
        </div>
        <nav aria-label="工作台导航" className="home-nav">
          {nav(false)}
        </nav>
        <button type="button" className="home-status" onClick={(e) => onStatus(e.currentTarget)}>
          <i className="home-dot" data-ready={ready} />
          {ready ? "服务已连接" : snapshot === "stale" ? "正在重新连接" : "正在连接"}
          <Icon name="activity" />
        </button>
      </aside>
      <main ref={main} className="home-main" aria-label="项目工作台">
        <header className="home-header">
          <button
            type="button"
            className="home-compact"
            aria-label="打开导航"
            aria-expanded={!!menu}
            aria-haspopup="menu"
            onClick={(e) => setMenu(menu ? null : e.currentTarget)}
          >
            <Icon name="menu" />
          </button>
          <AnchoredMenu
            open={!!menu}
            anchorEl={menu}
            align="start"
            ariaLabel="项目导航"
            className="home-nav home-nav-menu"
            onClose={() => setMenu(null)}
          >
            {menu && nav(true)}
          </AnchoredMenu>
          {overview ? (
            <h1>
              <Icon name="cube" />
              <span className="clip">{project?.name ?? "Hienteam"}</span>
              {projects.length > 1 && (
                <>
                  <Icon name="chevronDown" />
                  <select
                    aria-label="切换项目"
                    value={project?.id}
                    onChange={(e) => chooseProject(e.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </h1>
          ) : (
            <h1>{page === "inbox" ? "待办中心" : "全部会话"}</h1>
          )}
          {overview && project ? (
            <>
              <button
                type="button"
                className="home-button home-compact"
                aria-label="查看全部待办"
                onClick={() => setPage("inbox")}
              >
                <Icon name="checklist" />
                {count}
              </button>
              <button
                type="button"
                className="home-button home-wide"
                disabled={!ready}
                onClick={() => onBoard(project.id)}
              >
                <Icon name="board" />
                目标看板
              </button>
              <button
                type="button"
                className="home-button home-primary"
                aria-label="与 Lead 对话"
                title={lead ? lead.name : "此项目暂无负责人会话"}
                disabled={!ready || !lead}
                onClick={() => lead && onSession(lead.id)}
              >
                <Icon name="sessions" />
                <span className="home-wide">与 Lead 对话</span>
                <span className="home-compact">联系 Lead</span>
              </button>
            </>
          ) : overview ? null : (
            <button type="button" className="home-button" onClick={() => setPage("project")}>
              <Icon name="chevronLeft" />
              返回工作台
            </button>
          )}
        </header>
        {snapshot === "stale" && (
          <div className="home-offline" role="status">
            正在重新连接，当前显示上次同步的数据
          </div>
        )}
        {snapshot === "loading" ? (
          <p className="home-empty" role="status">
            正在加载项目…
          </p>
        ) : page === "inbox" ? (
          <div className="home-directory">
            {ready && !fixture && (
              <ReturnBrief
                projects={projects}
                inbox={inbox}
                open={(id) => onProject(id, { view: "history", period: "away" })}
              />
            )}
            <InboxList inbox={inbox} scope="all" snapshot={snapshot} onOpen={onItem} />
          </div>
        ) : page === "sessions" ? (
          <SessionDirectory
            projects={allProjects}
            workspaces={workspaces}
            onSession={onSession}
            snapshot={snapshot}
          />
        ) : project ? (
          <ProjectWork
            key={project.id}
            position={position}
            navigate={navigate}
            onSource={onSource}
            project={project}
            team={team}
            archived={workspaces.filter(
              (w) => w.archivedAt != null && w.projectLink?.projectId === project.id,
            )}
            fixture={fixture}
            ready={ready}
            onSession={onSession}
            onBoard={onBoard}
            pending={
              <section aria-label="项目待办">
                <div className="home-heading">
                  <h2>
                    需要你处理 <span>{pending.count}</span>
                  </h2>
                  <button type="button" aria-label="打开待办中心" onClick={() => setPage("inbox")}>
                    <Icon name="arrowRight" />
                  </button>
                </div>
                <InboxList inbox={pending} scope="project" snapshot={snapshot} onOpen={onItem} />
              </section>
            }
          >
            <Goals project={project} disabled={!ready} onBoard={onBoard} />
            <Sessions workspaces={team} disabled={!ready} onSession={onSession} />
          </ProjectWork>
        ) : (
          <div className="home-empty">
            <h2>暂无项目</h2>
            <button
              type="button"
              className="home-button home-primary"
              onClick={onCreate}
              disabled={!ready}
            >
              <Icon name="plus" />
              新建项目或会话
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
