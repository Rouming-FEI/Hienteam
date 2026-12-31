import type { GitInfo, PrInfo } from "../state/useServer";
import { Icon } from "../panels/Icon";

const states = { merged: "已合并", closed: "已关闭", draft: "草稿", open: "开放中" };
const checkLabels = { success: "通过", failure: "失败", pending: "等待中" };
// Branch, working-tree and PR summary for the workspace header.
export function GitBar({ git, pr }: { git: GitInfo | null; pr: PrInfo | null }) {
  if (!git?.branch && !pr) return null;
  const dirtyTitle = git
    ? [
        git.dirty ? `${git.dirty} 个文件有改动` : "无改动",
        git.ahead ? `领先上游 ${git.ahead} 个提交` : "",
        git.behind ? `落后上游 ${git.behind} 个提交` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const prLabel = pr
    ? pr.state === "merged"
      ? "merged"
      : pr.state === "closed"
        ? "closed"
        : pr.draft
          ? "draft"
          : "open"
    : null;
  const state = prLabel && states[prLabel];
  const checks = pr?.checks && checkLabels[pr.checks];
  return (
    <>
      {git?.branch && (
        <span className="ws-info-item ws-info-branch" title={dirtyTitle}>
          <span className="ws-info-icon">
            <Icon name="branch" />
          </span>
          <span className="ws-branch-name">{git.branch}</span>
          {git.dirty > 0 && <span className="git-badge git-dirty">●{git.dirty}</span>}
          {git.ahead > 0 && <span className="git-badge git-ahead">↑{git.ahead}</span>}
          {git.behind > 0 && <span className="git-badge git-behind">↓{git.behind}</span>}
        </span>
      )}
      {pr && (
        <a
          className={`pr-card pr-${prLabel}`}
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          title={`${pr.title}（${state}${checks ? `，检查：${checks}` : ""}）`}
        >
          <span className="pr-number">#{pr.number}</span>
          {pr.title && <span className="pr-title">{pr.title}</span>}
          <span className="pr-state">{state}</span>
          {pr.checks && <span className={`pr-checks pr-checks-${pr.checks}`} />}
        </a>
      )}
    </>
  );
}
