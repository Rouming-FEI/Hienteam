import { useMemo, useState } from "react";
import { intakeLimits, type Workflow } from "../../../shared/intake";
import { planLimits } from "../../../shared/execution-plan";
import type { Project } from "../state/useServer";
import { useIntake, type IntakeDraft } from "./IntakeClient";
import { nextId, scopesForPlan } from "./usePlanDraft";
import { personalizeWorkflow, successfulWorkflows, workflows } from "./Workflows";
import { WorkflowSave } from "./WorkflowSave";
import { WorkflowTeam } from "./WorkflowTeam";
import "./Intake.css";

type PickerProps = { project: Project; enabled: boolean; draft: IntakeDraft };

export function WorkflowPicker(props: PickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="workflow-picker" aria-label="工作流">
      <button
        type="button"
        className="work-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        工作流模板
      </button>
      {open && <WorkflowLibrary {...props} key={props.project.id} />}
    </section>
  );
}

function WorkflowLibrary({ project, draft, enabled }: PickerProps) {
  const { data, error, save, busy, reload } = useIntake(project.id, enabled);
  const [key, setKey] = useState("builtin:0");
  const [goal, setGoal] = useState(draft.requirement);
  const [path, setPath] = useState("");
  const [platform, setPlatform] = useState("");
  const [warning, setWarning] = useState("");
  const [confirm, setConfirm] = useState<"apply" | "edit">();
  const completed = useMemo(() => successfulWorkflows(project), [project]);
  const saved = data?.templates.find((entry) => entry.id === key);
  const delivered = completed.find((entry) => entry.area === key);
  const template: Workflow | undefined =
    saved ??
    (delivered
      ? { ...delivered, scopes: scopesForPlan(delivered.plan, data?.scopes[delivered.area]) }
      : workflows[Number(key.split(":")[1])]);
  function choose(next: string) {
    setKey(next);
    setConfirm(undefined);
    setWarning("");
  }
  function apply(mode: "apply" | "edit") {
    if (!template) return;
    if (draft.plan && confirm !== mode) {
      setConfirm(mode);
      return;
    }
    try {
      const value =
        mode === "edit" ? template : personalizeWorkflow(template, { goal, path, platform });
      draft.update({
        requirement: value.requirement,
        planId: nextId(),
        plan: value.plan,
        intake: { items: draft.intake?.items, scopes: value.scopes },
        worktrees: template.worktrees,
        automatic: template.automatic,
        waiting: false,
      });
      setWarning("");
      setConfirm(undefined);
    } catch (err) {
      setWarning(err instanceof Error ? err.message : "无法应用工作流。");
    }
  }
  return (
    <fieldset disabled={busy || draft.sending || draft.waiting} className="workflow-library">
      <div className="intake-row">
        <select aria-label="选择工作流" value={key} onChange={(e) => choose(e.target.value)}>
          <optgroup label="内置模板">
            {workflows.map((w, i) => (
              <option value={`builtin:${i}`} key={w.name}>
                {w.name}
              </option>
            ))}
          </optgroup>
          {(["project", "personal"] as const).map((scope) => (
            <optgroup key={scope} label={scope === "project" ? "项目模板" : "个人模板"}>
              {data?.templates
                .filter((t) => t.scope === scope)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </optgroup>
          ))}
          {completed.length > 0 && (
            <optgroup label="已完成的计划">
              {completed.map((w) => (
                <option key={w.area} value={w.area}>
                  {w.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {enabled && (
          <button
            type="button"
            className="work-link"
            onClick={() => {
              choose("builtin:0");
              reload();
            }}
          >
            刷新模板
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {warning && <p role="alert">{warning}</p>}
      {template && (
        <>
          <p>{template.plan.steps.map((s) => s.text).join(" → ")}</p>
          <div className="workflow-fields">
            <label>
              目标
              <input
                value={goal}
                maxLength={planLimits.requirement}
                placeholder="{goal}"
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
            <label>
              路径
              <input
                value={path}
                maxLength={intakeLimits.paths}
                placeholder="{path}"
                onChange={(e) => setPath(e.target.value)}
              />
            </label>
            <label>
              平台
              <input
                value={platform}
                maxLength={100}
                placeholder="{platform}"
                onChange={(e) => setPlatform(e.target.value)}
              />
            </label>
          </div>
          <div className="intake-row">
            <button
              className="home-button"
              type="button"
              disabled={
                (!goal.trim() && template.requirement.includes("{goal}")) || (!!delivered && !data)
              }
              onClick={() => apply("apply")}
            >
              应用到草稿
            </button>
            <button
              type="button"
              className="work-link"
              disabled={!!delivered && !data}
              onClick={() => apply("edit")}
            >
              载入原文编辑
            </button>
            <span>
              {template.worktrees ? "独立工作树" : "共享目录"} ·{" "}
              {template.automatic ? "自动调度" : "手动调度"}
            </span>
          </div>
          {confirm && (
            <div className="intake-row">
              要替换当前任务草稿吗？
              <button type="button" className="home-button" onClick={() => apply(confirm)}>
                替换草稿
              </button>
              <button type="button" className="work-link" onClick={() => setConfirm(undefined)}>
                取消
              </button>
            </div>
          )}
          {template.team && enabled && (
            <WorkflowTeam key={key} project={project} team={template.team} />
          )}
          {enabled && data && (
            <WorkflowSave
              key={saved?.version ?? key}
              project={project}
              draft={draft}
              delivered={delivered && template}
              saved={saved}
              save={save}
              onDelete={() => choose("builtin:0")}
            />
          )}
        </>
      )}
    </fieldset>
  );
}
