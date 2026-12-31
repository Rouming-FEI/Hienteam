import { lazy, useEffect, useRef, useState } from "react";
import { RootPicker } from "./RootPicker";
import { Icon } from "../panels/Icon";
import { AnchoredMenu } from "../shell/AnchoredMenu";
import { LazyView } from "../shell/LazyView";
import type { ChangedFile } from "../panels/ChangesView";
import type {
  ChangesScope,
  DiffComparison,
  EditorTab,
  FileRootDescriptor,
  FilesFilter,
} from "./model";
import type { ExplorerChangesSummary } from "./ExplorerView";
import type { RevealRequest } from "./useWorkbench";

// Lazy-loaded so fresh Chat-only boots (with Files collapsed) download ZERO
// Explorer / FileIcon / ChangesView chunks.
const ExplorerView = lazy(async () => ({
  default: (await import("./ExplorerView")).ExplorerView,
}));

export interface FilesPaneProps {
  wsId: string | null;
  wsName: string | null;
  dirtyHint: number;
  branchHint: string | null;
  expanded: boolean;
  filter: FilesFilter;
  changesScope: ChangesScope;
  activeRoot: FileRootDescriptor | null;
  roots: FileRootDescriptor[];
  onSelectRoot: (root: FileRootDescriptor) => void;
  rootsApiSupported: boolean;
  activeTab: EditorTab | null;
  expandedDirectories: string[];
  revealRequest: RevealRequest | null;
  onToggleExpanded: () => void;
  onToggleFilter: () => void;
  onChangeScope: (scope: ChangesScope) => void;
  onExpandedChange: (dirs: string[]) => void;
  onOpenFile: (params: { root: FileRootDescriptor; relPath: string; pin: boolean }) => void;
  onOpenDiff: (params: {
    root: FileRootDescriptor;
    file: ChangedFile;
    comparison: DiffComparison;
    against?: string;
    branchBase?: string | null;
    pin: boolean;
  }) => void;
  onOpenQuickOpen: () => void;
  refreshTick: number;
  onRefreshChanges: () => void;
  rememberKnownFiles: (rootId: string, paths: string[]) => void;
  style?: React.CSSProperties;
}

function scopeChipLabel(scope: ChangesScope, branchBase: string | null): string {
  switch (scope) {
    case "local":
      return "本地";
    case "staged":
      return "已暂存";
    case "unstaged":
      return "未暂存";
    case "untracked":
      return "未跟踪";
    case "branch":
      return branchBase ? `对比 ${branchBase.replace(/^origin\//, "")}` : "分支";
  }
}

export function FilesPane({
  wsId,
  wsName,
  dirtyHint,
  branchHint,
  expanded,
  filter,
  changesScope,
  activeRoot,
  roots,
  onSelectRoot,
  rootsApiSupported,
  activeTab,
  expandedDirectories,
  revealRequest,
  onToggleExpanded,
  onToggleFilter,
  onChangeScope,
  onExpandedChange,
  onOpenFile,
  onOpenDiff,
  onOpenQuickOpen,
  refreshTick,
  onRefreshChanges,
  rememberKnownFiles,
  style,
}: FilesPaneProps) {
  const [collapseTick, setCollapseTick] = useState(0);
  const [summary, setSummary] = useState<ExplorerChangesSummary | null>(null);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const scopeBtnRef = useRef<HTMLButtonElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  // Reset cached summary when switching checkout so stale counts never linger.
  const rootKey = `${wsId ?? ""}:${activeRoot?.id ?? ""}`;
  const prevRootKeyRef = useRef(rootKey);
  useEffect(() => {
    if (prevRootKeyRef.current !== rootKey) {
      prevRootKeyRef.current = rootKey;
      setSummary(null);
    }
  }, [rootKey]);

  const effectiveScope: ChangesScope = summary && !summary.localSupported ? "branch" : changesScope;

  // Displayed change count: deduplicated Local/selected scope count once loaded,
  // lightweight ws.git.dirty summary while Files stays collapsed.
  const activeCount = (() => {
    if (expanded && summary?.localLoaded) {
      if (filter === "changes") {
        if (effectiveScope === "branch") return summary.counts.branch ?? summary.counts.local;
        if (effectiveScope === "staged") return summary.counts.staged;
        if (effectiveScope === "unstaged") return summary.counts.unstaged;
        if (effectiveScope === "untracked") return summary.counts.untracked;
      }
      return summary.counts.local;
    }
    return dirtyHint;
  })();

  const changesActive = expanded && filter === "changes";
  const branchLabel = activeRoot?.branch ?? branchHint;
  const headerTitle = activeRoot
    ? `${activeRoot.path}${wsName ? ` · ${wsName}` : ""}${branchLabel ? ` (${branchLabel})` : ""}`
    : (wsName ?? "文件");

  return (
    <section
      className={`sidebar-pane sidebar-files-pane${expanded ? " is-expanded" : " is-collapsed"}`}
      aria-label="文件"
      style={style}
    >
      <div className="sidebar-pane-header">
        <button
          type="button"
          className="sidebar-pane-toggle"
          aria-expanded={expanded}
          title={headerTitle}
          onClick={onToggleExpanded}
        >
          <span className={`explorer-caret${expanded ? " open" : ""}`} aria-hidden="true">
            ▸
          </span>
          <span className="sidebar-pane-title">文件</span>
          {!changesActive && branchLabel && (
            <span className="sidebar-pane-meta">{branchLabel}</span>
          )}
        </button>

        {changesActive && (
          <div className="sidebar-menu-anchor">
            <button
              ref={scopeBtnRef}
              type="button"
              className="files-scope-trigger"
              aria-haspopup="menu"
              aria-expanded={scopeMenuOpen}
              title="切换对比范围"
              onClick={() => {
                setMoreMenuOpen(false);
                setScopeMenuOpen((o) => !o);
              }}
            >
              <span>{scopeChipLabel(effectiveScope, summary?.branchBase ?? null)}</span>
              <Icon name="chevronDown" />
            </button>
            <AnchoredMenu
              open={scopeMenuOpen}
              anchorRef={scopeBtnRef}
              align="start"
              ariaLabel="对比范围"
              onClose={() => setScopeMenuOpen(false)}
            >
              <div className="sidebar-menu-heading">对比</div>
              {(!summary || summary.localSupported) && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={effectiveScope === "local"}
                  className={effectiveScope === "local" ? "is-checked" : undefined}
                  onClick={() => {
                    onChangeScope("local");
                    setScopeMenuOpen(false);
                  }}
                >
                  <span className="sidebar-menu-check">
                    {effectiveScope === "local" ? "✓" : ""}
                  </span>
                  <span className="sidebar-menu-label">本地变更</span>
                  {summary?.localLoaded && (
                    <span className="sidebar-menu-count">{summary.counts.local}</span>
                  )}
                </button>
              )}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={effectiveScope === "branch"}
                className={effectiveScope === "branch" ? "is-checked" : undefined}
                onClick={() => {
                  onChangeScope("branch");
                  setScopeMenuOpen(false);
                }}
              >
                <span className="sidebar-menu-check">{effectiveScope === "branch" ? "✓" : ""}</span>
                <span className="sidebar-menu-label">
                  {summary?.branchBase ? `分支对比 ${summary.branchBase}` : "分支变更"}
                </span>
                {summary?.counts.branch != null && (
                  <span className="sidebar-menu-count">{summary.counts.branch}</span>
                )}
              </button>
              {(!summary || summary.localSupported) && (
                <>
                  <div className="sidebar-menu-sep" />
                  <div className="sidebar-menu-heading">本地范围</div>
                  {(
                    [
                      ["staged", "已暂存", summary?.counts.staged],
                      ["unstaged", "未暂存", summary?.counts.unstaged],
                      ["untracked", "未跟踪", summary?.counts.untracked],
                    ] as const
                  ).map(([id, label, count]) => (
                    <button
                      key={id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectiveScope === id}
                      className={effectiveScope === id ? "is-checked" : undefined}
                      onClick={() => {
                        onChangeScope(id);
                        setScopeMenuOpen(false);
                      }}
                    >
                      <span className="sidebar-menu-check">{effectiveScope === id ? "✓" : ""}</span>
                      <span className="sidebar-menu-label">{label}</span>
                      {summary?.localLoaded && <span className="sidebar-menu-count">{count}</span>}
                    </button>
                  ))}
                </>
              )}
            </AnchoredMenu>
          </div>
        )}

        <div className="sidebar-pane-actions">
          <button
            type="button"
            className={`files-changes-toggle${changesActive ? " is-active" : ""}`}
            aria-pressed={changesActive}
            aria-label={
              activeCount > 0 ? `仅显示变更文件，共 ${activeCount} 个文件` : "仅显示变更文件"
            }
            title={changesActive ? "显示全部文件" : "仅显示变更文件"}
            onClick={onToggleFilter}
          >
            <Icon name="changes" />
            {activeCount > 0 && (
              <span className="files-changes-count">
                {activeCount}
                {summary?.truncated ? "+" : ""}
              </span>
            )}
          </button>

          {expanded && (
            <>
              <button
                type="button"
                className="sidebar-pane-icon-btn"
                aria-label="快速打开"
                title="快速打开 (⌘P / Ctrl+P)"
                onClick={onOpenQuickOpen}
              >
                <Icon name="search" />
              </button>
              <div className="sidebar-menu-anchor">
                <button
                  ref={moreBtnRef}
                  type="button"
                  className="sidebar-pane-icon-btn"
                  aria-label="更多文件操作"
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  title="更多操作"
                  onClick={() => {
                    setScopeMenuOpen(false);
                    setMoreMenuOpen((o) => !o);
                  }}
                >
                  <Icon name="more" />
                </button>
                <AnchoredMenu
                  open={moreMenuOpen}
                  anchorRef={moreBtnRef}
                  align="end"
                  ariaLabel="文件操作"
                  onClose={() => setMoreMenuOpen(false)}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onRefreshChanges();
                    }}
                  >
                    <span className="sidebar-menu-label">刷新</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setCollapseTick((t) => t + 1);
                    }}
                  >
                    <span className="sidebar-menu-label">折叠全部文件夹</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenQuickOpen();
                    }}
                  >
                    <span className="sidebar-menu-label">快速打开…</span>
                    <span className="sidebar-menu-kbd">Ctrl/⌘+P</span>
                  </button>
                </AnchoredMenu>
              </div>
            </>
          )}
        </div>
      </div>

      {expanded && wsId && (
        <div className="sidebar-pane-body">
          <RootPicker
            label="浏览目录"
            roots={roots}
            selected={activeRoot}
            onSelect={onSelectRoot}
          />
          <LazyView name="文件树">
            <ExplorerView
              wsId={wsId}
              root={activeRoot}
              rootsApiSupported={rootsApiSupported}
              activeTab={activeTab}
              filter={filter}
              changesScope={changesScope}
              dirtyHint={dirtyHint}
              refreshTick={refreshTick}
              collapseTick={collapseTick}
              expandedDirectories={expandedDirectories}
              onExpandedChange={onExpandedChange}
              revealRequest={revealRequest}
              onOpenFile={onOpenFile}
              onOpenDiff={onOpenDiff}
              rememberKnownFiles={rememberKnownFiles}
              onChangesSummary={setSummary}
            />
          </LazyView>
        </div>
      )}
    </section>
  );
}
