import { useState } from "react";
import {
  demandPriorities,
  demandStates,
  intakeLimits,
  intakeRef,
  type IntakeSource,
} from "../../../shared/intake";
import { planLimits } from "../../../shared/execution-plan";
import { builtInTeams } from "../../../shared/teams";
import { useIntake, type IntakeDraft } from "./IntakeClient";
import { IntakeDetail } from "./IntakeDetail";
import { IntakeForm } from "./IntakeForm";
import { nextId } from "./usePlanDraft";
import type { WorkProps } from "./work";

const rank = { high: 0, normal: 1, low: 2 };

export function IntakePanel({
  project,
  ready,
  fixture,
  draft,
  onPlan,
  onSource,
  onBoard,
}: WorkProps & {
  draft: IntakeDraft;
  onPlan: () => void;
  onSource?: (source: IntakeSource) => void;
}) {
  const enabled = ready && !fixture;
  const { data, save, busy, error, reload } = useIntake(project.id, enabled);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [merge, setMerge] = useState(false);
  const [replace, setReplace] = useState<"task" | "lead">();
  if (!enabled) return <section className="intake-panel">请连接项目服务后查看需求池。</section>;
  const demands = (data?.items ?? [])
    .filter((d) => !filter || d.state === filter)
    .sort((a, b) => rank[a.priority] - rank[b.priority] || b.updatedAt - a.updatedAt);
  const chosen = demands.filter(
    (d) => selected.includes(d.id) && (d.state === "open" || d.state === "planned"),
  );
  const requirement = chosen.map((d) => d.text).join("\n");
  const blocked = !chosen.length || busy || draft.waiting || draft.sending;
  const tooLong = requirement.length > planLimits.requirement;
  function reset() {
    setMerge(false);
    setReplace(undefined);
    setSelected([]);
  }
  function reveal(id: string) {
    reset();
    setFilter("");
    setOpen(id);
    requestAnimationFrame(() =>
      document.getElementById("demand-" + id)?.scrollIntoView?.({ block: "nearest" }),
    );
  }
  function prepare(mode: "task" | "lead") {
    if ((draft.plan || draft.requirement.trim()) && replace !== mode) {
      setReplace(mode);
      return;
    }
    const roles = (project.team?.config ?? builtInTeams[0]).roles;
    const role = (
      roles.find((r) => r.name === "全栈开发") ??
      roles.find((r) => r.name.endsWith("开发")) ??
      roles[0]
    ).name;
    const text = requirement.replace(/[\r\n]+/g, " ");
    draft.update({
      intake: { items: chosen.map(intakeRef) },
      budget: undefined,
      rework: undefined,
      requirement,
      planId: mode === "task" ? nextId() : "",
      plan:
        mode === "task"
          ? {
              title: text.slice(0, planLimits.title),
              steps: [{ id: "t1", text: text.slice(0, planLimits.text), role, dependsOn: [] }],
            }
          : undefined,
      automatic: false,
      worktrees: undefined,
      waiting: false,
    });
    reset();
    onPlan();
  }
  return (
    <section className="intake-panel" aria-label="需求池">
      <div className="intake-row">
        <h2>需求池</h2>
        <select
          aria-label="需求状态"
          value={filter}
          onChange={(e) => {
            reset();
            setFilter(e.target.value);
          }}
        >
          <option value="">全部状态</option>
          {Object.entries(demandStates).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          className="work-link"
          disabled={busy}
          onClick={() => {
            reset();
            reload();
          }}
        >
          刷新
        </button>
      </div>
      <IntakeForm
        mode="add"
        submit="添加需求"
        busy={busy || !data}
        onSave={async (texts, priority) => {
          const saved = await save({ op: "add", texts, priority });
          if (saved) {
            reset();
            setFilter("");
          }
          return saved;
        }}
      />
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">读取中…</p>}
      {data && !demands.length && <p>暂无符合条件的需求。</p>}
      {chosen.length > 0 && (
        <div className="intake-selection">
          <div className="intake-row">
            <strong>已选 {chosen.length} 条</strong>
            <button
              className="home-button"
              disabled={blocked || tooLong}
              onClick={() => prepare("task")}
            >
              创建单任务
            </button>
            <button
              className="home-button"
              disabled={blocked || tooLong || !project.leadWorkspaceId}
              onClick={() => prepare("lead")}
            >
              交给 Lead 规划
            </button>
            <button
              className="home-button"
              disabled={chosen.length < 2 || busy}
              onClick={() => {
                setMerge(!merge);
                setReplace(undefined);
              }}
            >
              合并需求
            </button>
            <button className="work-link" disabled={busy} onClick={reset}>
              取消选择
            </button>
          </div>
          {tooLong ? (
            <p role="alert">合计超过 {planLimits.requirement} 字，请减少选择或合并精简。</p>
          ) : (
            <p>仅填入可编辑草稿，在计划页确认后才会发送。</p>
          )}
          {replace && (
            <div className="intake-row">
              替换当前计划草稿？
              <button
                className="home-button"
                disabled={blocked || tooLong}
                onClick={() => prepare(replace)}
              >
                确认替换
              </button>
              <button className="work-link" onClick={() => setReplace(undefined)}>
                保留草稿
              </button>
            </div>
          )}
          {merge && (
            <IntakeForm
              mode="merge"
              text={requirement}
              priority={chosen[0].priority}
              submit="确认合并并关闭原需求"
              busy={busy}
              onCancel={() => setMerge(false)}
              onSave={async ([text], priority) => {
                const saved = await save({
                  op: "merge",
                  items: chosen.map(intakeRef),
                  text,
                  priority,
                });
                if (saved) {
                  reset();
                  setFilter("");
                }
                return saved;
              }}
            />
          )}
        </div>
      )}
      {data &&
        demands.map((d) => {
          const active = d.state === "open" || d.state === "planned";
          const checked = selected.includes(d.id);
          return (
            <article className="intake-item" key={d.id} id={"demand-" + d.id}>
              <div className="intake-row">
                <input
                  type="checkbox"
                  aria-label={"选择 " + d.text}
                  checked={checked}
                  disabled={!active || busy || (!checked && chosen.length >= intakeLimits.batch)}
                  onChange={() => {
                    setMerge(false);
                    setReplace(undefined);
                    setSelected(
                      checked ? selected.filter((id) => id !== d.id) : [...selected, d.id],
                    );
                  }}
                />
                <button
                  className="intake-name"
                  aria-expanded={open === d.id}
                  onClick={() => setOpen(open === d.id ? "" : d.id)}
                >
                  <span data-priority={d.priority}>{demandPriorities[d.priority]}</span>
                  <span className="clip">{d.text}</span>
                  <span>{demandStates[d.state]}</span>
                </button>
              </div>
              {open === d.id && (
                <IntakeDetail
                  key={d.version}
                  demand={d}
                  project={project}
                  data={data}
                  busy={busy}
                  onSource={onSource}
                  onBoard={onBoard}
                  reveal={reveal}
                  onChange={async (op) => {
                    const changed = await save(op);
                    if (changed) reset();
                    return changed;
                  }}
                />
              )}
            </article>
          );
        })}
    </section>
  );
}
