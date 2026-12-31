import type { ExecutionPlan } from "../../../shared/execution-plan";
import { builtInTeams, dispatchedCount } from "../../../shared/teams";
import type { Project, Workspace, Objective } from "../state/useServer";
import { isBroken } from "./board";

function backend(model: string) {
  if (model.startsWith("cursor/")) return "Cursor";
  if (model.startsWith("agy/")) return "agy";
  return model.startsWith("gpt-") ? "Codex" : "Claude";
}
export function blockedModel(project: Project, model?: string) {
  const access = project.launch;
  if (!model || !access || access.demo) return;
  const name = backend(model);
  if (name === "Cursor" && !access.cursorReady) return "Cursor 未配置凭据";
  if (model !== access.model && access.disabled?.includes(name.toLowerCase()))
    return `${name} 已禁用`;
}
export function LaunchSummary({
  project,
  models,
  lead,
  worktrees,
  plan,
  automatic,
  onTeam,
}: {
  project: Project;
  models: { role: string; model?: string }[];
  lead?: Workspace;
  worktrees: boolean;
  plan: ExecutionPlan;
  automatic: boolean;
  onTeam: () => void;
}) {
  const { team, launch } = project;
  const config = team?.config ?? builtInTeams[0];
  const available = !automatic
    ? 1
    : team?.paused
      ? 0
      : team
        ? Math.max(
            0,
            config.concurrency -
              dispatchedCount(
                team,
                project.objectives.filter((o): o is Objective => !isBroken(o)),
              ),
          )
        : config.concurrency;
  const first = plan.steps
    .flatMap((s, i) => (s.dependsOn.length ? [] : [i + 1]))
    .slice(0, available);
  const policy = { manual: "人工验收", supervised: "监督验收", autonomous: "自主验收" };
  const git = lead?.git;
  const leader = lead?.agents.find((a) => a.isDefault) ?? lead?.agents[0];
  return (
    <section className="launch-summary" aria-label="执行前预检">
      <div>
        <strong>执行前预检</strong>
        <button type="button" className="work-link" onClick={onTeam}>
          调整角色模型
        </button>
      </div>
      <p>
        {project.root} ·{" "}
        {git
          ? `${git.branch ?? "未检出分支"} · ${git.dirty ? `${git.dirty} 处未提交${worktrees ? "（新工作树不含这些修改）" : ""}` : "工作区干净"}`
          : "暂无分支信息"}
      </p>
      <p>
        Lead · {leader ? `${backend(leader.model)} / ${leader.model}` : "无负责人"}　/　Worker 默认
        · {launch?.model ?? "以服务端为准"}
      </p>
      {models.map(({ role, model }) => {
        const error = blockedModel(project, model);
        return (
          <p key={role} role={error ? "alert" : undefined}>
            {role || "未指定角色"} · {model ? `${backend(model)} / ${model}` : "项目默认"}
            {error
              ? ` · ${error}`
              : model?.startsWith("cursor/") && launch?.cursorReady && !launch.demo
                ? " · 已配置凭据"
                : ""}
          </p>
        );
      })}
      <p>
        预计首轮：{first.length ? `任务 ${first.join("、")}` : "等待可用名额或依赖"} ·{" "}
        {policy[team?.quality?.mode ?? "manual"]}
      </p>
      <small>
        {launch?.demo
          ? "离线演示，不会访问模型。"
          : "启动时复核工作目录和配置；未请求模型，不代表登录或额度可用。"}
      </small>
    </section>
  );
}
