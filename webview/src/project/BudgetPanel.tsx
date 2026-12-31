import { useState } from "react";
import type { BudgetRules } from "../../../shared/budget";
import { builtInTeams } from "../../../shared/teams";
import { BudgetFields } from "./BudgetFields";
import { request } from "./usePlanDraft";
import type { WorkProps } from "./work";

type Props = Pick<WorkProps, "project" | "ready" | "fixture">;
type Draft = { rules: BudgetRules; version: number; revision?: number };

export function BudgetPanel(props: Props) {
  return <BudgetEditor key={props.project.id} {...props} />;
}

function BudgetEditor({ project, ready, fixture }: Props) {
  const { team, id: projectId } = project;
  const [scope, select] = useState("project");
  const [draft, edit] = useState<Draft>();
  const [busy, lock] = useState(false);
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const enabled = ready && !fixture && project.archivedAt == null;
  const area = scope === "project" ? undefined : scope;
  const run = area ? team?.runs[area] : undefined;
  const plans = Object.entries(team?.runs ?? {}).filter(
    ([id, plan]) =>
      plan.state !== "cancelled" &&
      project.objectives.some(
        (o) =>
          !("error" in o) &&
          !o.archived &&
          o.area === id &&
          o.status !== "dropped" &&
          plan.roles[o.id],
      ),
  );
  const roles = (team?.config ?? builtInTeams[0]).roles.map((r) => r.name);
  for (const plan of run ? [run] : Object.values(team?.runs ?? {}))
    roles.push(...Object.values(plan.roles));
  const current = team?.budgets?.[scope];
  const version = current?.version ?? 0;
  const revision = run ? (run.revision ?? 0) : undefined;
  const rules = draft?.rules ?? current?.rules ?? { mode: "observe" };
  const gone = !!area && !plans.some(([id]) => id === area);
  const stale = gone || (draft && (draft.version !== version || draft.revision !== revision));
  const alerts = team?.budgetAlerts ?? [];
  const canGrant = alerts.some(
    (a) =>
      a.area === area && a.blocked && !["model", "concurrency", "unavailable"].includes(a.code),
  );
  const reset = (next: string) => {
    edit(undefined);
    fail("");
    notify("");
    select(next);
  };
  async function send(action: "configureBudget" | "authorizeBudget") {
    if (!enabled || busy || stale) return;
    lock(true);
    fail("");
    notify("");
    try {
      await request(action, {
        projectId,
        area,
        version,
        revision,
        ...(action === "configureBudget" ? { rules } : {}),
      });
      edit(undefined);
      notify(
        action === "configureBudget"
          ? "策略已保存"
          : "授权已提交。自动计划将重新尝试派发，手动任务请在看板派发。",
      );
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <section className="team-settings budget-panel" aria-label="资源策略">
      <header>
        <div>
          <h2>资源策略</h2>
          <p>项目与计划策略同时生效。只限制新派发，不中止执行中的任务。</p>
        </div>
        <label className="team-tools">
          策略范围
          <select disabled={busy || !!draft} value={scope} onChange={(e) => reset(e.target.value)}>
            <option value="project">整个项目</option>
            {gone && <option value={scope}>计划已失效</option>}
            {plans.map(([id, plan]) => (
              <option key={id} value={id}>
                {plan.title ? `${plan.title} · ${id}` : id}
              </option>
            ))}
          </select>
        </label>
      </header>
      {alerts.map((a) => (
        <div
          key={`${a.area ?? "project"}:${a.code}`}
          className="budget-alert"
          data-blocked={a.blocked}
        >
          <strong>
            {a.blocked ? "限制派发" : "提醒"} ·{" "}
            {a.area ? team?.runs[a.area]?.title || a.area : "项目"}
          </strong>
          <span>{a.message}</span>
          {a.area !== area && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !!draft}
              onClick={() => reset(a.area ?? "project")}
            >
              查看策略
            </button>
          )}
        </div>
      ))}
      {canGrant && (
        <div className="team-tools">
          <button
            type="button"
            className="btn-secondary"
            disabled={!enabled || busy || !!draft || gone}
            onClick={() => void send("authorizeBudget")}
          >
            授权下一次派发
          </button>
          <small>仅豁免当前范围已触发的用量阈值一次，不豁免并发与模型限制。</small>
        </div>
      )}
      {current?.grant?.length ? <p>已授权一次，下次派发尝试时使用。保存策略将撤销授权。</p> : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send("configureBudget");
        }}
      >
        <fieldset className="team-fields" disabled={busy || gone}>
          <BudgetFields
            scope={scope}
            usage={team?.budgetUsage?.[scope]}
            projectId={projectId}
            enabled={enabled}
            roles={roles}
            rules={rules}
            onChange={(updated) => {
              edit({
                rules: updated,
                version: draft?.version ?? version,
                revision: draft ? draft.revision : revision,
              });
              fail("");
              notify("");
            }}
          />
        </fieldset>
        <div className="team-tools">
          <button
            type="submit"
            className="btn-primary"
            disabled={!enabled || busy || !draft || stale}
          >
            保存策略
          </button>
          {(draft || gone) && (
            <button
              type="button"
              disabled={busy}
              className="btn-secondary"
              onClick={() => reset(gone ? "project" : scope)}
            >
              {stale ? "重新加载" : "放弃更改"}
            </button>
          )}
          {stale && <span role="alert">策略或计划已变化，请重新加载。</span>}
          {error && <span role="alert">{error}</span>}
          {notice && <span role="status">{notice}</span>}
          {!enabled && <span>当前只读，连接到未归档项目后可更改。</span>}
        </div>
      </form>
    </section>
  );
}
