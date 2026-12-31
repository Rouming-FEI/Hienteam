import { useState } from "react";
import { roleTools, type TeamConfig } from "../../../shared/teams";
import type { Project } from "../state/useServer";
import { request } from "./usePlanDraft";

export function WorkflowTeam({ project, team }: { project: Project; team: TeamConfig }) {
  const [version, setVersion] = useState<number>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const current = project.team?.quality?.version ?? 0;
  async function apply() {
    if (pending || version !== current) return;
    setPending(true);
    setError("");
    try {
      await request("configureTeam", {
        projectId: project.id,
        qualityVersion: version,
        config: team,
      });
      setSuccess(true);
      setVersion(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "应用团队失败，请检查模型和角色。");
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <div className="intake-row">
        <button
          type="button"
          className="work-link"
          aria-expanded={version !== undefined}
          disabled={pending}
          onClick={() => {
            setVersion(version === undefined ? current : undefined);
            setSuccess(false);
            setError("");
          }}
        >
          查看团队配置 · {team.name}
        </button>
        <span>应用草稿不会更改项目团队。</span>
      </div>
      {success && <p role="status">已应用团队配置。现有计划保留原角色。</p>}
      {version !== undefined && (
        <div className="intake-related">
          {team.roles.map((role) => (
            <p key={role.name}>
              {role.name} · {role.model || "默认模型"} {role.effort} · {roleTools[role.tools]}
              {role.prompt && ` · ${role.prompt}`}
            </p>
          ))}
          <p>
            最多并行 {team.concurrency} 项 · {team.worktrees ? "独立工作树" : "共享目录"} ·
            {team.review?.enabled
              ? `自动验收 · ${team.review.reviewer || "仅检查"} · 允许返工 ${team.review.maxReworks} 次`
              : "不自动验收"}
            {team.coordination?.enabled && ` · 自动恢复，重试 ${team.coordination.retries} 次`}
          </p>
          <p>将替换整个项目的团队配置，不更改项目检查命令。</p>
          {version !== current && <p role="alert">项目配置已变化，请重新打开团队配置确认。</p>}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className="home-button"
            disabled={pending || version !== current}
            onClick={() => void apply()}
          >
            确认应用到项目团队
          </button>
        </div>
      )}
    </div>
  );
}
