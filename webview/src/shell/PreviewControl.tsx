import type { Ref } from "react";
import type { Project, Workspace } from "../state/useServer";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import type { PreviewTarget, UiBuildsController } from "./useUiBuilds";

export type HeaderPreviewCompaction = "full" | "compact";

export function previewCompactionFor(width: number): HeaderPreviewCompaction {
  return width < 520 ? "compact" : "full";
}

export function previewDisplayMeta(
  preview: PreviewTarget,
  workspaces: Workspace[],
  projects: Project[],
): { title: string; detail: string } {
  const matched = preview.workspaceIds?.length
    ? workspaces.filter((w) => preview.workspaceIds!.includes(w.id) && w.archivedAt == null)
    : [];
  const meaningfulBranch = preview.branch && preview.branch !== "HEAD" ? preview.branch : "";

  if (matched.length === 1) {
    return {
      title: matched[0].name,
      detail: meaningfulBranch || preview.label,
    };
  }
  if (matched.length > 1) {
    const projectNames = [
      ...new Set(
        matched
          .map((w) => projects.find((p) => p.id === w.projectLink?.projectId)?.name || w.project)
          .filter(Boolean),
      ),
    ];
    return {
      title: meaningfulBranch || preview.label,
      detail:
        projectNames.length === 1
          ? `${projectNames[0]} · ${matched.length} 个会话`
          : `${matched.length} 个会话`,
    };
  }
  if (meaningfulBranch) {
    const projectMatch = projects.find(
      (p) => !p.archivedAt && (p.name === preview.label || p.root.endsWith(`/${preview.label}`)),
    );
    if (projectMatch) {
      return {
        title: `${projectMatch.name} · ${meaningfulBranch}`,
        detail: preview.label,
      };
    }
    return {
      title: meaningfulBranch,
      detail: preview.label !== meaningfulBranch ? preview.label : "",
    };
  }
  return { title: preview.label, detail: "" };
}

export function shortBranchLabel(preview: PreviewTarget | null): string {
  if (!preview) return "";
  const raw = preview.branch && preview.branch !== "HEAD" ? preview.branch : preview.label;
  if (!raw) return "";
  // Drop common branch prefixes like "feat/" for compact header pill readability.
  const parts = raw.split("/");
  return parts.length > 1 ? parts[parts.length - 1] : raw;
}

export function PreviewHeaderControl({
  builds,
  compaction = "full",
  switcherOpen,
  triggerRef,
  onOpenSwitcher,
}: {
  builds: UiBuildsController;
  compaction?: HeaderPreviewCompaction;
  switcherOpen: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  onOpenSwitcher: () => void;
}) {
  if (!builds.isPreview) return null;
  const branch = shortBranchLabel(builds.currentPreview);
  const fullBranch = builds.currentPreview?.branch || builds.currentPreview?.label || "预览版";

  return (
    <button
      ref={triggerRef}
      type="button"
      className={`preview-chip${switcherOpen ? " is-open" : ""}`}
      data-compaction={compaction}
      aria-expanded={switcherOpen}
      aria-haspopup="dialog"
      aria-label={`预览 ${fullBranch}，切换界面版本`}
      title={`预览 · ${fullBranch}`}
      onClick={onOpenSwitcher}
    >
      <Icon name="preview" className="preview-chip-icon" />
      <span className="preview-chip-text">
        <span className="preview-chip-kind">预览</span>
        {compaction === "full" && branch && (
          <span className="preview-chip-branch clip"> · {branch}</span>
        )}
      </span>
      {builds.pendingPreviewIndicator && (
        <span className="preview-chip-dot" aria-label="更新已就绪" />
      )}
      <Icon name="chevronDown" className="preview-chip-chevron" />
    </button>
  );
}

export function PreviewsList({
  builds,
  workspaces,
  projects,
  onClose,
}: {
  builds: UiBuildsController;
  workspaces: Workspace[];
  projects: Project[];
  onClose: () => void;
}) {
  const list = [...builds.distinctPreviews];
  if (
    builds.currentPreview &&
    !list.some((p) => p.id === builds.currentPreview!.id) &&
    builds.failure !== "Preview removed"
  ) {
    list.unshift(builds.currentPreview);
  }

  return (
    <div className="previews-panel">
      {builds.failure && (
        <div className="previews-banner is-error" role="alert">
          <div className="previews-banner-copy">
            <strong>{builds.statusError || "刷新失败"}</strong>
            <span>
              {builds.failure === "Preview removed"
                ? "此预览版已下线。"
                : builds.failure === "Sign in"
                  ? "登录已过期，请重新加载并登录。"
                  : "无法检查界面版本。"}
            </span>
          </div>
          {builds.failure === "Preview removed" ? (
            <button
              type="button"
              className="previews-banner-btn"
              onClick={() => builds.navigate("production")}
            >
              正式版
            </button>
          ) : (
            <button
              type="button"
              className="previews-banner-btn"
              onClick={() =>
                builds.failure === "Sign in" ? builds.navigate() : void builds.refresh()
              }
            >
              {builds.failure === "Sign in" ? "登录" : "重试"}
            </button>
          )}
        </div>
      )}

      {!builds.failure && builds.matchesProduction && (
        <div className="previews-banner is-info" role="status">
          <div className="previews-banner-copy">
            <span>最新版本与正式版一致。</span>
          </div>
          <button
            type="button"
            className="previews-banner-btn"
            onClick={() => builds.navigate("production")}
          >
            正式版
          </button>
        </div>
      )}

      {!builds.failure && !builds.matchesProduction && builds.updateAvailable && (
        <div className="previews-banner is-update" role="status">
          <span className="previews-banner-dot" aria-hidden="true" />
          <div className="previews-banner-copy">
            <strong>更新已就绪</strong>
            <span>{builds.deferReason ?? "可重新加载以使用新版本。"}</span>
          </div>
          <button type="button" className="previews-banner-btn" onClick={() => builds.navigate()}>
            立即重新加载
          </button>
        </div>
      )}

      <div className="previews-list">
        <div className={list.length > 0 ? "previews-prod-wrap" : undefined}>
          <button
            type="button"
            className="preview-target"
            aria-current={!builds.isPreview ? "true" : undefined}
            onClick={() => (!builds.isPreview ? onClose() : builds.navigate("production"))}
          >
            <span
              className={`preview-target-icon${!builds.isPreview ? " is-active" : " is-prod"}`}
              aria-hidden="true"
            >
              {!builds.isPreview ? <Icon name="check" /> : <span className="preview-target-dot" />}
            </span>
            <span className="preview-target-body">
              <span className="preview-target-title clip">正式版</span>
            </span>
          </button>
        </div>

        {list.map((item) => {
          const active = builds.isPreview && item.id === builds.currentTargetId;
          const meta = previewDisplayMeta(item, workspaces, projects);
          return (
            <button
              key={item.id}
              type="button"
              className="preview-target"
              aria-current={active ? "true" : undefined}
              onClick={() => (active ? onClose() : builds.navigate(item.id))}
            >
              <span
                className={`preview-target-icon${active ? " is-active" : ""}`}
                aria-hidden="true"
              >
                <Icon name={active ? "check" : "preview"} />
              </span>
              <span className="preview-target-body">
                <span className="preview-target-title clip">{meta.title}</span>
                {(meta.detail || item.publishedAt > 0) && (
                  <span className="preview-target-meta">
                    <span className="clip">{meta.detail}</span>
                    {item.publishedAt > 0 && (
                      <span className="preview-target-age">{formatRelative(item.publishedAt)}</span>
                    )}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="previews-footnote">此处的更改会影响实际工作区数据。</div>
    </div>
  );
}
