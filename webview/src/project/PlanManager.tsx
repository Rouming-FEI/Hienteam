import { useState, useEffect, useRef } from "react";
import { planLayers, planLimits, type ExecutionPlan } from "../../../shared/execution-plan";
import {
  deliveryImpact,
  remainingPlan,
  reviewAgain,
  type LivePlan,
} from "../../../shared/live-plan";
import type { PlanRun } from "../../../shared/teams";
import { StepList, Sequence } from "./ExecutionPlanner";
import { request, nextId } from "./usePlanDraft";

function describeChanges(live: LivePlan, plan: ExecutionPlan, requirement: string) {
  const changes: string[] = [];
  if (requirement.trim() !== live.requirement.trim()) changes.push("更新未开工任务的需求说明");
  if (plan.title.trim() !== live.plan.title) changes.push("计划更名为「" + plan.title + "」");
  const before = live.plan.steps;
  for (const s of before)
    if (!plan.steps.some((t) => s.id === t.id)) changes.push("移除「" + s.text + "」");
  for (const [i, s] of plan.steps.entries()) {
    const old = before.find((t) => t.id === s.id);
    if (!old) {
      changes.push(
        "新增「" +
          s.text +
          "」 · " +
          s.role +
          (live.worktrees ? (s.direct ? " · 直接交付" : " · 独立分支") : ""),
      );
      continue;
    }
    if (old.text !== s.text) changes.push("「" + old.text + "」改为「" + s.text + "」");
    if (old.role !== s.role) changes.push("「" + s.text + "」由 " + old.role + " 改派给 " + s.role);
    if (old.dependsOn.join() !== s.dependsOn.join())
      changes.push(
        "「" +
          s.text +
          "」" +
          (s.dependsOn.length
            ? "等待任务 " +
              plan.steps.flatMap((t, i) => (s.dependsOn.includes(t.id) ? [i + 1] : [])).join("、")
            : "改为无前置任务"),
      );
    if (!!old.direct !== !!s.direct)
      changes.push("「" + s.text + "」改为" + (s.direct ? "直接交付" : "独立分支交付"));
    if (before.indexOf(old) !== i && !live.locked[s.id])
      changes.push("「" + s.text + "」排到第 " + (i + 1) + " 位");
  }
  return changes;
}

interface PlanEdits {
  live: LivePlan;
  plan: ExecutionPlan;
  requirement: string;
  reason: string;
  prior?: ExecutionPlan;
  waiting: string;
}
function restoreEdits(key: string) {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? "null") as PlanEdits | null;
    if (data?.live?.basis && Array.isArray(data.plan?.steps)) return data;
  } catch {
    /* Keep editing without session storage. */
  }
}
function saveEdits(key: string, data?: PlanEdits) {
  try {
    if (data) sessionStorage.setItem(key, JSON.stringify(data));
    else sessionStorage.removeItem(key);
  } catch {
    /* Keep editing without session storage. */
  }
}
export function PlanManager({
  projectId,
  source,
  run,
  disabled,
  lead,
  close,
}: {
  projectId: string;
  source: LivePlan;
  run: PlanRun;
  disabled: boolean;
  lead: boolean;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const key = "hienteam.plan-edits.v1." + projectId + "." + source.area;
  const [saved] = useState(() => restoreEdits(key));
  const [live, load] = useState(saved?.live ?? source);
  const [plan, setPlan] = useState(saved?.plan ?? live.plan);
  const [requirement, setRequirement] = useState(saved?.requirement ?? live.requirement);
  const [reason, describe] = useState(saved?.reason ?? "");
  const [mode, setMode] = useState<"edit" | "replan" | "preview" | "cancel">(
    saved?.waiting ? "replan" : "edit",
  );
  const [prior, remember] = useState<ExecutionPlan | undefined>(saved?.prior);
  const [error, fail] = useState("");
  const [pending, setPending] = useState(false);
  const [waiting, wait] = useState(saved?.waiting ?? "");
  useEffect(() => {
    const dirty =
      waiting ||
      reason ||
      prior ||
      requirement !== live.requirement ||
      JSON.stringify(plan) !== JSON.stringify(live.plan);
    saveEdits(key, dirty ? { live, plan, requirement, reason, waiting, prior } : undefined);
  }, [key, live, plan, requirement, reason, waiting, prior]);
  const stale = source.basis !== live.basis;
  const unavailable = disabled || pending || stale || !!waiting;
  const layers = planLayers(plan.steps);
  const changes = describeChanges(live, plan, requirement);
  const impact = deliveryImpact(live, plan, requirement);
  const valid = !!(
    layers &&
    plan.title.trim() &&
    requirement.trim() &&
    changes.length &&
    plan.steps.every((t) => t.role.trim() && t.text.trim())
  );
  const reference = { area: live.area, basis: live.basis };
  const cancel = mode === "cancel";
  const confirming = mode === "preview" || cancel;
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [confirming, stale]);
  const queued = live.plan.steps.filter(
    (t) => !live.locked[t.id] || live.locked[t.id] === "已暂停" || live.locked[t.id] === "已建分支",
  );
  const done = live.completed.length;
  const active = live.plan.steps.length - done - queued.length;
  const reset = () => {
    load(source);
    setPlan(source.plan);
    setRequirement(source.requirement);
    describe("");
    fail("");
    setMode("edit");
    wait("");
    remember(undefined);
  };
  useEffect(() => {
    if (!waiting || disabled || stale || pending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await request("readPlan", { projectId, planId: waiting }, controller.signal);
        if (controller.signal.aborted) return;
        if (result.pending) {
          timer = setTimeout(() => void poll(), 1500);
          return;
        }
        if (!result.plan) throw Error("未收到剩余任务建议。");
        const updated = remainingPlan(live, result.plan);
        remember(plan);
        setPlan(updated);
        wait("");
        setMode("edit");
      } catch (e) {
        if (controller.signal.aborted) return;
        wait("");
        fail(e instanceof Error ? e.message : "读取规划失败。");
      }
    }
    void poll();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [projectId, waiting, disabled, stale, pending, live, plan]);
  async function submit() {
    if (unavailable) return;
    fail("");
    setPending(true);
    try {
      if (mode === "replan") {
        const planId = nextId();
        wait(planId);
        await request("generatePlan", {
          projectId,
          planId,
          requirement,
          replan: { ...reference, reason },
        });
      } else {
        if (cancel) await request("controlPlan", { projectId, ...reference, operation: "cancel" });
        else await request("revisePlan", { projectId, ...reference, plan, requirement });
        saveEdits(key);
        close();
      }
    } catch (e) {
      wait("");
      fail(e instanceof Error ? e.message : "请检查计划后重试。");
    } finally {
      setPending(false);
    }
  }
  return (
    <section ref={panel} className="planner manage-plan" aria-label="管理执行计划">
      <div className="plan-actions manage-head">
        <button
          type="button"
          aria-label="返回看板"
          className="work-link"
          disabled={pending}
          onClick={close}
        >
          ← 返回看板
        </button>
        <strong>{live.plan.title}</strong>
        <span>
          {run.state === "paused" ? "已暂停" : run.automatic ? "自动调度" : "手动派发"} · 已完成{" "}
          {done} / {live.plan.steps.length}
        </span>
        {!confirming && (
          <button
            className="work-link manage-danger"
            disabled={unavailable}
            onClick={() => {
              fail("");
              setMode("cancel");
            }}
          >
            取消计划
          </button>
        )}
        {!confirming && !stale && (changes.length > 0 || prior) && (
          <button className="work-link" disabled={unavailable} onClick={reset}>
            放弃草稿
          </button>
        )}
        {!confirming && (
          <button
            className="home-button home-primary"
            disabled={!valid || unavailable}
            onClick={() => {
              fail("");
              setMode("preview");
            }}
          >
            预览调整
          </button>
        )}
      </div>
      {stale && (
        <div className="plan-replace" role="alert">
          计划已变化。载入最新计划将放弃本地草稿。
          <button className="home-button" onClick={reset}>
            载入最新计划
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="plan-wrap">
        <div className="plan-main">
          {confirming ? (
            <div className="manage-preview">
              <h2>{cancel ? "确认取消计划？" : "调整预览"}</h2>
              {cancel ? (
                <>
                  <p>
                    停止后续派发和自动返工，取消 {queued.length} 项待执行任务。正在处理的 {active}{" "}
                    项可继续汇报和验收，保留 {done} 项完成记录和所有分支。取消后无法恢复。
                  </p>
                  <ul>
                    {queued.map((s) => (
                      <li key={s.id}>{s.text}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <p>
                    {run.state === "paused"
                      ? "保存后仍保持暂停。"
                      : run.automatic
                        ? "保存后自动调度将按新顺序派发满足依赖的任务。"
                        : "保存后请在看板手动派发。"}
                  </p>
                  <ul>
                    {changes.map((text, i) => (
                      <li key={i}>{text}</li>
                    ))}
                  </ul>
                </>
              )}
              <div className="plan-actions">
                <button
                  className="home-button"
                  disabled={pending}
                  onClick={() => {
                    fail("");
                    setMode("edit");
                  }}
                >
                  返回编辑
                </button>
                <button
                  className={"home-button " + (cancel ? "manage-danger" : "home-primary")}
                  disabled={unavailable || (!cancel && !valid)}
                  onClick={() => void submit()}
                >
                  {cancel ? "确认取消计划" : "确认保存"}
                </button>
              </div>
            </div>
          ) : (
            <>
              <fieldset disabled={unavailable}>
                <h2>当前需求</h2>
                <textarea
                  rows={3}
                  aria-label="当前需求"
                  maxLength={planLimits.requirement}
                  value={requirement}
                  onChange={(e) => setRequirement(e.target.value)}
                />
                <div className="plan-actions">
                  <span>已开始的任务保留原记录。同一批可执行任务按列表顺序派发。</span>
                  {prior && (
                    <button
                      className="work-link"
                      onClick={() => {
                        setPlan(prior);
                        remember(undefined);
                      }}
                    >
                      撤销重新规划
                    </button>
                  )}
                  {lead && mode !== "replan" && (
                    <button
                      className="home-button"
                      onClick={() => {
                        fail("");
                        setMode("replan");
                      }}
                    >
                      重新规划
                    </button>
                  )}
                </div>
                {mode === "replan" && (
                  <div className="manage-replan">
                    <h2>重新规划剩余任务</h2>
                    <textarea
                      aria-label="调整原因"
                      placeholder="说明失败原因、新要求或需要调整的分工"
                      maxLength={1000}
                      rows={2}
                      value={reason}
                      onChange={(e) => describe(e.target.value)}
                    />
                    <p>
                      Lead
                      将参考已保存的计划、派发失败记录和当前需求。建议会替换草稿中的未开工任务，确认保存后生效。
                    </p>
                    <div className="plan-actions">
                      <button className="home-button" onClick={() => setMode("edit")}>
                        收起
                      </button>
                      <button
                        className="home-button home-primary"
                        disabled={!requirement.trim()}
                        onClick={() => void submit()}
                      >
                        {waiting ? "正在规划…" : "请 Lead 重新规划"}
                      </button>
                    </div>
                  </div>
                )}
                <datalist id="plan-roles">
                  {run.profiles.map((r) => (
                    <option key={r.name} value={r.name} />
                  ))}
                </datalist>
                <StepList
                  live={live}
                  worktrees={live.worktrees}
                  plan={plan}
                  defaultRole={run.profiles.find((r) => r.name.endsWith("开发"))?.name ?? "开发"}
                  onChange={setPlan}
                />
                {plan.steps.some(
                  (t) => !live.locked[t.id] && !run.profiles.some((r) => r.name === t.role.trim()),
                ) && <p className="work-note">未配置的角色使用默认模型和标准工具。</p>}
                <div className="plan-launch">
                  <span>{changes.length ? changes.length + " 处调整" : "尚未修改"}</span>
                </div>
              </fieldset>
              {waiting && (
                <button className="work-link" onClick={() => wait("")}>
                  停止等待
                </button>
              )}
            </>
          )}
        </div>
        {!cancel && (
          <aside className="manage-side">
            {!!impact.length && (
              <section className="manage-impact">
                <h2>可能受影响的交付</h2>
                {impact.map((s) => {
                  const added = plan.steps.some(
                    (t) =>
                      !live.plan.steps.some((old) => old.id === t.id) &&
                      t.text.startsWith("按新需求复查") &&
                      t.dependsOn.includes(s.id),
                  );
                  return (
                    <div key={s.id}>
                      <strong>{s.text}</strong>
                      <p>{s.reason}</p>
                      {!confirming && (
                        <button
                          className="work-link"
                          disabled={added || unavailable || plan.steps.length >= planLimits.steps}
                          onClick={() => setPlan(reviewAgain(live, plan, s.id))}
                        >
                          {added ? "已追加复查" : "追加复查"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </section>
            )}
            <Sequence layers={layers} steps={plan.steps} />
          </aside>
        )}
      </div>
    </section>
  );
}
