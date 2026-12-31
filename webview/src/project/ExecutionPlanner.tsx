import { useState } from "react";
import {
  planLayers,
  planLimits,
  type ExecutionPlan,
  type PlanStep,
} from "../../../shared/execution-plan";
import { builtInTeams, type ProjectTeam } from "../../../shared/teams";
import { nextStep, type LivePlan } from "../../../shared/live-plan";
import { Icon } from "../panels/Icon";
import type { Objective } from "../state/useServer";
import type { usePlanDraft, StartedPlan } from "./usePlanDraft";
import type { WorkProps } from "./work";
import { WorkflowPicker } from "./WorkflowPicker";
import { ScopeEditor } from "./ScopeEditor";
import { BudgetFields } from "./BudgetFields";
import { LaunchSummary, blockedModel } from "./LaunchSummary";

export function StepList({
  live,
  worktrees,
  plan,
  defaultRole,
  onChange,
}: {
  live?: LivePlan;
  worktrees: boolean;
  plan: ExecutionPlan;
  defaultRole: string;
  onChange: (plan: ExecutionPlan) => void;
}) {
  const [expanded, setExpanded] = useState("");
  const { steps } = plan;
  const replace = (next: PlanStep[]) => onChange({ ...plan, steps: next });
  const patch = (id: string, values: Partial<PlanStep>) =>
    replace(steps.map((t) => (t.id === id ? { ...t, ...values } : t)));
  function remove(id: string) {
    replace(
      steps
        .filter((t) => t.id !== id)
        .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => d !== id) })),
    );
    setExpanded("");
  }
  function adjacent(i: number, direction: number) {
    let j = i + direction;
    while (steps[j] && live?.locked[steps[j].id]) j += direction;
    return j;
  }
  function move(i: number, delta: number) {
    const order = [...steps];
    const j = adjacent(i, delta);
    [order[i], order[j]] = [steps[j], steps[i]];
    replace(order);
  }
  function add() {
    const id = live
      ? nextStep(live, plan)
      : "t" + (1 + Math.max(...steps.map((s) => Number(s.id.slice(1)))));
    setExpanded("");
    replace([...steps, { id, text: "", role: defaultRole, dependsOn: [] }]);
  }
  return (
    <div className="plan-editor">
      <div className="plan-head">
        <input
          aria-label="计划名称"
          value={plan.title}
          placeholder="计划名称"
          maxLength={planLimits.title}
          onChange={(e) => onChange({ ...plan, title: e.target.value })}
        />
        <button
          type="button"
          className="work-link"
          disabled={steps.length >= planLimits.steps}
          onClick={add}
        >
          <Icon name="plus" />
          添加任务
        </button>
      </div>
      <div className="plan-row plan-labels" aria-hidden="true">
        <span>#</span>
        <span>任务</span>
        <span>建议角色</span>
        <span>前置任务</span>
      </div>
      {steps.map((t, i) => {
        const number = i + 1;
        const fixed = live?.locked[t.id];
        const dependencies = steps.flatMap((other, index) =>
          t.dependsOn.includes(other.id) ? [index + 1] : [],
        );
        return (
          <div key={t.id} className="plan-entry">
            {live && (
              <div className="step-state">
                <span data-locked={!!fixed}>{fixed || live.held[t.id] || "待派发"}</span>
                {!fixed && (
                  <>
                    <button
                      type="button"
                      aria-label={"上移任务 " + number}
                      onClick={() => move(i, -1)}
                      disabled={adjacent(i, -1) < 0}
                    >
                      ↑ 上移
                    </button>
                    <button
                      type="button"
                      aria-label={"下移任务 " + number}
                      onClick={() => move(i, 1)}
                      disabled={adjacent(i, 1) >= steps.length}
                    >
                      ↓ 下移
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="plan-row">
              <span className="plan-index">{number}</span>
              <input
                disabled={!!fixed}
                aria-label={"任务 " + number}
                value={t.text}
                placeholder="描述交付结果"
                title={t.text}
                maxLength={planLimits.text}
                onChange={(e) => patch(t.id, { text: e.target.value })}
              />
              <input
                disabled={!!fixed}
                list="plan-roles"
                aria-label={"角色 " + number}
                value={t.role}
                placeholder="建议角色"
                maxLength={planLimits.role}
                onChange={(e) => patch(t.id, { role: e.target.value })}
              />
              <button
                type="button"
                aria-label={"前置任务 " + number}
                className="plan-deps"
                disabled={!!fixed || steps.length === 1}
                aria-expanded={expanded === t.id}
                onClick={() => setExpanded(expanded === t.id ? "" : t.id)}
              >
                <span>{dependencies.length ? dependencies.join("、") : "无依赖"}</span>
                <Icon name="chevronDown" />
              </button>
              <button
                type="button"
                className="plan-delete"
                disabled={
                  !!fixed ||
                  steps.length === 1 ||
                  steps.some((other) => live?.locked[other.id] && other.dependsOn.includes(t.id))
                }
                aria-label={"删除任务 " + number}
                onClick={() => remove(t.id)}
              >
                <Icon name="trash" />
              </button>
            </div>
            {worktrees && (
              <div className="plan-delivery">
                <label>
                  <input
                    type="checkbox"
                    aria-label={"任务 " + number + " 直接交付"}
                    disabled={!!fixed}
                    checked={!!t.direct}
                    onChange={(e) => patch(t.id, { direct: e.target.checked })}
                  />
                  直接交付
                </label>
                <span>{t.direct ? "仅汇报成果，验收后完成" : "独立分支 · 合并后交付"}</span>
              </div>
            )}
            {expanded === t.id && (
              <div className="plan-options">
                <strong>选择需要先完成的任务</strong>
                {steps.map((other, n) =>
                  other.id === t.id ? null : (
                    <label key={other.id}>
                      <input
                        type="checkbox"
                        aria-label={`任务 ${number} 依赖 ${n + 1}`}
                        checked={t.dependsOn.includes(other.id)}
                        onChange={(e) =>
                          patch(t.id, {
                            dependsOn: e.target.checked
                              ? [...t.dependsOn, other.id]
                              : t.dependsOn.filter((id) => id !== other.id),
                          })
                        }
                      />
                      {n + 1} · {other.text || "未命名任务"}
                    </label>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function Sequence({ layers, steps }: { layers: PlanStep[][] | null; steps: PlanStep[] }) {
  return (
    <section className="plan-sequence" aria-label="执行顺序">
      <h2>
        <Icon name="network" />
        执行顺序
      </h2>
      {!layers ? (
        <p role="alert">存在循环依赖，请调整前置任务。</p>
      ) : (
        layers.map((batch, i) => (
          <div className="plan-stage" key={i}>
            <strong>
              第 {i + 1} 步 {batch.length > 1 && <span>可并行</span>}
            </strong>
            {batch.map((t) => (
              <div className="plan-node" key={t.id}>
                <span>{steps.indexOf(t) + 1}</span>
                <div>
                  {t.text || "未命名任务"}
                  <small>
                    {t.role || "待定角色"}
                    {t.dependsOn.length > 0 &&
                      " · 等待 " +
                        steps
                          .flatMap((d, n) => (t.dependsOn.includes(d.id) ? [n + 1] : []))
                          .join("、")}
                  </small>
                </div>
              </div>
            ))}
          </div>
        ))
      )}
    </section>
  );
}

function PreviousPlans({
  runs,
  objectives,
  open,
}: {
  objectives: Objective[];
  runs?: ProjectTeam["runs"];
  open: (plan: StartedPlan) => void;
}) {
  const groups = new Map<string, Objective[]>();
  for (const o of objectives) {
    if (!/^plan-[a-z0-9]{8,32}$/.test(o.area)) continue;
    const list = groups.get(o.area) ?? [];
    list.push(o);
    groups.set(o.area, list);
  }
  for (const [area, run] of Object.entries(runs ?? {})) {
    if (run.state === "cancelled" && run.title && !groups.has(area)) groups.set(area, []);
  }
  if (!groups.size) return null;
  return (
    <section className="plan-history">
      <h2>已启动的计划</h2>
      {[...groups].map(([area, group]) => {
        const run = runs?.[area];
        const title =
          run?.title || group[0].title.split(" · ").slice(0, -1).join(" · ") || group[0].title;
        const tasks = group.flatMap((o) => o.tasks.filter((t) => t.state !== "dropped"));
        return (
          <button type="button" key={area} onClick={() => open({ area, title })}>
            <Icon name="layers" />
            <strong>{title}</strong>
            {run?.state && <span>{run.state === "paused" ? "已暂停" : "已取消"}</span>}
            <span>
              {tasks.filter((t) => t.state === "done").length} / {tasks.length} 已完成
            </span>
            <Icon name="chevron" />
          </button>
        );
      })}
    </section>
  );
}

export function ExecutionPlanner({
  project,
  ready,
  fixture,
  objectives,
  draft,
  onStarted,
  onSession,
  team,
  single,
  onTeam,
}: WorkProps & {
  objectives: Objective[];
  draft: ReturnType<typeof usePlanDraft>;
  onStarted: (value: StartedPlan) => void;
  single?: boolean;
  onTeam: () => void;
}) {
  const enabled = ready && !fixture;
  const config = project.team?.config ?? builtInTeams[0];
  const worktrees = draft.worktrees ?? config.worktrees ?? false;
  const defaultRole =
    (
      config.roles.find((r) => r.name.endsWith("全栈开发")) ??
      config.roles.find((r) => r.name.endsWith("开发")) ??
      config.roles[0]
    )?.name ?? "开发";
  const unconfigured = !!draft.plan?.steps.some(
    (t) => !config.roles.some((r) => r.name === t.role.trim()),
  );
  const { requirement, plan, waiting, sending, error, update, manual, generate, start } = draft;
  const layers = plan && planLayers(plan.steps);
  const busy = !!waiting || sending;
  const valid = !!(
    plan?.title.trim() &&
    requirement.trim() &&
    layers &&
    plan.steps.every((t) => t.text.trim() && t.role.trim())
  );
  const lead = project.leadWorkspaceId;
  const leader = team.find((w) => w.id === lead);
  const models = [...new Set(plan?.steps.map((t) => t.role.trim()))].map((role) => ({
    role,
    model: config.roles.find((r) => r.name === role)?.model || project.launch?.model,
  }));
  const blocked = models.some(({ model }) => blockedModel(project, model));
  const leadError = blockedModel(
    project,
    (leader?.agents.find((a) => a.isDefault) ?? leader?.agents[0])?.model,
  );
  const [confirm, setConfirm] = useState(false);
  return (
    <section className="planner" aria-label="需求与执行计划">
      <div className={"plan-wrap" + (plan ? "" : " plan-empty")}>
        <div className="plan-main">
          <WorkflowPicker project={project} draft={draft} enabled={enabled} />
          {draft.rework && (
            <p className="work-note">
              关联返工 · {project.team?.runs[draft.rework.area]?.title || draft.rework.area}
              <button
                className="work-link"
                disabled={busy}
                onClick={() => update({ rework: undefined })}
              >
                解除关联
              </button>
            </p>
          )}
          <h2>需求描述</h2>
          <textarea
            aria-label="需求描述"
            rows={plan ? 2 : 5}
            value={requirement}
            maxLength={planLimits.requirement}
            disabled={busy}
            placeholder="例如，给项目增加用户登录功能，支持邮箱登录、记住密码和退出登录。"
            onChange={(e) => update({ requirement: e.target.value })}
          />
          <div className="plan-actions">
            {fixture ? (
              <span>静态预览仅支持手动拆解。</span>
            ) : waiting ? (
              <span role="status">正在等待 Lead 拆解需求…</span>
            ) : (
              <span>
                {requirement.length} / {planLimits.requirement}
              </span>
            )}
            {waiting ? (
              <button
                className="home-button"
                type="button"
                onClick={() => update({ waiting: false })}
              >
                停止等待
              </button>
            ) : (
              <>
                {!plan ? (
                  <button
                    type="button"
                    className="home-button"
                    disabled={busy || !requirement.trim()}
                    onClick={() => manual(defaultRole)}
                  >
                    {single ? "准备单项任务" : "手动拆解"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="work-link"
                    disabled={busy}
                    onClick={() => setConfirm(true)}
                  >
                    重新规划
                  </button>
                )}
                {!plan && (
                  <button
                    type="button"
                    className="home-button home-primary"
                    disabled={busy || !enabled || !requirement.trim() || !lead || !!leadError}
                    onClick={() => void generate()}
                  >
                    <Icon name="network" />
                    生成计划
                  </button>
                )}
              </>
            )}
          </div>
          {confirm && (
            <div className="plan-replace">
              保留需求并清空当前任务草稿？
              <button type="button" className="home-button" onClick={() => setConfirm(false)}>
                取消
              </button>
              <button
                type="button"
                className="home-button"
                onClick={() => {
                  update({ plan: undefined, planId: "" });
                  setConfirm(false);
                }}
              >
                清空草稿
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {!plan && leadError && (
            <p role="alert">Lead · {leadError}，可手动拆解或进入会话更换模型。</p>
          )}
          {!plan && (
            <div className="plan-help">
              <Icon name="pen" />
              <span>
                {lead
                  ? "Lead 会生成可编辑的任务、角色和前置关系。确认前不会派发任务。"
                  : "项目暂无 Lead，可手动拆解需求。"}
              </span>
              {lead && (
                <button
                  type="button"
                  className="work-link"
                  disabled={!ready}
                  onClick={() => onSession(lead)}
                >
                  查看 Lead 会话
                </button>
              )}
            </div>
          )}
          {plan ? (
            <fieldset disabled={busy}>
              <datalist id="plan-roles">
                {config.roles.map((r) => (
                  <option key={r.name} value={r.name} />
                ))}
              </datalist>
              <div className="plan-mode">
                <label>
                  <input
                    type="checkbox"
                    aria-label="独立工作树"
                    checked={worktrees}
                    onChange={(e) => update({ worktrees: e.target.checked })}
                  />
                  独立工作树
                </label>
                <span>
                  {worktrees
                    ? "基于当前提交创建分支，不含未提交文件。无需改动仓库的任务可直接交付。"
                    : "Worker 共用项目目录"}
                </span>
              </div>
              <StepList
                worktrees={worktrees}
                defaultRole={defaultRole}
                plan={plan}
                onChange={(next) => update({ plan: next })}
              />
              <ScopeEditor draft={draft} />
              <details className="plan-budget">
                <summary>
                  本次计划的资源预算 ·{" "}
                  {draft.budget?.mode === "block"
                    ? "限制"
                    : draft.budget?.mode === "alert"
                      ? "提醒"
                      : "仅统计"}
                </summary>
                <BudgetFields
                  rules={draft.budget ?? { mode: "observe" }}
                  onChange={(budget) => update({ budget })}
                  projectId={project.id}
                  enabled={enabled}
                  roles={models.map((r) => r.role)}
                />
              </details>
              <div className="plan-mode">
                <label>
                  <input
                    type="checkbox"
                    aria-label="自动调度"
                    checked={draft.automatic}
                    onChange={(e) => update({ automatic: e.target.checked })}
                  />
                  自动调度
                </label>
                <span>
                  {config.name} · 最多并行 {config.concurrency} 项
                </span>
                {unconfigured && <small>未匹配团队的角色使用项目默认模型和协作工具。</small>}
              </div>
              <LaunchSummary
                project={project}
                models={models}
                lead={leader}
                worktrees={worktrees}
                plan={plan}
                automatic={draft.automatic}
                onTeam={onTeam}
              />
              <div className="plan-launch">
                <span>
                  {worktrees
                    ? draft.automatic
                      ? project.team?.paused
                        ? "项目调度已暂停，计划将等待恢复。"
                        : "前置任务交付后自动派发，代码合并需要你确认。"
                      : "先启动首项，在任务看板启动其余任务。"
                    : draft.automatic
                      ? project.team?.paused
                        ? "项目调度已暂停，计划将等待恢复。"
                        : "优先复用空闲的同角色 Worker，新 Worker 共用项目目录。前置任务验收后自动派发。"
                      : layers
                        ? "将在项目目录新建 Worker，启动任务 " +
                          (plan.steps.indexOf(layers[0][0]) + 1) +
                          "。其余任务在看板手动派发。"
                        : "请先解决依赖冲突。"}
                </span>
                <button
                  type="button"
                  className="home-button home-primary"
                  onClick={() => void start()}
                  disabled={busy || !enabled || !valid || confirm || blocked}
                >
                  <Icon name="play" />
                  {sending ? "启动中…" : "开始执行"}
                </button>
              </div>
            </fieldset>
          ) : (
            <PreviousPlans runs={project.team?.runs} objectives={objectives} open={onStarted} />
          )}
        </div>
        {plan && <Sequence layers={layers ?? null} steps={plan.steps} />}
      </div>
    </section>
  );
}
