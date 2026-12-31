import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import type { Workspace, SystemStatus, SearchHit } from "../state/useServer";
import { isGroupExpanded, type WorkspaceDirectory, type WorkspaceGroup } from "./groups";
import { isAgentActive } from "../workspace/agents";
import { Icon } from "../panels/Icon";
import { formatRelative } from "../format";
import { SystemStatusPanel, footerDensityFor } from "./SystemStatusPanel";
import { useArchives } from "./useArchives";
import { RoleTag } from "../workspace/RoleTag";
import { NameInput } from "../project/NameInput";
import { AnchoredMenu } from "../shell/AnchoredMenu";
import type { HistorySearch } from "../shell/useHistorySearch";
import { HistoryFilters, HistoryResults } from "./HistoryResults";

export interface SidebarFilesPaneConfig {
  workspacesExpanded: boolean;
  filesExpanded: boolean;
  filesRatio: number;
  filesDocked: boolean;
  isPhone?: boolean;
  onToggleWorkspaces: () => void;
  onFilesRatioChange: (ratio: number, opts?: { collapsed?: boolean }) => void;
  onFilesDockedChange: (docked: boolean) => void;
  onResetFilesRatio: () => void;
  filesPane: ReactNode;
}

export interface SidebarProps {
  directory: WorkspaceDirectory;
  activeWsId: string | null;
  connected: boolean;
  groupOverrides: Record<string, boolean>;
  finishedStatus: Record<string, "done" | "failed">;
  searchQuery: string;
  searchHits: SearchHit[] | null;
  historySearch?: HistorySearch;
  systemStatus: SystemStatus | null;
  accounts: string[];
  defaultAccount: string | null;
  sidebarWidth?: number;
  statusOpen?: boolean;
  statusButtonRef?: Ref<HTMLButtonElement>;
  onOpenStatus?: () => void;
  previewCount?: number;
  previewActive?: boolean;
  previewPending?: boolean;
  previewsOpen?: boolean;
  previewButtonRef?: Ref<HTMLButtonElement>;
  onOpenPreviews?: () => void;
  workspacePreviews?: Map<string, { id: string; label: string; branch: string; active: boolean }>;
  onOpenWorkspacePreview?: (previewId: string, wsId: string) => void;
  now?: number;
  onSelect: (wsId: string) => void;
  onDelete: (wsId: string) => void;
  // Deleting a project's lead deletes the project (after confirming).
  onDeleteProject?: (projectId: string) => void;
  onToggleGroup: (key: string, expanded: boolean) => void;
  onSearchChange: (q: string) => void;
  onJump: (wsId: string, msgId: string) => void;
  onCreate: () => void;
  // Create a workspace in a group's folder (the "+" on the group header).
  onCreateIn: (cwd: string) => void;
  onReplayDemo: () => void;
  // Save a layout snapshot on the server (see debugSnapshot.ts).
  onDebugSnapshot: () => void;
  // One project's archived sessions, or (null) those in no project.
  onPurgeArchived: (projectId: string | null) => void;
  onArchiveProject?: (projectId: string) => void;
  onRenameProject?: (projectId: string, name: string) => void;
  onRestoreProject?: (projectId: string) => void;
  onSetDefaultAccount: (account: string | null) => void;
  // Optional bottom collapsible Files pane with draggable horizontal sash.
  panes?: SidebarFilesPaneConfig;
}

export const Sidebar = memo(function Sidebar(p: SidebarProps) {
  const now = p.now ?? Date.now();
  const { groups, projects: known } = p.directory;
  const panesRef = useRef<HTMLDivElement>(null);
  const wsPaneRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const headerMoreBtnRef = useRef<HTMLButtonElement>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [projectMenu, setProjectMenu] = useState<{
    key: string;
    anchor: HTMLButtonElement;
  } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const showSearch = searchOpen || p.searchQuery.length > 0;

  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchOpen]);

  const onSashPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!p.panes) return;
      e.preventDefault();
      const container = panesRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      // Exclude the 1px sash height so pointer drag tracks the flex split 1:1.
      const avail = Math.max(120, rect.height - 1);
      const wsRect = wsPaneRef.current?.getBoundingClientRect();
      const collapsed = !p.panes.filesExpanded;
      const filesEl = container.querySelector(".sidebar-files-pane");
      const filesHeaderH = Math.max(28, filesEl?.getBoundingClientRect().height ?? 28);
      const startY = e.clientY;
      const startWsPx =
        wsRect && wsRect.height > 0
          ? wsRect.height
          : p.panes.filesDocked && collapsed
            ? Math.max(96, avail - filesHeaderH)
            : (1 - p.panes.filesRatio) * avail;
      const maxCollapsedWsPx = Math.max(96, avail - filesHeaderH);
      const onRatio = p.panes.onFilesRatioChange;
      const onDocked = p.panes.onFilesDockedChange;

      const onMove = (ev: PointerEvent) => {
        const deltaY = ev.clientY - startY;
        const nextWsPx = startWsPx + deltaY;
        if (collapsed && nextWsPx >= maxCollapsedWsPx - 10) {
          onDocked(true);
          return;
        }
        onRatio((avail - nextWsPx) / avail, { collapsed });
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [p.panes],
  );

  const deleteButton = (ws: Workspace) => {
    const link = ws.projectLink;
    const project = link?.role === "lead" && known.has(link.projectId) ? link.projectId : null;
    return (
      <button
        type="button"
        className="task-delete"
        title={project ? "删除项目" : "删除"}
        onClick={(e) => {
          e.stopPropagation();
          if (project && p.onDeleteProject) p.onDeleteProject(project);
          else p.onDelete(ws.id);
        }}
      >
        <Icon name="close" />
      </button>
    );
  };

  const live = groups.filter((g) => !g.project?.archivedAt);
  const { archiveList, renderArchives, hasArchived } = useArchives(p, now, deleteButton);

  const renderGroup = (g: WorkspaceGroup, shelf = false) => {
    const isActive = (w: Workspace) => w.id === p.activeWsId;
    const current = g.workspaces.some(isActive) || g.archived.some(isActive);
    const expanded = isGroupExpanded(g, p.groupOverrides, now, current);
    const toggle = () => p.onToggleGroup(g.key, !expanded);
    const isLead = (w: Workspace) => w.projectLink?.role === "lead";
    const lead = g.project ? (g.workspaces.find(isLead) ?? g.archived.find(isLead)) : undefined;
    const items = lead ? g.workspaces.filter((w) => w !== lead) : g.workspaces;
    const past = g.archived.filter((w) => w !== lead);
    const leadUnread = lead?.unread ?? 0;
    const hasContent = items.length > 0 || past.length > 0;
    const leadActive = !!lead && lead.id === p.activeWsId;
    const leadPreview = lead ? p.workspacePreviews?.get(lead.id) : undefined;
    const leadProject = lead ? g.project?.id : null;
    const menuOpen = projectMenu?.key === g.key;
    const hasOverflowMenu = Boolean(
      lead ||
      (g.project && (p.onRenameProject || p.onArchiveProject || p.onRestoreProject)) ||
      leadPreview,
    );

    return (
      <div key={g.key} className="ws-group">
        <div
          className={`ws-group-header${g.project ? " ws-group-project" : ""}${leadActive ? " active" : ""}${current ? " current" : ""}${menuOpen ? " menu-open" : ""}`}
          title={lead ? `打开 ${g.label} 的负责人会话` : (g.project?.root ?? g.key)}
          onClick={() => (lead ? p.onSelect(lead.id) : toggle())}
        >
          {lead && !hasContent ? (
            <span className="explorer-caret-spacer" aria-hidden="true" />
          ) : lead ? (
            <button
              type="button"
              className="ws-group-toggle"
              aria-label={expanded ? `收起 ${g.label}` : `展开 ${g.label}`}
              aria-expanded={expanded}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              <span className={`explorer-caret${expanded ? " open" : ""}`} aria-hidden="true">
                ▸
              </span>
            </button>
          ) : (
            <span className={`explorer-caret${expanded ? " open" : ""}`} aria-hidden="true">
              ▸
            </span>
          )}

          {g.project && renaming === g.project.id ? (
            <NameInput
              name={g.label}
              label="项目名称"
              className="ws-group-rename"
              onDone={(name) => {
                setRenaming(null);
                if (name) p.onRenameProject?.(g.project!.id, name);
              }}
            />
          ) : (
            <span className="ws-group-label">{g.label}</span>
          )}

          {leadUnread > 0 && lead!.id !== p.activeWsId && (
            <span className="unread-badge">{leadUnread}</span>
          )}

          {!expanded && items.length > 0 && (
            <span className="ws-group-meta">
              <span className="ws-group-count">{items.length}</span>
            </span>
          )}

          <span className="ws-group-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="ws-group-add"
              title={g.project ? `在 ${g.project.name} 中新建会话` : `在 ${g.key} 中新建工作区`}
              aria-label={
                g.project ? `在 ${g.project.name} 中新建会话` : `在 ${g.key} 中新建工作区`
              }
              onClick={() => p.onCreateIn(g.project?.root ?? g.key)}
            >
              <Icon name="plus" />
            </button>
            {hasOverflowMenu && (
              <div className="sidebar-menu-anchor">
                <button
                  type="button"
                  className="ws-group-more"
                  title={`${g.label} 的操作`}
                  aria-label={`${g.label} 的操作`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={(e) => {
                    setHeaderMenuOpen(false);
                    const btn = e.currentTarget;
                    setProjectMenu((cur) =>
                      cur?.key === g.key ? null : { key: g.key, anchor: btn },
                    );
                  }}
                >
                  <Icon name="more" />
                </button>
                <AnchoredMenu
                  open={menuOpen}
                  anchorEl={menuOpen ? projectMenu.anchor : null}
                  align="end"
                  ariaLabel={`${g.label} 的操作`}
                  onClose={() => setProjectMenu(null)}
                >
                  {lead && leadPreview && p.onOpenWorkspacePreview && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProjectMenu(null);
                        p.onOpenWorkspacePreview!(leadPreview.id, lead.id);
                      }}
                    >
                      <span className="sidebar-menu-label">
                        {leadPreview.active ? "打开当前预览" : "打开预览"}
                      </span>
                    </button>
                  )}
                  {g.project && p.onRenameProject && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProjectMenu(null);
                        setRenaming(g.project!.id);
                      }}
                    >
                      <span className="sidebar-menu-label">重命名项目</span>
                    </button>
                  )}
                  {!shelf && g.project && p.onArchiveProject && (
                    <button
                      type="button"
                      role="menuitem"
                      title={`归档 ${g.label} 及其会话`}
                      onClick={() => {
                        setProjectMenu(null);
                        p.onArchiveProject!(g.project!.id);
                      }}
                    >
                      <span className="sidebar-menu-label">归档项目</span>
                    </button>
                  )}
                  {shelf && g.project && p.onRestoreProject && (
                    <button
                      type="button"
                      role="menuitem"
                      title={`恢复项目 ${g.label}`}
                      onClick={() => {
                        setProjectMenu(null);
                        p.onRestoreProject!(g.project!.id);
                      }}
                    >
                      <span className="sidebar-menu-label">恢复项目</span>
                    </button>
                  )}
                  {lead && (
                    <>
                      <div className="sidebar-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="sidebar-menu-danger"
                        title={leadProject ? "删除项目" : "删除"}
                        onClick={() => {
                          setProjectMenu(null);
                          if (leadProject && p.onDeleteProject) p.onDeleteProject(leadProject);
                          else p.onDelete(lead.id);
                        }}
                      >
                        <span className="sidebar-menu-label">
                          {leadProject ? "删除项目…" : "删除"}
                        </span>
                      </button>
                    </>
                  )}
                </AnchoredMenu>
              </div>
            )}
          </span>

          {lead && leadPreview?.active && p.onOpenWorkspacePreview && (
            <button
              type="button"
              className="task-preview-btn ws-group-preview is-active"
              title={`打开预览 · ${leadPreview.branch || leadPreview.label}`}
              aria-label={`打开 ${g.label} 的预览`}
              onClick={(e) => {
                e.stopPropagation();
                p.onOpenWorkspacePreview!(leadPreview.id, lead.id);
              }}
            >
              <Icon name="preview" />
            </button>
          )}

          <span className="ws-group-dot-slot" aria-hidden="true">
            {g.running && <span className="streaming-dot" />}
          </span>
        </div>

        {expanded && hasContent && (
          <div className="ws-group-items">
            {items.map((ws) => {
              const active = ws.id === p.activeWsId;
              const running = ws.agents.some(isAgentActive);
              const unread = ws.unread ?? 0;
              const wp = p.workspacePreviews?.get(ws.id);
              const statusKind = running ? "running" : (p.finishedStatus[ws.id] ?? "idle");
              return (
                <div
                  key={ws.id}
                  className={`task-item${active ? " active" : ""}${running ? " task-item-active" : ""}${wp ? " has-preview" : ""}`}
                  onClick={() => p.onSelect(ws.id)}
                >
                  <span className="task-status-slot">
                    <span className={`task-status ${statusKind}`} aria-hidden="true">
                      <Icon name="sessions" className="task-icon" />
                      {running && <span className="task-running-pip" />}
                    </span>
                  </span>
                  <div className="task-info">
                    <div className="task-name">
                      <span className="task-name-text">
                        <RoleTag link={ws.projectLink} />
                        <span className="clip" title={ws.name}>
                          {ws.name}
                        </span>
                        {unread > 0 && !active && <span className="unread-badge">{unread}</span>}
                      </span>
                      <span className="task-age">
                        {formatRelative(ws.lastMessageAt ?? ws.createdAt, now)}
                      </span>
                    </div>
                  </div>
                  <span className="task-hover">
                    <span className="task-time">
                      {formatRelative(ws.lastMessageAt ?? ws.createdAt, now)}
                    </span>
                    {deleteButton(ws)}
                  </span>
                  {wp && p.onOpenWorkspacePreview && (
                    <button
                      type="button"
                      className={`task-preview-btn${wp.active ? " is-active" : ""}`}
                      title={`打开预览 · ${wp.branch || wp.label}`}
                      aria-label={`打开 ${ws.name} 的预览`}
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onOpenWorkspacePreview!(wp.id, ws.id);
                      }}
                    >
                      <Icon name="preview" />
                    </button>
                  )}
                </div>
              );
            })}
            {past.length > 0 && archiveList(g, past)}
          </div>
        )}
      </div>
    );
  };

  const hasFilesPane = !!p.panes;
  const workspacesExpanded = p.panes ? p.panes.workspacesExpanded : true;
  const filesExpanded = p.panes ? p.panes.filesExpanded : false;
  const filesDocked = p.panes ? p.panes.filesDocked : true;
  const bothExpanded = hasFilesPane && workspacesExpanded && filesExpanded;
  const showSash = hasFilesPane && workspacesExpanded;

  const workspacesStyle: CSSProperties | undefined = !hasFilesPane
    ? { flex: "1 1 0px" }
    : !workspacesExpanded
      ? { flex: "0 0 auto" }
      : bothExpanded
        ? { flex: `${Math.round((1 - p.panes!.filesRatio) * 1000)} 1 0px` }
        : !filesDocked
          ? {
              flex: `0 0 calc((100% - 1px) * ${(1 - p.panes!.filesRatio).toFixed(4)})`,
              maxHeight: p.panes!.isPhone ? "calc(100% - 39px)" : "calc(100% - 29px)",
            }
          : { flex: "1 1 0px" };

  return (
    <>
      <div className="sidebar-panes" ref={panesRef}>
        <section
          ref={wsPaneRef}
          className={`sidebar-pane sidebar-workspaces-pane${workspacesExpanded ? " is-expanded" : " is-collapsed"}`}
          aria-label="工作区"
          style={workspacesStyle}
        >
          <div className="sidebar-pane-header sidebar-header">
            {hasFilesPane ? (
              <button
                type="button"
                className="sidebar-pane-toggle"
                aria-expanded={workspacesExpanded}
                onClick={p.panes!.onToggleWorkspaces}
              >
                <span
                  className={`explorer-caret${workspacesExpanded ? " open" : ""}`}
                  aria-hidden="true"
                >
                  ▸
                </span>
                <span className="sidebar-pane-title sidebar-title">
                  会话 {!p.connected && <span className="disconnected">离线</span>}
                </span>
              </button>
            ) : (
              <span className="sidebar-pane-title sidebar-title">
                会话 {!p.connected && <span className="disconnected">离线</span>}
              </span>
            )}
            <span className="sidebar-pane-actions sidebar-actions">
              <button
                type="button"
                className={`sidebar-pane-icon-btn${showSearch ? " is-active" : ""}`}
                aria-label="搜索消息"
                aria-pressed={showSearch}
                title="搜索消息"
                onClick={() => {
                  if (showSearch) {
                    p.onSearchChange("");
                    setSearchOpen(false);
                  } else {
                    if (hasFilesPane && !workspacesExpanded) p.panes!.onToggleWorkspaces();
                    setSearchOpen(true);
                  }
                }}
              >
                <Icon name="search" />
              </button>
              <button
                type="button"
                className="sidebar-pane-icon-btn"
                title="新建工作区"
                aria-label="新建工作区"
                onClick={p.onCreate}
              >
                <Icon name="plus" />
              </button>
              <div className="sidebar-menu-anchor">
                <button
                  ref={headerMoreBtnRef}
                  type="button"
                  className="sidebar-pane-icon-btn"
                  aria-label="更多工作区操作"
                  aria-haspopup="menu"
                  aria-expanded={headerMenuOpen}
                  title="更多操作"
                  onClick={() => {
                    setProjectMenu(null);
                    setHeaderMenuOpen((o) => !o);
                  }}
                >
                  <Icon name="more" />
                </button>
                <AnchoredMenu
                  open={headerMenuOpen}
                  anchorRef={headerMoreBtnRef}
                  align="end"
                  ariaLabel="工作区操作"
                  onClose={() => setHeaderMenuOpen(false)}
                >
                  <button
                    type="button"
                    role="menuitem"
                    title="使用模拟事件回放消息，检查渲染效果"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      p.onReplayDemo();
                    }}
                  >
                    <span className="sidebar-menu-label">回放渲染演示</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sidebar-debug"
                    title="在服务器上保存视口、页面布局和工作区状态快照"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      p.onDebugSnapshot();
                    }}
                  >
                    <span className="sidebar-menu-label">保存调试快照</span>
                  </button>
                </AnchoredMenu>
              </div>
            </span>
          </div>

          {workspacesExpanded && showSearch && (
            <div className="search-bar">
              <input
                ref={searchInputRef}
                type="text"
                value={p.searchQuery}
                onChange={(e) => p.onSearchChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    p.onSearchChange("");
                    setSearchOpen(false);
                  }
                }}
                aria-label="搜索历史消息"
                placeholder="搜索历史消息…"
                autoComplete="off"
              />
              <button
                type="button"
                className="search-clear"
                aria-label="关闭消息搜索"
                onClick={() => {
                  p.onSearchChange("");
                  setSearchOpen(false);
                }}
              >
                ×
              </button>
            </div>
          )}

          {workspacesExpanded && (
            <div className="sidebar-pane-body">
              {showSearch && p.historySearch && !p.historySearch.resultsCollapsed && (
                <HistoryFilters search={p.historySearch} directory={p.directory} />
              )}
              {p.historySearch?.resultsCollapsed && (
                <button
                  type="button"
                  className="search-reopen"
                  onClick={p.historySearch.showResults}
                >
                  查看 {p.searchHits?.length} 条搜索结果
                </button>
              )}
              {p.searchQuery.trim() && !p.historySearch?.resultsCollapsed ? (
                <HistoryResults
                  searchHits={p.searchHits}
                  historySearch={p.historySearch}
                  connected={p.connected}
                  onJump={p.onJump}
                />
              ) : (
                <div className="task-list">
                  {groups.length === 0 && !hasArchived && (
                    <div className="sidebar-empty">暂无会话</div>
                  )}
                  {live.map((g) => renderGroup(g))}
                  {renderArchives(renderGroup)}
                </div>
              )}
            </div>
          )}
        </section>

        {showSash && (
          <div
            className="sidebar-pane-sash"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整工作区与文件面板的高度"
            aria-valuemin={filesExpanded ? 20 : 0}
            aria-valuemax={75}
            aria-valuenow={
              filesDocked && !filesExpanded ? 0 : Math.round(p.panes!.filesRatio * 100)
            }
            tabIndex={0}
            onPointerDown={onSashPointerDown}
            onDoubleClick={p.panes!.onResetFilesRatio}
            onKeyDown={(e) => {
              const collapsed = !filesExpanded;
              if (e.key === "ArrowUp") {
                e.preventDefault();
                if (collapsed && filesDocked) {
                  p.panes!.onFilesRatioChange(0.25, { collapsed: true });
                } else {
                  p.panes!.onFilesRatioChange(p.panes!.filesRatio + 0.05, { collapsed });
                }
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (collapsed && p.panes!.filesRatio - 0.05 < 0.08) {
                  p.panes!.onFilesDockedChange(true);
                } else {
                  p.panes!.onFilesRatioChange(p.panes!.filesRatio - 0.05, { collapsed });
                }
              } else if (e.key === "Home") {
                e.preventDefault();
                p.panes!.onResetFilesRatio();
              }
            }}
          />
        )}

        {hasFilesPane && p.panes!.filesPane}
      </div>

      <SystemStatusPanel
        status={p.systemStatus}
        connected={p.connected}
        accounts={p.accounts}
        defaultAccount={p.defaultAccount}
        now={p.now}
        density={footerDensityFor(p.sidebarWidth ?? 260)}
        statusOpen={p.statusOpen}
        statusButtonRef={p.statusButtonRef}
        onOpenStatus={p.onOpenStatus}
        previewCount={p.previewCount}
        previewActive={p.previewActive}
        previewPending={p.previewPending}
        previewsOpen={p.previewsOpen}
        previewButtonRef={p.previewButtonRef}
        onOpenPreviews={p.onOpenPreviews}
      />
    </>
  );
});
