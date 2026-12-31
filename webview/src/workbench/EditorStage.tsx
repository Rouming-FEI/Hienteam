import { useCallback, useEffect, useRef, useState } from "react";
import { Shortcuts } from "../shell/Shortcuts";
import { copyText } from "../chat/clipboard";
import { parentDirOf } from "../documents/documentLinks";
import type { DocumentHeading } from "../documents/DocumentOutline";
import { useDocumentNavigation } from "../documents/useDocumentNavigation";
import { ChangeCount, type ChangedFile } from "../panels/ChangesView";
import { MobileOverlay } from "./MobileOverlay";
import { RootPicker } from "./RootPicker";
import type { WorkbenchController } from "./useWorkbench";
import { languageFor } from "../panels/CodeView";
import { Icon } from "../panels/Icon";
import { FileIcon } from "../panels/FileIcon";
import { AnchoredMenu } from "../shell/AnchoredMenu";
import { DocumentHost, type DocumentViewerOverrides } from "./DocumentHost";
import { EditorTabBar } from "./EditorTabBar";
import {
  EXTERNAL_ROOT_ID,
  fileBasename,
  resolveRootForPath,
  type CodeQuote,
  type DiffComparison,
  type DocumentViewMode,
  type EditorTab,
  type FileRootDescriptor,
  type WorkbenchLayoutMode,
} from "./model";

export interface EditorStageProps {
  wsId: string;
  tabs: EditorTab[];
  activeTab: EditorTab;
  roots: FileRootDescriptor[];
  rootsApiSupported: boolean;
  isPhone: boolean;
  canSplit: boolean;
  effectiveMode: WorkbenchLayoutMode;
  chatUnread: number;
  activeSessionName: string;
  diffRefreshSeq?: number;
  viewers?: DocumentViewerOverrides;
  onActivateTab: (tabId: string) => void;
  onPinTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOtherTabs: (tabId: string) => void;
  onSetTabMode: (tabId: string, mode: DocumentViewMode) => void;
  onSetLayoutMode: (mode: WorkbenchLayoutMode) => void;
  onMobileBack?: () => void;
  onOpenRef: WorkbenchController["openFileRef"];
  onOpenSourceFromDiff: (tab: EditorTab, line?: number) => void;
  onSwitchDiffComparison?: (tab: EditorTab, comparison: DiffComparison) => void;
  onRevealInExplorer: (rootId: string, relPath: string) => void;
  onAsk: (quote: CodeQuote) => void;
}

const COMPARISON_LABEL: Record<DiffComparison, string> = {
  staged: "HEAD → 暂存区",
  unstaged: "暂存区 → 工作区",
  untracked: "未跟踪",
  branch: "分支差异",
};

export function EditorStage({
  wsId,
  tabs,
  activeTab,
  roots,
  rootsApiSupported,
  isPhone,
  canSplit,
  effectiveMode,
  chatUnread,
  activeSessionName,
  diffRefreshSeq,
  viewers,
  onActivateTab,
  onPinTab,
  onCloseTab,
  onCloseOtherTabs,
  onSetTabMode,
  onSetLayoutMode,
  onMobileBack,
  onOpenRef,
  onOpenSourceFromDiff,
  onSwitchDiffComparison,
  onRevealInExplorer,
  onAsk,
}: EditorStageProps) {
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const tabRoot = roots.find((r) => r.id === activeTab.document.rootId);
  const nav = useDocumentNavigation(activeTab, tabRoot?.path, onOpenRef);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [headings, setHeadings] = useState<readonly DocumentHeading[]>([]);
  const [revision, setRevision] = useState(0);
  const [loadedRevision, setLoadedRevision] = useState(0);
  const [folder, setFolder] = useState(false);
  const [resolvedBranchBase, setResolvedBranchBase] = useState(activeTab.branchBase ?? null);
  const [resolvedChange, setResolvedChange] = useState<ChangedFile | null>();
  const change = resolvedChange === undefined ? activeTab : resolvedChange;
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [mobileTabsOpen, setMobileTabsOpen] = useState(false);
  const [compareMenuOpen, setCompareMenuOpen] = useState(false);
  const compareBtnRef = useRef<HTMLButtonElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setResolvedPath(null);
    setOutlineOpen(false);
    setHeadings([]);
    setFolder(false);
    setResolvedBranchBase(activeTab.branchBase ?? null);
    setResolvedChange(undefined);
    setCopiedPath(null);
    setMobileTabsOpen(false);
    setCompareMenuOpen(false);
  }, [activeTab.id, activeTab.branchBase]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const fullPath =
    resolvedPath ??
    activeTab.document.absPath ??
    (tabRoot ? `${tabRoot.path}/${activeTab.document.path}` : activeTab.document.path);

  const handleCopyPath = useCallback(
    (tab: EditorTab) => {
      const r = roots.find((x) => x.id === tab.document.rootId);
      const text =
        (tab.id === activeTab.id ? resolvedPath : null) ??
        tab.document.absPath ??
        (r ? `${r.path}/${tab.document.path}` : tab.document.path);
      void copyText(text).then((ok) => {
        if (!ok) return;
        if (copyTimer.current) clearTimeout(copyTimer.current);
        setCopiedPath(text);
        copyTimer.current = setTimeout(() => {
          copyTimer.current = null;
          setCopiedPath((cur) => (cur === text ? null : cur));
        }, 1500);
      });
    },
    [activeTab.id, resolvedPath, roots],
  );

  const handleReveal = useCallback(
    (tab: EditorTab) => {
      if (tab.document.external || tab.document.rootId === EXTERNAL_ROOT_ID) return;
      onRevealInExplorer(tab.document.rootId, tab.document.path);
    },
    [onRevealInExplorer],
  );

  const supportsPreviewToggle =
    !folder && (activeTab.kind === "markdown" || activeTab.kind === "html");
  const rawUrl = `api/file/raw?ws=${encodeURIComponent(activeTab.document.sourceWsId)}&path=${encodeURIComponent(fullPath)}`;
  const lang = languageFor(fullPath);
  const fileName =
    activeTab.document.path === "."
      ? (tabRoot?.label ?? fullPath)
      : fileBasename(activeTab.document.path);
  const dirPart = activeTab.document.path.includes("/")
    ? activeTab.document.path.slice(0, activeTab.document.path.lastIndexOf("/"))
    : "";

  const isExternal =
    !!activeTab.document.external || activeTab.document.rootId === EXTERNAL_ROOT_ID;
  const isCrossWorktree = !!activeTab.document.crossWorktree && !isExternal;
  const matched = resolveRootForPath(fullPath, roots);
  const rootName = matched && (fileBasename(matched.root.path) || "/");
  const shown = !matched
    ? fullPath
    : roots.length > 1
      ? matched.relPath === "."
        ? "/"
        : matched.relPath
      : matched.relPath === "."
        ? rootName
        : `${rootName === "/" ? "" : rootName}/${matched.relPath}`;
  const openPath = (path: string) => nav.navigate(activeTab.document.sourceWsId, { path });
  const navigation = (
    <div className="wb-breadcrumb" title={fullPath}>
      {(nav.back || nav.forward) && (
        <>
          <button
            className="fp-btn fp-icon-btn"
            aria-label={isPhone ? "上一个文件" : "返回"}
            disabled={!nav.back}
            onClick={nav.back}
          >
            <Icon name="chevronLeft" />
          </button>
          <button
            className="fp-btn fp-icon-btn"
            aria-label="前进"
            disabled={!nav.forward}
            onClick={nav.forward}
          >
            <Icon name="chevron" />
          </button>
        </>
      )}
      {activeTab.kind !== "diff" && (
        <button
          className="fp-btn fp-up"
          title="上级目录"
          disabled={fullPath === "/"}
          onClick={() => openPath(fullPath === "." ? ".." : parentDirOf(fullPath))}
        >
          <Icon name="up" />
        </button>
      )}
      <RootPicker
        label="文件夹"
        roots={roots}
        selected={matched?.root ?? null}
        onSelect={(root) => openPath(root.path)}
      />
      <span className="wb-crumb-path">
        <bdi>{shown}</bdi>
      </span>
      {activeTab.kind === "markdown" && activeTab.mode === "preview" && headings.length > 0 && (
        <button
          className="fp-btn fp-icon-btn"
          aria-label="大纲"
          title="大纲"
          aria-pressed={outlineOpen}
          onClick={() => setOutlineOpen((v) => !v)}
        >
          <Icon name="outline" />
        </button>
      )}
      {activeTab.kind !== "diff" && (
        <button
          className={`fp-btn fp-icon-btn${revision !== loadedRevision ? " is-spinning" : ""}`}
          title="刷新"
          aria-label="刷新"
          aria-busy={revision !== loadedRevision}
          onClick={() => setRevision((v) => v + 1)}
        >
          <Icon name="reload" />
        </button>
      )}
      {activeTab.kind === "diff" &&
        change &&
        change.added !== undefined &&
        change.removed !== undefined && (
          <ChangeCount added={change.added} removed={change.removed} />
        )}
    </div>
  );
  const mobileBack = onMobileBack ?? (() => onSetLayoutMode("chat"));

  return (
    <MobileOverlay
      enabled={isPhone}
      onDismiss={() => (mobileTabsOpen ? setMobileTabsOpen(false) : mobileBack())}
      className={`workbench-editor${isPhone ? " workbench-editor-mobile" : ""}`}
      label="编辑器"
    >
      {isPhone ? (
        <header className="wb-mobile-header">
          <button type="button" className="wb-mobile-back" aria-label="返回" onClick={mobileBack}>
            <Icon name="chevronLeft" />
          </button>
          <div className="wb-mobile-titles">
            <span className="wb-mobile-name">{fileName}</span>
            <span className="wb-mobile-sub">
              {isExternal
                ? "外部文件 · 只读"
                : [tabRoot?.branch, dirPart].filter(Boolean).join(" · ") || tabRoot?.label || ""}
            </span>
          </div>
          {supportsPreviewToggle && (
            <button
              type="button"
              className="fp-btn"
              onClick={() =>
                onSetTabMode(activeTab.id, activeTab.mode === "source" ? "preview" : "source")
              }
            >
              {activeTab.mode === "source" ? "预览" : "源码"}
            </button>
          )}
          {activeTab.kind === "diff" && change?.status !== "deleted" && (
            <button
              type="button"
              className="fp-btn"
              onClick={() => onOpenSourceFromDiff(activeTab)}
            >
              打开
            </button>
          )}
          <button
            type="button"
            className="wb-mobile-close"
            aria-label={`关闭 ${fileName}`}
            onClick={() => onCloseTab(activeTab.id)}
          >
            <Icon name="close" />
          </button>
        </header>
      ) : (
        <>
          <EditorTabBar
            tabs={tabs}
            activeTabId={activeTab.id}
            onActivate={onActivateTab}
            onPin={onPinTab}
            onClose={onCloseTab}
            onCloseOthers={onCloseOtherTabs}
            onCopyPath={handleCopyPath}
            onReveal={handleReveal}
          />
          <div className="wb-toolbar">
            {navigation}

            {isExternal && (
              <span className="wb-pill wb-pill-external" title="文件不在工作区目录内">
                外部文件 · 只读
              </span>
            )}
            {isCrossWorktree && (
              <span
                className="wb-pill wb-pill-worktree"
                title={`来自工作树：${activeTab.document.rootLabel ?? ""}`}
              >
                {activeTab.document.rootLabel ?? "其他工作树"}
              </span>
            )}
            {activeTab.kind === "diff" &&
              (() => {
                const cmp = activeTab.comparison ?? "branch";
                const branchBase = resolvedBranchBase;
                const pillLabel =
                  cmp === "branch" && branchBase
                    ? `对比 ${branchBase.replace(/^origin\//, "")}`
                    : COMPARISON_LABEL[cmp];
                const pillTitle =
                  cmp === "branch" && branchBase ? `分支对比：${branchBase}` : "切换差异对比";
                return onSwitchDiffComparison && cmp !== "untracked" ? (
                  <div className="sidebar-menu-anchor">
                    <button
                      ref={compareBtnRef}
                      type="button"
                      className="wb-pill wb-pill-diff wb-pill-btn"
                      aria-haspopup="menu"
                      aria-expanded={compareMenuOpen}
                      title={pillTitle}
                      onClick={() => setCompareMenuOpen((o) => !o)}
                    >
                      <span>{pillLabel}</span>
                      <Icon name="chevronDown" />
                    </button>
                    <AnchoredMenu
                      open={compareMenuOpen}
                      anchorRef={compareBtnRef}
                      align="start"
                      ariaLabel="差异对比"
                      onClose={() => setCompareMenuOpen(false)}
                    >
                      {(
                        [
                          ["unstaged", "未暂存（暂存区 → 工作区）"],
                          ["staged", "已暂存（HEAD → 暂存区）"],
                          ["branch", branchBase ? `分支差异（对比 ${branchBase}）` : "分支差异"],
                        ] as const
                      ).map(([option, label]) => {
                        const checked = cmp === option;
                        return (
                          <button
                            key={option}
                            type="button"
                            role="menuitemradio"
                            aria-checked={checked}
                            className={checked ? "is-checked" : undefined}
                            onClick={() => {
                              setCompareMenuOpen(false);
                              onSwitchDiffComparison(activeTab, option);
                            }}
                          >
                            <span className="sidebar-menu-check">{checked ? "✓" : ""}</span>
                            <span className="sidebar-menu-label">{label}</span>
                          </button>
                        );
                      })}
                    </AnchoredMenu>
                  </div>
                ) : (
                  <span className="wb-pill wb-pill-diff" title={pillTitle}>
                    {pillLabel}
                  </span>
                );
              })()}

            <div className="wb-toolbar-actions">
              {supportsPreviewToggle && (
                <button
                  type="button"
                  className="fp-btn"
                  onClick={() =>
                    onSetTabMode(activeTab.id, activeTab.mode === "source" ? "preview" : "source")
                  }
                >
                  {activeTab.mode === "source" ? "预览" : "源码"}
                </button>
              )}
              {activeTab.kind === "diff" && change?.status !== "deleted" && (
                <button
                  type="button"
                  className="fp-btn"
                  title="打开源文件"
                  onClick={() => onOpenSourceFromDiff(activeTab)}
                >
                  打开文件
                </button>
              )}
              <button
                type="button"
                className="fp-btn"
                title="复制路径"
                onClick={() => handleCopyPath(activeTab)}
              >
                {copiedPath === fullPath ? "已复制" : "复制"}
              </button>
              {activeTab.kind !== "diff" && !folder && (
                <a className="fp-btn" href={rawUrl} target="_blank" rel="noopener noreferrer">
                  原始文件
                </a>
              )}

              {effectiveMode === "editor" ? (
                <button
                  type="button"
                  className="fp-btn wb-chat-return"
                  title={`显示聊天（${activeSessionName}）`}
                  onClick={() => onSetLayoutMode(canSplit ? "split" : "chat")}
                >
                  <Icon name="sessions" />
                  <span>聊天</span>
                  {chatUnread > 0 && <span className="wb-chat-unread">{chatUnread}</span>}
                </button>
              ) : (
                <button
                  type="button"
                  className="fp-btn"
                  title="专注编辑器（隐藏聊天）"
                  aria-label="专注编辑器"
                  onClick={() => onSetLayoutMode("editor")}
                >
                  <Icon name="maximize" />
                </button>
              )}
              {effectiveMode === "split" && (
                <button
                  type="button"
                  className="fp-btn"
                  title="隐藏编辑器（保留标签页）"
                  aria-label="隐藏编辑器"
                  onClick={() => onSetLayoutMode("chat")}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {isPhone && navigation}
      {isPhone && mobileTabsOpen && (
        <div className="wb-mobile-tabs-sheet" role="menu" aria-label="已打开的标签页">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`wb-mobile-tab-row${t.id === activeTab.id ? " active" : ""}`}
            >
              <button
                type="button"
                className="wb-mobile-tab-pick"
                onClick={() => {
                  onActivateTab(t.id);
                  setMobileTabsOpen(false);
                }}
              >
                <FileIcon name={fileBasename(t.document.path)} />
                <span className="clip">{fileBasename(t.document.path)}</span>
              </button>
              <button
                type="button"
                className="wb-mobile-tab-del"
                aria-label={`关闭 ${fileBasename(t.document.path)}`}
                onClick={() => onCloseTab(t.id)}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
        </div>
      )}

      <DocumentHost
        wsId={wsId}
        tab={activeTab}
        roots={roots}
        rootsApiSupported={rootsApiSupported}
        diffRefreshSeq={diffRefreshSeq}
        viewers={viewers}
        onModeChange={(mode) => onSetTabMode(activeTab.id, mode)}
        onOpenRef={nav.navigate}
        initialScrollTop={nav.initialScrollTop}
        fragment={nav.fragment}
        onScrollChange={nav.saveScroll}
        outlineOpen={outlineOpen}
        onCloseOutline={() => setOutlineOpen(false)}
        onHeadingsChange={setHeadings}
        onFolderChange={setFolder}
        revision={revision}
        onOpenLineFromDiff={(line) => onOpenSourceFromDiff(activeTab, line)}
        onAsk={onAsk}
        onResolvedPath={setResolvedPath}
        onLoadEnd={setLoadedRevision}
        onResolvedBranchBase={(base, file) => {
          setResolvedBranchBase(base);
          setResolvedChange(file);
        }}
      />

      {isPhone ? (
        <footer className="wb-mobile-footer">
          <Shortcuts mobile />
          <button
            type="button"
            className="wb-mobile-foot-btn"
            onClick={() => onSetLayoutMode("chat")}
          >
            聊天
            {chatUnread > 0 && <span className="wb-chat-unread">{chatUnread}</span>}
          </button>
          <button
            type="button"
            className="wb-mobile-foot-btn"
            aria-expanded={mobileTabsOpen}
            onClick={() => setMobileTabsOpen((o) => !o)}
          >
            标签页 ({tabs.length})
          </button>
          <button
            type="button"
            className="wb-mobile-foot-btn"
            onClick={() => handleCopyPath(activeTab)}
          >
            {copiedPath === fullPath ? "已复制" : "复制"}
          </button>
        </footer>
      ) : (
        <footer className="wb-statusbar">
          <span className="wb-status-item">{lang ? lang.toUpperCase() : "文本"}</span>
          {tabRoot?.branch && <span className="wb-status-item">{tabRoot.branch}</span>}
          <span className="wb-status-spacer" />
          <span className="wb-status-item">{isExternal ? "外部文件 · 只读" : "只读"}</span>
        </footer>
      )}
    </MobileOverlay>
  );
}
