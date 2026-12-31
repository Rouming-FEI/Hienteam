import { Icon } from "../panels/Icon";
import { Shortcuts } from "./Shortcuts";
import { BrandMark } from "./Identity";
import {
  fileBasename,
  type FileRootDescriptor,
  type WorkbenchLayoutMode,
} from "../workbench/model";

export interface TitleBarProps {
  onHome?: () => void;
  projectName?: string;
  workspaceName?: string;
  activeRoot: FileRootDescriptor | null;
  hasActiveWorkspace: boolean;
  sidebarVisible: boolean;
  onToggleSidebar: () => void;
  onOpenQuickOpen: () => void;
  tabsCount: number;
  canSplit: boolean;
  effectiveMode: WorkbenchLayoutMode;
  chatUnread: number;
  onSetLayoutMode: (mode: WorkbenchLayoutMode) => void;
  boardAction?: { label: string; open: boolean; onClick: () => void };
}

export function TitleBar({
  onHome,
  projectName,
  workspaceName,
  activeRoot,
  hasActiveWorkspace,
  sidebarVisible,
  onToggleSidebar,
  onOpenQuickOpen,
  tabsCount,
  canSplit,
  effectiveMode,
  chatUnread,
  onSetLayoutMode,
  boardAction,
}: TitleBarProps) {
  const brandLabel = projectName || workspaceName || "Hienteam";
  const commandCenterLabel = activeRoot
    ? fileBasename(activeRoot.path)
    : hasActiveWorkspace
      ? projectName || workspaceName || "搜索文件…"
      : "搜索文件…";

  return (
    <header className="titlebar" aria-label="工作区标题栏">
      <div className="titlebar-left">
        {onHome && (
          <button
            type="button"
            className="titlebar-home"
            onClick={onHome}
            aria-label="项目工作台"
            title="返回项目工作台"
          >
            <BrandMark />
            Hienteam
          </button>
        )}
        <button
          type="button"
          className={`titlebar-icon-btn${sidebarVisible ? " is-active" : ""}`}
          aria-label="切换侧栏"
          aria-pressed={sidebarVisible}
          title={sidebarVisible ? "隐藏侧栏 (Ctrl/⌘+B)" : "显示侧栏 (Ctrl/⌘+B)"}
          onClick={onToggleSidebar}
        >
          <Icon name="sidebarLeft" />
        </button>
        <span className="titlebar-context clip" title={brandLabel}>
          {brandLabel}
        </span>
      </div>

      <div className="titlebar-center">
        <button
          type="button"
          className="titlebar-command-center"
          disabled={!hasActiveWorkspace}
          aria-label={hasActiveWorkspace ? "快速打开文件" : "未选择工作区"}
          title={
            hasActiveWorkspace
              ? `在 ${commandCenterLabel} 中快速打开文件 (Ctrl/⌘+P)`
              : "选择或创建工作区后搜索文件"
          }
          onClick={onOpenQuickOpen}
        >
          <Icon name="search" className="titlebar-cc-icon" />
          <span className="titlebar-cc-label clip">{onHome ? "搜索文件" : commandCenterLabel}</span>
          <kbd className="titlebar-cc-kbd">Ctrl/⌘+P</kbd>
        </button>
      </div>

      <div className="titlebar-right">
        <Shortcuts />
        {boardAction && effectiveMode === "editor" && (
          <button
            type="button"
            className={`titlebar-icon-btn${boardAction.open ? " is-active" : ""}`}
            aria-label={boardAction.label}
            aria-pressed={boardAction.open}
            title={boardAction.label}
            onClick={boardAction.onClick}
          >
            <Icon name="board" />
          </button>
        )}

        {tabsCount > 0 && (
          <div className="titlebar-layout-group" role="group" aria-label="工作台布局">
            <button
              type="button"
              className={`titlebar-icon-btn${effectiveMode === "editor" ? " is-active" : ""}`}
              aria-label="仅编辑器"
              aria-pressed={effectiveMode === "editor"}
              title={
                effectiveMode === "chat" ? `仅编辑器 (已打开 ${tabsCount} 个标签页)` : "仅编辑器"
              }
              onClick={() => onSetLayoutMode("editor")}
            >
              <Icon name="layoutEditor" />
            </button>
            {canSplit && (
              <button
                type="button"
                className={`titlebar-icon-btn${effectiveMode === "split" ? " is-active" : ""}`}
                aria-label="分栏视图"
                aria-pressed={effectiveMode === "split"}
                title={
                  effectiveMode === "chat" ? `分栏视图 (已打开 ${tabsCount} 个标签页)` : "分栏视图"
                }
                onClick={() => onSetLayoutMode("split")}
              >
                <Icon name="split" />
              </button>
            )}
            <button
              type="button"
              className={`titlebar-icon-btn${effectiveMode === "chat" ? " is-active" : ""}`}
              aria-label="仅聊天"
              aria-pressed={effectiveMode === "chat"}
              title={
                effectiveMode === "editor" && chatUnread > 0
                  ? `仅聊天 (${chatUnread} 条未读)`
                  : "仅聊天"
              }
              onClick={() => onSetLayoutMode("chat")}
            >
              <Icon name="sessions" />
              {effectiveMode === "editor" && chatUnread > 0 && (
                <span className="titlebar-unread-dot" aria-hidden="true" />
              )}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
