import { useState } from "react";
import {
  intakeRef,
  type IntakeOp,
  type SavedWorkflow,
  type Workflow,
  type WorkflowScope,
} from "../../../shared/intake";
import { planLayers, planLimits } from "../../../shared/execution-plan";
import { builtInTeams } from "../../../shared/teams";
import type { Project } from "../state/useServer";
import type { IntakeDraft } from "./IntakeClient";

export function WorkflowSave({
  project,
  draft,
  delivered,
  saved,
  save,
  onDelete,
}: {
  project: Project;
  draft: IntakeDraft;
  delivered?: Workflow;
  saved?: SavedWorkflow;
  save: (op: IntakeOp) => Promise<boolean>;
  onDelete: () => void;
}) {
  const [name, setName] = useState(saved?.name ?? delivered?.name ?? "");
  const [target, setTarget] = useState<WorkflowScope>(saved?.scope ?? "project");
  const [useRun, setUseRun] = useState(!!delivered);
  const [retain, setRetain] = useState(saved?.team || delivered?.team ? "saved" : "current");
  const [confirm, setConfirm] = useState<"update" | "delete">();
  const [notice, setNotice] = useState("");
  const active = project.team?.config ?? builtInTeams[0];
  const retained = saved?.team ?? delivered?.team;
  const run = useRun && delivered ? delivered : undefined;
  const plan = run?.plan ?? draft.plan;
  const requirement = run?.requirement ?? draft.requirement;
  const valid =
    plan?.title.trim() &&
    requirement.trim() &&
    planLayers(plan.steps) &&
    plan.steps.every((step) => step.text.trim() && step.role.trim());
  const title = name.trim() || plan?.title.trim();
  async function submit(action: "create" | "update" | "delete") {
    setNotice("");
    setConfirm(undefined);
    if (action === "delete") {
      if (saved && (await save({ op: "delete", item: intakeRef(saved), scope: saved.scope })))
        onDelete();
      return;
    }
    if (!plan || !title) return;
    const replace = action === "update" && saved;
    const value: Workflow = {
      name: title,
      requirement,
      plan,
      scopes: run ? run.scopes : draft.intake?.scopes,
      automatic: run?.automatic ?? !!draft.automatic,
      worktrees: run?.worktrees ?? draft.worktrees ?? active.worktrees ?? false,
      team: retain === "current" ? active : retain === "saved" ? retained : undefined,
    };
    if (
      await save({
        op: "save",
        value,
        scope: replace ? replace.scope : target,
        item: replace ? intakeRef(replace) : undefined,
      })
    )
      setNotice("已保存工作流模板。");
  }
  if (!draft.plan && !saved && !delivered) return null;
  return (
    <div className="workflow-save">
      <p>
        可在草稿中用 {"{goal}、{path}、{platform}"} 标记参数。角色与验收策略可先在团队配置中调整。
      </p>
      <div className="intake-row">
        {delivered && (
          <label>
            <input type="checkbox" checked={useRun} onChange={(e) => setUseRun(e.target.checked)} />
            从已完成计划保存
          </label>
        )}
        <input
          aria-label="工作流名称"
          maxLength={planLimits.title}
          placeholder={plan?.title || "工作流名称"}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select
          aria-label="工作流可见范围"
          value={target}
          onChange={(e) => setTarget(e.target.value as WorkflowScope)}
        >
          <option value="project">当前项目</option>
          <option value="personal">个人 · 跨项目</option>
        </select>
        <select
          aria-label="工作流角色与验收策略"
          value={retain}
          onChange={(e) => setRetain(e.target.value)}
        >
          <option value="current">保存当前角色、模型与审查策略</option>
          {retained && <option value="saved">保留原角色、模型与审查策略</option>}
          <option value="none">仅保存任务与验收标准</option>
        </select>
      </div>
      <div className="intake-row">
        <button
          type="button"
          className="home-button"
          disabled={!valid}
          onClick={() => void submit("create")}
        >
          {run ? "从计划新建模板" : "从草稿新建模板"}
        </button>
        {saved && (
          <>
            <button
              type="button"
              className="work-link"
              disabled={!valid || target !== saved.scope}
              onClick={() => setConfirm("update")}
            >
              用草稿更新模板
            </button>
            <button type="button" className="work-link" onClick={() => setConfirm("delete")}>
              删除模板
            </button>
          </>
        )}
        {notice && <span role="status">{notice}</span>}
      </div>
      {confirm && (
        <div className="intake-row">
          {confirm === "update" ? "用当前草稿覆盖" : "删除"}「{saved?.name}」？
          <button
            type="button"
            className="home-button"
            disabled={confirm === "update" && (!valid || target !== saved?.scope)}
            onClick={() => void submit(confirm)}
          >
            确认
          </button>
          <button type="button" className="work-link" onClick={() => setConfirm(undefined)}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}
