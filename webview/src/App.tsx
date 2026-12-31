import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useServer } from "./state/useServer";
import type { RailItem } from "./panels/Rail";
import { Icon } from "./panels/Icon";
import { UiBuilds, useUiBuilds } from "./shell/UiBuilds";
import { PreviewHeaderControl, PreviewsList } from "./shell/PreviewControl";
import { StatusPopover, type StatusPopoverMode } from "./shell/StatusPopover";
import { StatusDetails } from "./sidebar/SystemStatusPanel";
import { SaveWarning } from "./sidebar/RuntimeDetails";
import { LazyView } from "./shell/LazyView";
import { SessionLinkContext } from "./chat/messages";
import { Sidebar } from "./sidebar/Sidebar";
import { SidebarShell } from "./sidebar/SidebarShell";
import { isReviewRunning } from "../../shared/review";
import { createInboxSelector, type InboxItem } from "./project/inbox";
import { InboxList } from "./project/InboxList";
import { ProjectHome } from "./project/ProjectHome";
import { ArchiveReport } from "./project/ArchiveReport";
import { ProjectPrompts } from "./project/ProjectPrompts";
import { useAppViewport } from "./viewport/useAppViewport";
import { WorkspaceHeader } from "./shell/WorkspaceHeader";
import { TitleBar } from "./shell/TitleBar";
import { useOverlays, Notices, AppOverlays } from "./shell/AppOverlays";
import { useWorkspaceMarkSeen, useWorkspaceNavigation } from "./shell/useWorkspaceNavigation";
import { useHistorySearch } from "./shell/useHistorySearch";
import { useTranscriptScroll } from "./shell/useTranscriptScroll";
import { Transcript } from "./shell/Transcript";
import { useComposer } from "./composer/useComposer";
import { useMessagePicks } from "./composer/useMessagePicks";
import { Composer } from "./composer/Composer";
import { FilesPane } from "./workbench/FilesPane";
import { useWorkbench } from "./workbench/useWorkbench";
import { useCodeQuote } from "./workbench/useCodeQuote";
import { SearchNavigation } from "./sidebar/SearchNavigation";
import { CHAT_MIN, SIDEBAR_MIN, type DiffComparison, type EditorTab } from "./workbench/model";

const EditorStage = lazy(async () => ({
  default: (await import("./workbench/EditorStage")).EditorStage,
}));
const QuickOpen = lazy(async () => ({
  default: (await import("./workbench/QuickOpen")).QuickOpen,
}));

export function App({ startPage = "session" }: { startPage?: "session" | "projects" } = {}) {
  const server = useServer();
  const statusButtonRef = useRef<HTMLButtonElement>(null);
  const footerPreviewButtonRef = useRef<HTMLButtonElement>(null);
  const headerPreviewButtonRef = useRef<HTMLButtonElement>(null);
  const [statusSurface, setStatusSurface] = useState<{
    mode: StatusPopoverMode;
    anchor: HTMLElement | null;
    placement: "sidebar" | "header";
  } | null>(null);
  const closeStatusSurface = useCallback(() => setStatusSurface(null), []);
  const {
    workspaces,
    projects,
    connected,
    accounts,
    defaultAccount,
    systemStatus,
    viewWorkspace,
    renameProject,
    setDefaultAccount,
    archiveProject,
  } = server;
  const { appRef, headerRef, messagesContainerRef, textareaRef } = useAppViewport();
  const overlays = useOverlays(server);
  const {
    boardProjectId,
    openBoard,
    closeBoard,
    closeAgentPopover,
    setNotice,
    openAgentFromChat,
    takeSnapshot,
    askDeleteProject,
    onCreateWorkspace,
    onCreateWorkspaceIn,
    onPurgeArchived,
  } = overlays;
  const toggleStatusSurface = useCallback(() => {
    closeAgentPopover();
    setStatusSurface((cur) =>
      cur && cur.placement === "sidebar" && cur.mode === "status"
        ? null
        : { mode: "status", anchor: statusButtonRef.current, placement: "sidebar" },
    );
  }, [closeAgentPopover]);
  const toggleFooterPreviews = useCallback(() => {
    closeAgentPopover();
    setStatusSurface((cur) =>
      cur && cur.placement === "sidebar" && cur.mode === "previews"
        ? null
        : { mode: "previews", anchor: footerPreviewButtonRef.current, placement: "sidebar" },
    );
  }, [closeAgentPopover]);
  const toggleHeaderPreviews = useCallback(() => {
    closeAgentPopover();
    setStatusSurface((cur) =>
      cur && cur.placement === "header" && cur.mode === "previews"
        ? null
        : { mode: "previews", anchor: headerPreviewButtonRef.current, placement: "header" },
    );
  }, [closeAgentPopover]);
  useEffect(() => {
    if (overlays.agentPopover) setStatusSurface(null);
  }, [overlays.agentPopover]);
  const {
    atHome,
    homeProject,
    homePosition,
    directory,
    goHome,
    activeWsId,
    activeWs,
    activeProject,
    sidebarOpen,
    setSidebarOpen,
    sidebarShield,
    groupOverrides,
    toggleGroup,
    finishedStatus,
    clearFinished,
    onSelectWorkspace,
    openWorkspace,
    onDeleteWorkspace,
    onReplayDemo,
  } = useWorkspaceNavigation(server, closeAgentPopover, setNotice, startPage);
  const openSidebarOverlay = useCallback(() => setSidebarOpen(true), [setSidebarOpen]);
  const closeMobileDrawer = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const toggleSidebarOverlay = useCallback(() => setSidebarOpen((open) => !open), [setSidebarOpen]);

  const wb = useWorkbench({
    atHome,
    activeWs,
    activeProject,
    workspaces,
    boardOpen: boardProjectId !== null,
    sidebarOpen,
    openSidebarOverlay,
    closeMobileDrawer,
    toggleSidebarOverlay,
  });
  const { explorerWs } = wb;
  const visibleId = atHome ? null : wb.filesExpanded ? (explorerWs?.id ?? null) : activeWsId;
  const viewGeneration = server.snapshot === "current" ? server.generation : null;
  useEffect(() => {
    if (!viewGeneration) return;
    const report = () => viewWorkspace(document.hidden ? null : visibleId);
    report();
    document.addEventListener("visibilitychange", report);
    return () => document.removeEventListener("visibilitychange", report);
  }, [viewGeneration, visibleId, viewWorkspace]);

  // Mark active session seen only when Chat is actually visible (not Board,
  // Editor-only, or mobile full-screen document view).
  useWorkspaceMarkSeen(activeWs, connected, wb.chatHidden, server.markSeen, clearFinished);

  const { revealComposer } = wb;
  const enterSession = useCallback(
    (id: string) => {
      closeStatusSurface();
      openWorkspace(id);
      revealComposer();
    },
    [closeStatusSurface, openWorkspace, revealComposer],
  );
  const search = useHistorySearch(server, activeWsId, enterSession);
  const { searchQuery, setSearchQuery, searchHits, jumpToMessage } = search;
  const isPaintingRef = useRef(false);
  const scroll = useTranscriptScroll(
    activeWs,
    server,
    messagesContainerRef,
    search,
    setNotice,
    isPaintingRef,
  );
  const composer = useComposer(activeWsId, server, textareaRef);
  const { insertText, getText, handleQuote } = composer;
  const picks = useMessagePicks(activeWs, composer, messagesContainerRef, isPaintingRef);
  const hasOpenOverlay = Boolean(
    statusSurface ||
    wb.quickOpenOpen ||
    overlays.agentPopover ||
    boardProjectId ||
    overlays.showCreate ||
    overlays.purgeScope ||
    overlays.deletingProjectId ||
    overlays.addAgentFor,
  );
  const builds = useUiBuilds({
    build: server.build,
    pendingWork: server.pendingWork,
    activeWsId,
    popoverOpen: statusSurface?.mode === "previews",
    guards: {
      connected,
      pickMode: picks.pickMode,
      boxArmed: picks.boxArmed,
      isPaintingRef,
      hasOpenOverlay,
      hasActiveSearch: Boolean(searchQuery.trim()),
      hasActiveJump: Boolean(
        (search.jump && !["settled", "results", "missing"].includes(search.jump.state)) ||
        scroll.highlightMsgId,
      ),
      messagesContainerRef,
    },
  });
  const workspacePreviews = useMemo(() => {
    const map = new Map<string, { id: string; label: string; branch: string; active: boolean }>();
    const targets = [...builds.distinctPreviews];
    if (
      builds.currentPreview &&
      !targets.some((p) => p.id === builds.currentPreview!.id) &&
      builds.failure !== "Preview removed"
    ) {
      targets.push(builds.currentPreview);
    }
    for (const preview of targets) {
      if (!preview.workspaceIds?.length) continue;
      const active = builds.isPreview && preview.id === builds.currentTargetId;
      for (const wsId of preview.workspaceIds) {
        if (!map.has(wsId) || active) {
          map.set(wsId, {
            id: preview.id,
            label: preview.label,
            branch: preview.branch,
            active,
          });
        }
      }
    }
    return map;
  }, [
    builds.distinctPreviews,
    builds.currentPreview,
    builds.failure,
    builds.isPreview,
    builds.currentTargetId,
  ]);
  const onOpenWorkspacePreview = useCallback(
    (previewId: string, wsId: string) => {
      builds.navigate(previewId, wsId);
    },
    [builds],
  );
  // Sessions and projects named in the chat, by their names as they are now;
  // recomputed only when one of those names changes.
  const namesKey = [...workspaces, ...projects].map((x) => `${x.id}\t${x.name}`).join("\n");
  const sessionLinks = useMemo(() => {
    const names = new Map(namesKey.split("\n").map((l) => l.split("\t") as [string, string]));
    return { nameOf: (id: string) => names.get(id) };
  }, [namesKey]);
  const [archiveId, onArchiveProject] = useState<string>();
  const archiving = archiveId
    ? projects.find((p) => p.id === archiveId && p.archivedAt == null)
    : undefined;
  const onRestoreProject = useCallback(
    (projectId: string) => archiveProject(projectId, false),
    [archiveProject],
  );

  // Close the overlay sidebar when opening Board, matching prior panel behavior.
  const toggleBoard = useCallback(() => {
    if (!activeProject) return;
    closeAgentPopover();
    closeStatusSurface();
    setSidebarOpen(false);
    if (boardProjectId === activeProject.id) closeBoard();
    else openBoard(activeProject.id);
  }, [
    activeProject,
    boardProjectId,
    closeAgentPopover,
    closeStatusSurface,
    openBoard,
    closeBoard,
    setSidebarOpen,
  ]);

  const selectInbox = useMemo(() => createInboxSelector(projects), [projects]);
  const inbox = useMemo(() => selectInbox(workspaces), [selectInbox, workspaces]);
  const [continuous, setContinuous] = useState(false);
  const { boardObjectiveId, boardTaskId } = overlays;
  const reviewing = inbox.review.some(
    (r) =>
      r.projectId === boardProjectId &&
      r.objectiveId === boardObjectiveId &&
      r.taskId === boardTaskId,
  );
  const checking =
    continuous &&
    isReviewRunning(
      projects.find((p) => p.id === boardProjectId)?.team?.reviews?.[
        `${boardObjectiveId}/${boardTaskId}`
      ],
    );
  useEffect(() => {
    if (!continuous) return;
    if (!boardProjectId) {
      setContinuous(false);
      return;
    }
    if (server.snapshot !== "current" || reviewing || checking) return;
    const next = inbox.review[0];
    if (next) openBoard(next.projectId, next.objectiveId, next.taskId);
    else {
      setContinuous(false);
      setNotice("当前没有其他待验收任务。");
    }
  }, [
    continuous,
    boardProjectId,
    reviewing,
    checking,
    server.snapshot,
    inbox.review,
    openBoard,
    setNotice,
  ]);
  const openInboxItem = (row: InboxItem) => {
    if (server.snapshot !== "current") return;
    closeStatusSurface();
    setSidebarOpen(false);
    if ("workspaceId" in row) {
      enterSession(row.workspaceId);
    } else if (row.view) {
      goHome(row.projectId, {
        view: row.view,
        goal: row.objectiveId || undefined,
        task: row.taskId,
      });
    } else {
      openBoard(row.projectId, row.objectiveId, row.taskId, row.decisionId);
    }
  };

  const handleToggleSidebar = useCallback(() => {
    if (wb.layout.sidebarOverlay) {
      setSidebarOpen((open) => !open);
    } else {
      wb.toggleSidebarCollapsed();
    }
  }, [wb, setSidebarOpen]);

  // Mobile header rail items: consolidated Files (with dirty badge) + Board.
  const mobileRailItems = useMemo<RailItem[]>(() => {
    if (!activeWs) return [];
    const items: RailItem[] = [
      ...(activeProject
        ? [
            {
              id: "board",
              label: `${activeProject.name} 的目标`,
              icon: "board" as const,
              page: true,
              active: boardProjectId === activeProject.id,
              onClick: toggleBoard,
            },
          ]
        : []),
      {
        id: "files",
        label: wb.diffFocusActive ? "重置文件视图" : "文件",
        icon: "files",
        active: wb.diffFocusActive || (wb.filesExpanded && sidebarOpen),
        badge: wb.explorerWs?.git?.dirty,
        onClick: () => {
          closeAgentPopover();
          const entered = wb.toggleDiffFocus();
          setSidebarOpen(entered);
        },
      },
    ];
    return items;
  }, [
    activeWs,
    activeProject,
    boardProjectId,
    wb,
    sidebarOpen,
    closeAgentPopover,
    setSidebarOpen,
    toggleBoard,
  ]);

  const boardAction = useMemo(() => {
    if (!activeProject) return undefined;
    return {
      label: `${activeProject.name} 的目标`,
      open: boardProjectId === activeProject.id,
      count: 0,
      onClick: toggleBoard,
    };
  }, [activeProject, boardProjectId, toggleBoard]);

  const { askAbout, quoteDialog } = useCodeQuote({
    activeWs,
    workspaces,
    getText,
    insertText,
    enterSession,
    revealComposer,
  });

  const openSourceFromDiff = useCallback(
    (tab: EditorTab, line?: number) => {
      if (!activeWs) return;
      wb.openDocument({
        document: {
          rootId: tab.document.rootId,
          path: tab.document.path,
          sourceWsId: tab.document.sourceWsId || activeWs.id,
          rootLabel: tab.document.rootLabel,
        },
        line,
        pin: true,
      });
    },
    [activeWs, wb],
  );

  const switchDiffComparison = useCallback(
    (tab: EditorTab, comparison: DiffComparison) => {
      if (!activeWs) return;
      wb.openDiff({
        rootId: tab.document.rootId,
        path: tab.document.path,
        oldPath: tab.oldPath,
        comparison,
        sourceWsId: tab.document.sourceWsId || activeWs.id,
        rootLabel: tab.document.rootLabel,
        pin: tab.pinned,
      });
    },
    [activeWs, wb],
  );

  // Close the overlay sidebar when selecting a workspace in overlay/phone mode.
  const handleSelectWorkspace = useCallback(
    (wsId: string) => {
      onSelectWorkspace(wsId);
      if (wb.layout.sidebarOverlay) setSidebarOpen(false);
    },
    [onSelectWorkspace, wb.layout.sidebarOverlay, setSidebarOpen],
  );

  // Track whether the current mobile document was opened from the sidebar drawer
  // so Back returns to the Files/Changes list for continuous diff review.
  const mobileOpenedFromDrawerRef = useRef(false);

  const wbFileOpener = wb.fileOpener;
  const chatFileOpener = useMemo(() => {
    const wrapped = new Map<string, (raw: string) => void>();
    return (wsId: string) => {
      let fn = wrapped.get(wsId);
      if (!fn) {
        const inner = wbFileOpener(wsId);
        fn = (raw: string) => {
          mobileOpenedFromDrawerRef.current = false;
          inner(raw);
        };
        wrapped.set(wsId, fn);
      }
      return fn;
    };
  }, [wbFileOpener]);

  const filesPaneStyle = !wb.filesExpanded
    ? { flex: "0 0 auto" }
    : wb.workspacesExpanded
      ? { flex: `${Math.round(wb.filesRatio * 1000)} 1 0px` }
      : { flex: "1 1 0px" };

  const sidebarPanes = explorerWs
    ? {
        workspacesExpanded: wb.workspacesExpanded,
        filesExpanded: wb.filesExpanded,
        filesRatio: wb.filesRatio,
        filesDocked: wb.filesDocked,
        isPhone: wb.layout.isPhone,
        onToggleWorkspaces: wb.toggleWorkspacesExpanded,
        onFilesRatioChange: wb.setFilesRatio,
        onFilesDockedChange: wb.setFilesDocked,
        onResetFilesRatio: wb.resetFilesRatio,
        filesPane: (
          <FilesPane
            wsId={explorerWs.id}
            wsName={explorerWs.name}
            dirtyHint={explorerWs.git?.dirty ?? 0}
            branchHint={explorerWs.git?.branch ?? null}
            expanded={wb.filesExpanded}
            filter={wb.filesFilter}
            changesScope={wb.changesScope}
            activeRoot={wb.explorerRoot}
            onSelectRoot={wb.selectExplorerRoot}
            roots={wb.roots}
            rootsApiSupported={wb.rootsApiSupported}
            activeTab={wb.activeTab}
            expandedDirectories={wb.group.expandedDirectories}
            revealRequest={wb.revealRequest}
            onToggleExpanded={wb.toggleFilesExpanded}
            onToggleFilter={wb.toggleFilesFilter}
            onChangeScope={wb.setChangesScope}
            onExpandedChange={wb.setExpandedDirectories}
            onOpenFile={({ root, relPath, pin }) => {
              mobileOpenedFromDrawerRef.current = true;
              wb.openDocument({
                document: {
                  rootId: root.id,
                  path: relPath,
                  sourceWsId: explorerWs.id,
                  rootLabel: root.label,
                },
                pin,
              });
              if (wb.layout.sidebarOverlay) setSidebarOpen(false);
            }}
            onOpenDiff={({ root, file, comparison, against, branchBase, pin }) => {
              mobileOpenedFromDrawerRef.current = true;
              wb.openDiff({
                rootId: root.id,
                path: file.path,
                oldPath: file.oldPath,
                status: file.status,
                added: file.added,
                removed: file.removed,
                comparison,
                against,
                branchBase,
                sourceWsId: explorerWs.id,
                rootLabel: root.label,
                pin,
              });
              if (wb.layout.sidebarOverlay) setSidebarOpen(false);
            }}
            onOpenQuickOpen={wb.openQuickOpen}
            refreshTick={wb.explorerRefreshSeq}
            onRefreshChanges={() => {
              wb.bumpDiffRefresh();
              viewWorkspace(explorerWs.id, true);
            }}
            rememberKnownFiles={wb.rememberKnownFiles}
            style={filesPaneStyle}
          />
        ),
      }
    : undefined;

  const showSidebarHandle = !wb.layout.sidebarOverlay && !wb.sidebarCollapsed;
  const showSplitHandle = wb.layout.showEditor && wb.layout.showChat;
  const sidebarVisible = wb.layout.sidebarOverlay ? sidebarOpen : !wb.sidebarCollapsed;
  const chatStyle =
    wb.layout.showEditor && wb.layout.showChat && wb.layout.canSplit
      ? { width: wb.layout.chatWidth, flex: "0 0 auto" }
      : undefined;

  const renderSession = () => {
    return (
      <>
        <TitleBar
          onHome={() => goHome()}
          projectName={activeProject?.name ?? activeWs?.project}
          workspaceName={activeWs?.name}
          activeRoot={wb.activeRoot}
          hasActiveWorkspace={Boolean(activeWs)}
          sidebarVisible={sidebarVisible}
          onToggleSidebar={handleToggleSidebar}
          onOpenQuickOpen={wb.openQuickOpen}
          tabsCount={wb.group.tabs.length}
          canSplit={wb.layout.canSplit}
          effectiveMode={wb.layout.effectiveMode}
          chatUnread={activeWs?.unread ?? 0}
          onSetLayoutMode={wb.setLayoutMode}
          boardAction={boardAction}
        />

        <div className="app-body">
          {wb.layout.sidebarOverlay && (sidebarOpen || sidebarShield) && (
            <div
              className={`sidebar-overlay is-overlay${sidebarOpen ? "" : " closing"}`}
              onClick={() => setSidebarOpen(false)}
            />
          )}

          <SidebarShell
            open={sidebarOpen}
            overlay={wb.layout.sidebarOverlay}
            collapsed={wb.sidebarCollapsed}
            width={wb.layout.sidebarWidth}
          >
            <button
              type="button"
              className="home-return"
              aria-label="返回项目工作台"
              onClick={() => goHome()}
            >
              <Icon name="chevronLeft" /> 项目工作台
            </button>
            <button
              type="button"
              className="inbox-trigger"
              aria-haspopup="dialog"
              aria-expanded={statusSurface?.mode === "inbox"}
              onClick={(e) => {
                closeAgentPopover();
                const anchor = e.currentTarget;
                setStatusSurface((cur) =>
                  cur?.mode === "inbox" ? null : { mode: "inbox", anchor, placement: "header" },
                );
              }}
            >
              <Icon name="checklist" />
              待办中心
              {server.snapshot === "stale" && <span className="inbox-stale">离线</span>}
              <span className={`inbox-count${inbox.count ? " has-items" : ""}`} aria-live="polite">
                {server.snapshot === "loading" ? "…" : inbox.count}
              </span>
            </button>
            <Sidebar
              directory={directory}
              activeWsId={activeWsId}
              connected={connected}
              groupOverrides={groupOverrides}
              finishedStatus={finishedStatus}
              searchQuery={searchQuery}
              searchHits={searchHits}
              systemStatus={systemStatus}
              accounts={accounts}
              defaultAccount={defaultAccount}
              sidebarWidth={wb.layout.sidebarWidth}
              statusOpen={statusSurface?.mode === "status"}
              statusButtonRef={statusButtonRef}
              onOpenStatus={toggleStatusSurface}
              previewCount={import.meta.env.DEV ? 0 : builds.distinctPreviews.length}
              previewActive={builds.isPreview}
              previewPending={builds.pendingPreviewIndicator}
              previewsOpen={
                statusSurface?.placement === "sidebar" && statusSurface.mode === "previews"
              }
              previewButtonRef={footerPreviewButtonRef}
              onOpenPreviews={import.meta.env.DEV ? undefined : toggleFooterPreviews}
              workspacePreviews={import.meta.env.DEV ? undefined : workspacePreviews}
              onOpenWorkspacePreview={import.meta.env.DEV ? undefined : onOpenWorkspacePreview}
              onSelect={handleSelectWorkspace}
              onDelete={onDeleteWorkspace}
              onDeleteProject={askDeleteProject}
              onToggleGroup={toggleGroup}
              onSearchChange={setSearchQuery}
              onJump={search.openHit}
              historySearch={search}
              onCreate={onCreateWorkspace}
              onCreateIn={onCreateWorkspaceIn}
              onReplayDemo={onReplayDemo}
              onPurgeArchived={onPurgeArchived}
              onArchiveProject={onArchiveProject}
              onRenameProject={renameProject}
              onRestoreProject={onRestoreProject}
              onDebugSnapshot={takeSnapshot}
              onSetDefaultAccount={setDefaultAccount}
              panes={sidebarPanes}
            />
          </SidebarShell>

          {showSidebarHandle && (
            <div
              className="resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整侧栏宽度"
              aria-valuemin={SIDEBAR_MIN}
              aria-valuemax={wb.layout.maxSidebarWidth}
              aria-valuenow={wb.layout.sidebarWidth}
              tabIndex={0}
              onPointerDown={wb.onSidebarResizeStart}
              onDoubleClick={wb.resetSidebarWidth}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  wb.adjustSidebarWidth(-16);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  wb.adjustSidebarWidth(16);
                } else if (e.key === "Home") {
                  e.preventDefault();
                  wb.resetSidebarWidth();
                }
              }}
            />
          )}

          <div className="workbench-main">
            {wb.layout.showEditor && wb.activeTab && activeWs && (
              <LazyView name="编辑器">
                <EditorStage
                  wsId={wb.diffWsId ?? activeWs.id}
                  tabs={wb.group.tabs}
                  activeTab={wb.activeTab}
                  roots={wb.roots}
                  rootsApiSupported={wb.rootsApiSupported}
                  isPhone={wb.layout.isPhone}
                  canSplit={wb.layout.canSplit}
                  effectiveMode={wb.layout.effectiveMode}
                  chatUnread={activeWs.unread ?? 0}
                  activeSessionName={activeWs.name}
                  diffRefreshSeq={wb.diffRefreshSeq}
                  onActivateTab={wb.activateTab}
                  onPinTab={wb.pinTab}
                  onCloseTab={wb.closeTab}
                  onCloseOtherTabs={wb.closeOtherTabs}
                  onSetTabMode={wb.setTabMode}
                  onSetLayoutMode={wb.setLayoutMode}
                  onMobileBack={() => {
                    wb.setLayoutMode("chat");
                    if (mobileOpenedFromDrawerRef.current || wb.diffFocusActive) {
                      setSidebarOpen(true);
                    }
                  }}
                  onOpenRef={wb.openFileRef}
                  onOpenSourceFromDiff={openSourceFromDiff}
                  onSwitchDiffComparison={switchDiffComparison}
                  onRevealInExplorer={wb.revealInExplorer}
                  onAsk={askAbout}
                />
              </LazyView>
            )}

            {showSplitHandle && (
              <div
                className="resize-handle wb-split-handle"
                role="separator"
                aria-orientation="vertical"
                aria-label="调整编辑器与聊天宽度"
                aria-valuemin={CHAT_MIN}
                aria-valuemax={wb.layout.maxChatWidth}
                aria-valuenow={wb.layout.chatWidth}
                tabIndex={0}
                onPointerDown={wb.onChatResizeStart}
                onDoubleClick={wb.resetChatWidth}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    wb.adjustChatWidth(16);
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    wb.adjustChatWidth(-16);
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    wb.resetChatWidth();
                  }
                }}
              />
            )}

            {/* Chat stays mounted across Chat-only, Split, Editor-only, and mobile
                full-screen document view so drafts, scroll, and streams survive. */}
            <div
              className={`main-panel${wb.layout.showChat ? "" : " wb-pane-hidden"}${wb.layout.showEditor && wb.layout.showChat && wb.layout.chatWidth <= 640 ? " main-panel-narrow" : ""}`}
              style={chatStyle}
              aria-hidden={!wb.layout.showChat || undefined}
            >
              {activeWs ? (
                <>
                  <WorkspaceHeader
                    activeWs={activeWs}
                    server={server}
                    headerRef={headerRef}
                    setSidebarOpen={setSidebarOpen}
                    onToggleSidebar={handleToggleSidebar}
                    overlays={overlays}
                    railItems={mobileRailItems}
                    boardAction={boardAction}
                    openTabsCount={!wb.layout.showEditor ? wb.group.tabs.length : 0}
                    onShowEditor={() => wb.setLayoutMode(wb.layout.canSplit ? "split" : "editor")}
                    narrowChat={
                      wb.layout.showEditor && wb.layout.showChat && wb.layout.chatWidth <= 500
                    }
                    builds={builds}
                    previewSwitcherOpen={
                      statusSurface?.placement === "header" && statusSurface.mode === "previews"
                    }
                    previewTriggerRef={headerPreviewButtonRef}
                    onOpenPreviewSwitcher={toggleHeaderPreviews}
                  />
                  <SearchNavigation
                    search={search}
                    onShowResults={() => {
                      if (!wb.workspacesExpanded) wb.toggleWorkspacesExpanded();
                      if (!sidebarVisible) handleToggleSidebar();
                    }}
                  />
                  <Transcript
                    activeWs={activeWs}
                    server={server}
                    picks={picks}
                    handleQuote={handleQuote}
                    openWorkspace={openWorkspace}
                    openAgentFromChat={openAgentFromChat}
                    messagesContainerRef={messagesContainerRef}
                    scroll={scroll}
                    fileOpener={chatFileOpener}
                  />
                </>
              ) : (
                <>
                  <div
                    className={`empty-header${builds.isPreview ? " is-preview-mode" : " mobile-only"}`}
                  >
                    <button
                      type="button"
                      className="mobile-menu-btn"
                      aria-label="打开菜单"
                      onClick={handleToggleSidebar}
                    >
                      <Icon name="menu" />
                    </button>
                    <span className="empty-header-title">Hienteam</span>
                    {builds.isPreview && (
                      <PreviewHeaderControl
                        builds={builds}
                        switcherOpen={
                          statusSurface?.placement === "header" && statusSurface.mode === "previews"
                        }
                        triggerRef={headerPreviewButtonRef}
                        onOpenSwitcher={toggleHeaderPreviews}
                      />
                    )}
                  </div>
                  <div className="empty-state">
                    {workspaces.length === 0 ? (
                      <div className="empty-state-card">
                        <p className="empty-state-text">暂无工作区</p>
                        <button
                          type="button"
                          className="btn-primary empty-state-cta"
                          onClick={onCreateWorkspace}
                        >
                          <Icon name="plus" />
                          <span>新建工作区</span>
                        </button>
                      </div>
                    ) : (
                      "请选择工作区。"
                    )}
                  </div>
                </>
              )}
              {activeWs &&
                activeProject &&
                activeProject.archivedAt == null &&
                !activeWs.archivedAt &&
                !server.isFixture && (
                  <ProjectPrompts
                    key={activeWs.id}
                    projectId={activeProject.id}
                    target={activeWs.name}
                    ready={server.snapshot === "current"}
                    append={(value) => {
                      const before = getText(activeWs.id);
                      insertText(activeWs.id, before ? before + "\n\n" + value : value);
                      revealComposer();
                    }}
                  />
                )}
              <Composer
                activeWs={activeWs}
                server={server}
                composer={composer}
                picks={picks}
                textareaRef={textareaRef}
                setNotice={setNotice}
              />
            </div>
          </div>
        </div>

        {wb.quickOpenOpen && activeWs && (
          <LazyView name="快速打开">
            <QuickOpen
              wsId={activeWs.id}
              roots={wb.roots}
              activeRoot={wb.explorerRoot}
              rootsApiSupported={wb.rootsApiSupported}
              recentTabs={wb.group.tabs}
              knownFilesByRoot={wb.knownFilesByRoot}
              onSelect={({ root, relPath, line, endLine, pin }) => {
                wb.openDocument({
                  document: {
                    rootId: root.id,
                    path: relPath,
                    sourceWsId: activeWs.id,
                    rootLabel: root.label,
                  },
                  line,
                  endLine,
                  pin,
                });
                wb.closeQuickOpen();
              }}
              onClose={wb.closeQuickOpen}
            />
          </LazyView>
        )}
      </>
    );
  };

  if (server.loginRequired) {
    return (
      <div className="dialog-overlay">
        <section className="dialog" role="alertdialog" aria-labelledby="session-expired">
          <h1 id="session-expired" className="dialog-title">
            请重新登录
          </h1>
          <p className="dialog-body">登录状态已失效。请在新标签页登录，然后回到这里继续。</p>
          <div className="dialog-actions">
            <a
              className="btn-primary"
              href={builds.isPreview ? "../../login" : "./login"}
              target="_blank"
              rel="noopener noreferrer"
            >
              重新登录
            </a>
          </div>
        </section>
      </div>
    );
  }

  return (
    <SessionLinkContext.Provider value={sessionLinks}>
      <div className="app" ref={appRef}>
        <UiBuilds builds={builds} />
        {quoteDialog}
        {archiving && (
          <ArchiveReport
            key={archiving.id}
            project={archiving}
            issues={server.issues[archiving.id]}
            ready={server.snapshot === "current"}
            close={() => onArchiveProject(undefined)}
            confirm={() => {
              archiveProject(archiving.id, true);
              onArchiveProject(undefined);
            }}
          />
        )}
        <Notices overlays={overlays} server={server} />
        {!!systemStatus?.health?.saves.failures.length && (
          <SaveWarning
            failures={systemStatus.health.saves.failures}
            nameOf={(id) => workspaces.find((ws) => ws.id === id)?.name ?? id}
          />
        )}
        {atHome ? (
          <ProjectHome
            projects={projects}
            groups={directory.groups}
            project={homeProject}
            workspaces={workspaces}
            inbox={inbox}
            snapshot={server.snapshot}
            fixture={server.isFixture}
            position={homePosition}
            onSource={(source) => {
              if (source.kind === "message") jumpToMessage(source.workspaceId, source.messageId);
              else if (homeProject)
                openBoard(homeProject.id, undefined, undefined, undefined, source.issueId);
            }}
            onProject={goHome}
            onBoard={openBoard}
            onSession={enterSession}
            onItem={openInboxItem}
            onCreate={onCreateWorkspace}
            onStatus={(anchor) =>
              setStatusSurface((cur) =>
                cur?.mode === "status" ? null : { mode: "status", anchor, placement: "sidebar" },
              )
            }
          />
        ) : (
          renderSession()
        )}
        <StatusPopover
          open={statusSurface !== null}
          mode={statusSurface?.mode ?? "status"}
          anchor={statusSurface?.anchor ?? null}
          placement={statusSurface?.placement ?? "sidebar"}
          onClose={closeStatusSurface}
          onRefreshPreviews={() => void builds.refresh()}
        >
          {statusSurface?.mode === "inbox" ? (
            <InboxList inbox={inbox} snapshot={server.snapshot} onOpen={openInboxItem} />
          ) : statusSurface?.mode === "previews" ? (
            <PreviewsList
              builds={builds}
              workspaces={workspaces}
              projects={projects}
              onClose={closeStatusSurface}
            />
          ) : (
            <StatusDetails
              status={systemStatus}
              connected={connected}
              accounts={accounts}
              defaultAccount={defaultAccount}
              onSetDefault={setDefaultAccount}
            />
          )}
        </StatusPopover>

        <AppOverlays
          overlays={overlays}
          reviewQueue={
            (reviewing || checking) && !server.isFixture
              ? {
                  active: continuous,
                  toggle: setContinuous,
                  left: inbox.review.length + Number(checking),
                }
              : undefined
          }
          askArchive={onArchiveProject}
          server={server}
          activeWs={activeWs}
          openWorkspace={atHome ? enterSession : openWorkspace}
          composer={composer}
        />
      </div>
    </SessionLinkContext.Provider>
  );
}
