import { useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import type { WorkProps, WorkItem } from "./work";
import { eventLabels } from "./digest";
import { CheckLogs, DeliveryDetails } from "./DeliveryPreview";
import { useOperations } from "./operations";

export function TaskDetail(props: WorkProps & { item: WorkItem; close: () => void }) {
  const {
    item: { task: t, objective: o, blockedBy },
    close,
    project,
    onBoard,
    onSession,
    ready,
  } = props;
  const { data, refresh, error, loading } = useOperations(props, "task", {
    objectiveId: o.id,
    taskId: t.id,
    updatedAt: o.updatedAt,
  });
  const button = useRef<HTMLButtonElement>(null);
  useDialogKeys(button, close);
  const overlay = useOverlayDismiss(close, false);
  const d = data?.task,
    run = project.team?.runs[o.area];
  const tokens = d?.usage.reduce((n, r) => n + r.input + r.output, 0);
  const navigation = (id: string) => {
    close();
    onSession(id);
  };
  const review = () => {
    close();
    onBoard(project.id, o.id, t.id);
  };
  return createPortal(
    <div className="dialog-overlay" {...overlay}>
      <section className="ops task-dossier" role="dialog" aria-label="任务详情" aria-modal="true">
        <header>
          <strong>
            任务详情 · {o.id} / {t.id}
          </strong>
          <div className="ops-actions">
            <button className="work-link" disabled={!ready} onClick={refresh}>
              刷新
            </button>
            <button className="home-button" ref={button} onClick={close}>
              关闭详情
            </button>
          </div>
        </header>
        <h2>{t.text}</h2>
        <p>
          {run?.title || o.title} · {run?.roles[o.id] || "项目任务"}
        </p>
        <div className="ops-actions">
          <button className="home-button" disabled={!ready} onClick={review}>
            {t.state === "review" ? "打开验收与合并" : "查看目标"}
          </button>
          {t.session && (
            <button className="work-link" disabled={!ready} onClick={() => navigation(t.session!)}>
              当前会话
            </button>
          )}
        </div>
        <article>
          <h3>需求与验收标准</h3>
          <p>{o.goal}</p>
          {run?.requirement && run.requirement !== o.goal && <p>{run.requirement}</p>}
          {o.context && <p>{o.context}</p>}
          {blockedBy.length > 0 && <p>等待交付 · {blockedBy.join("、")}</p>}
          {o.decisions.map((x) => (
            <p key={x.id}>
              {x.question} · {x.outcome || "待决策"}
            </p>
          ))}
        </article>
        {error && <p role="alert">{error}</p>}
        {loading && <p>正在加载任务记录…</p>}
        {d && (
          <>
            <article>
              <h3>资源消耗</h3>
              <p>
                {d.usage.length ? tokens + " Token · 输入与输出" : "暂无独立用量记录"} · 提交{" "}
                {d.metrics?.submissions ?? 0} 次 · 返工 {d.metrics?.reworks ?? 0} 次
              </p>
              {d.usage.map((r, i) => (
                <p key={i}>
                  {r.role} · {r.model} · {(r.durationMs / 1000).toFixed(1)} 秒 · {r.tools}{" "}
                  次工具调用 · 重试 {r.retries} 次
                </p>
              ))}
            </article>
            <article>
              <h3>执行记录</h3>
              {!d.events.length && <p>暂无记录</p>}
              {d.events.map((e) => (
                <div key={e.id} className="ops-event">
                  <strong>{eventLabels[e.kind]}</strong> · {new Date(e.at).toLocaleString()}
                  {e.sessionId && props.team.some((w) => w.id === e.sessionId) && (
                    <button
                      disabled={!ready}
                      onClick={() => navigation(e.sessionId!)}
                      className="work-link"
                    >
                      {e.agent || "查看会话"}
                    </button>
                  )}
                  {e.detail && <p>{e.detail}</p>}
                </div>
              ))}
            </article>
            <article>
              <h3>代码变更</h3>
              {d.warning && <p>{d.warning}</p>}
              {d.patch ? (
                <details>
                  <summary>
                    {d.patch.branch} · {d.patch.head.slice(0, 10)}{" "}
                    {d.patch.truncated && " · 已截断"}
                  </summary>
                  <pre>{d.patch.diff || "无文件变更"}</pre>
                </details>
              ) : (
                <p>暂无差异记录</p>
              )}
            </article>
            {data?.threads?.map((t) => (
              <article key={t.id}>
                <h3>团队讨论 · {t.topic}</h3>
                {t.posts.map((p) => (
                  <p key={p.id}>
                    {p.author} · {p.body}
                  </p>
                ))}
                {t.conclusion && <strong>结论 · {t.conclusion}</strong>}
              </article>
            ))}
            <article>
              <h3>测试、审查与交付</h3>
              {!d.rounds.length && <p>暂无验收记录</p>}
              {d.rounds.map((r, i) => (
                <details key={r.at} open={!i}>
                  <summary>
                    第 {d.rounds.length - i} 轮 ·{" "}
                    {r.pending
                      ? "待验收"
                      : r.feedback
                        ? "退回修改"
                        : r.automatic
                          ? "自动验收"
                          : "已验收"}{" "}
                    · {new Date(r.at).toLocaleString()}
                  </summary>
                  {r.report && <p>{r.report}</p>}
                  {r.feedback && <p>退回意见 · {r.feedback}</p>}
                  {r.ai && (
                    <p>
                      AI 审查 · {r.ai.reviewer} · {r.ai.summary} {r.ai.issues.join("、")}
                    </p>
                  )}
                  {r.delivery && <DeliveryDetails delivery={r.delivery} />}
                  <CheckLogs results={r.results} />
                </details>
              ))}
            </article>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}
