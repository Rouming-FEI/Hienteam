import { useEffect } from "react";
import { modes, type LeadershipMode } from "../../../shared/management";
import { operation, useOperations } from "./operations";
import { useProjectDraft } from "./useProjectDraft";
import type { WorkProps } from "./work";

const modeLabels = { manual: "手动", assisted: "辅助", autonomous: "自主" };
const states = { pending: "待确认", applied: "已采纳", dismissed: "已忽略", stale: "计划已变化" };
export function Leadership(props: WorkProps) {
  const { project, onBoard } = props;
  const pid = project.id;
  const { data, act, notice, error, disabled, loading, refresh } = useOperations(
    props,
    "management",
  );
  const current = data?.management;
  const [draft, edit] = useProjectDraft<{ mode: LeadershipMode; minutes: number }>(pid, "policy");
  const policy = draft ?? current;
  useEffect(() => {
    if (disabled) return;
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, [disabled, refresh]);
  const run = (op: string, params: object = {}) => act(() => operation(pid, op, params));
  const report = current?.reports[0];
  return (
    <section className="ops" aria-label="Lead 项目管理">
      <header>
        <div>
          <h2>Lead 巡检</h2>
          <p>
            {current
              ? "当前策略 · " +
                modeLabels[current.mode] +
                (current.mode !== "manual" ? " · 每 " + current.minutes + " 分钟" : "")
              : "检查计划覆盖和跨分支改动"}
          </p>
        </div>
        <div className="ops-actions">
          <button className="work-link" disabled={disabled} onClick={refresh}>
            刷新
          </button>
          <button
            className="home-button"
            disabled={disabled}
            onClick={() => void run("inspectProject")}
          >
            立即巡检
          </button>
        </div>
      </header>
      {loading && <p role="status">读取中…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {(props.fixture || !props.ready) && <p>连接项目服务后可用。</p>}
      {current && policy && (
        <>
          <div className="ops-actions">
            <label>
              管理模式{" "}
              <select
                value={policy.mode}
                disabled={disabled}
                onChange={(e) =>
                  edit({ mode: e.target.value as LeadershipMode, minutes: policy.minutes })
                }
              >
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {modeLabels[m]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              巡检间隔{" "}
              <select
                value={policy.minutes}
                disabled={disabled || policy.mode === "manual"}
                onChange={(e) => edit({ mode: policy.mode, minutes: Number(e.target.value) })}
              >
                {[5, 15, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} 分钟
                  </option>
                ))}
              </select>
            </label>
            <button
              className="home-button"
              disabled={disabled || !draft}
              onClick={() => {
                if (draft)
                  void run("managePolicy", draft).then((ok) => {
                    if (ok) edit(undefined);
                  });
              }}
            >
              保存策略
            </button>
          </div>
          <p>
            {policy.mode === "manual"
              ? "仅按需检查，不会唤醒 Lead。"
              : policy.mode === "assisted"
                ? "定时检查，进度变化时请 Lead 复核。调整计划前由你确认。"
                : "定时请 Lead 复核。自动计划缺少独立测试且没有待决策、派发阻塞或文件重叠时，将自动追加测试步骤。其他调整仍由你确认。"}
          </p>
          {report ? (
            <article>
              <h3>{report.summary}</h3>
              <p>
                {new Date(report.at).toLocaleString()} · {report.lead}
              </p>
              {report.findings.map((f, i) => (
                <p key={i}>{f}</p>
              ))}
            </article>
          ) : (
            <p>暂无巡检记录。</p>
          )}
          {current.decisions.length > 0 && (
            <article>
              <h3>等待你决策</h3>
              {current.decisions.map((d) => (
                <p key={d.objectiveId + d.decisionId}>
                  <button
                    className="work-link"
                    onClick={() => onBoard(pid, d.objectiveId, undefined, d.decisionId)}
                  >
                    {d.question}
                  </button>
                </p>
              ))}
            </article>
          )}
          {current.proposals.map((p) => (
            <article key={p.id}>
              <div className="ops-actions">
                <strong>{states[p.state]}</strong>
                <b>
                  {p.kind === "changeRole" ? "调整角色" : "追加步骤"} · {p.text}
                </b>
              </div>
              <p>
                {p.author} 建议交给 {p.role} · {p.area} ·{" "}
                {p.kind === "changeRole" ? "任务" : "依赖"} {p.dependsOn.join("、")}
              </p>
              <p>{p.reason}</p>
              {p.state === "pending" && (
                <div className="ops-actions">
                  {[true, false].map((apply) => (
                    <button
                      key={String(apply)}
                      className="home-button"
                      disabled={disabled}
                      onClick={() => void run("resolveProposal", { id: p.id, apply })}
                    >
                      {apply ? "采纳建议" : "忽略建议"}
                    </button>
                  ))}
                </div>
              )}
              {p.result && (
                <button className="work-link" onClick={() => onBoard(pid, p.result, "t1")}>
                  查看任务
                </button>
              )}
            </article>
          ))}
          {current.reports.length > 1 && (
            <details>
              <summary>以往巡检 · {current.reports.length - 1}</summary>
              {current.reports.slice(1).map((r) => (
                <article key={r.at}>
                  <b>
                    {new Date(r.at).toLocaleString()} · {r.lead}
                  </b>
                  <p>{r.summary}</p>
                  <p>{r.findings.join("\n")}</p>
                </article>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
