import { useState, useRef, useEffect } from "react";
import type { DecisionReceipt, DecisionRecipient } from "../../../shared/review";
import type { Objective, ObjectiveDecision } from "../state/types";
import type { SessionInfo } from "./boardShared";
import { Icon } from "../panels/Icon";
import { InlineMd } from "../chat/markdown";
import { reviewRequest, errorMessage, type ReviewContext } from "./TaskReview";

const labels = { sent: "已投递", queued: "已排队", failed: "投递失败", unknown: "状态未确认" };

export function DecisionPanel({
  context,
  objective,
  decision,
  sessions,
  onOpenSession,
  close,
}: {
  context: ReviewContext;
  objective: Objective;
  decision: ObjectiveDecision;
  sessions: Map<string, SessionInfo>;
  onOpenSession: (id: string) => void;
  close: () => void;
}) {
  const [draft, edit] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    answer: string;
    updatedAt: number;
    receipt: DecisionReceipt;
  }>();
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const lock = useRef(false);
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const { projectId, mode } = context;
  const objectiveId = objective.id;
  const decisionId = decision.id;
  const { updatedAt } = objective;
  const answer =
    decision.outcome ?? (confirmation?.updatedAt === updatedAt ? confirmation.answer : undefined);
  const receipt = confirmation?.answer === answer ? confirmation?.receipt : undefined;
  useEffect(() => {
    if (!answer || pending || receipt || mode !== "live") return;
    const controller = new AbortController();
    void reviewRequest<DecisionReceipt>(
      { action: "decisionReceipt", projectId, objectiveId, decisionId },
      controller.signal,
    )
      .then((result) => {
        if (result.action !== "decisionReceipt") throw Error("未收到通知回执。");
        if (!controller.signal.aborted) {
          setConfirmation({ answer, updatedAt, receipt: result });
          setError("");
        }
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [answer, pending, receipt, mode, projectId, objectiveId, decisionId, updatedAt]);

  const submit = async (retryToken?: string) => {
    if (lock.current || mode !== "live" || (!retryToken && (answer || !draft.trim()))) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const target = { projectId, objectiveId, decisionId };
      const request = retryToken
        ? { ...target, action: "retryDecision", retryToken }
        : { ...target, action: "decide", updatedAt, outcome: draft.trim() };
      const result = await reviewRequest<DecisionReceipt>(request);
      if (result.action !== request.action) throw new Error("未收到确认，请核对看板。");
      setConfirmation({ answer: answer ?? draft.trim(), updatedAt, receipt: result });
    } catch (e) {
      // A consumed retry token must be reconciled, never sent again on reconnect.
      if (retryToken) setConfirmation(undefined);
      setError(errorMessage(e));
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const recipient = (
    { name, role, state, sessionId, reason, retryToken, tasks }: DecisionRecipient,
    index: number,
  ) => {
    const failed = state === "failed" || state === "unknown";
    const session = sessionId ? sessions.get(sessionId) : undefined;
    const canRetry = mode === "live" && state === "failed" && session?.state !== "archived";
    return (
      <li key={sessionId ?? index}>
        <p>
          <strong>{role === "lead" ? "Lead" : "Worker"}</strong> · {name}
        </p>
        {tasks?.length ? (
          <p>
            相关任务：
            {tasks.map((id) => objective.tasks.find((t) => t.id === id)?.text ?? id).join("、")}
          </p>
        ) : null}
        <p>
          {labels[state]}
          {reason && ` · ${reason}`}
        </p>
        {failed && sessionId && session && (
          <div className="rv-actions rv-choices">
            <button
              className="btn-secondary"
              aria-label={`打开会话：${name}`}
              onClick={() => onOpenSession(sessionId)}
            >
              打开会话
            </button>
            {retryToken && canRetry && (
              <button
                className="btn-secondary"
                aria-label={`重试通知：${name}`}
                disabled={pending}
                onClick={() => void submit(retryToken)}
              >
                重试通知
              </button>
            )}
          </div>
        )}
      </li>
    );
  };
  return (
    <section className="task-review-panel rv-question" ref={panel} aria-label="处理决策">
      <header>
        <Icon name="branch" />
        <h3>{answer ? "已决策" : "待决策"}</h3>
        <span>{decision.id}</span>
      </header>
      <h4>
        <InlineMd>{decision.question}</InlineMd>
      </h4>
      {answer ? (
        <>
          <p role="status">{answer}</p>
          {receipt && (
            <>
              {(receipt.notified > 0 || receipt.missed > 0) && (
                <p className={receipt.missed ? "rv-warning" : ""} role="status">
                  已通知 {receipt.notified} 个会话
                  {receipt.missed ? `，另有 ${receipt.missed} 个未确认投递` : ""}
                </p>
              )}
              {receipt.warning && <p className="rv-warning">{receipt.warning}</p>}
              {receipt.recipients?.length ? (
                <>
                  <p>投递或排队不代表已读或执行。</p>
                  <ul className="bp-decisions" aria-label="决策通知">
                    {receipt.recipients.map(recipient)}
                  </ul>
                </>
              ) : (
                <p>没有可查看的通知明细。</p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="rv-warning">
              {error}
            </p>
          )}
          <div className="rv-actions">
            <button className="btn-secondary" onClick={close}>
              收起决策
            </button>
          </div>
        </>
      ) : context.mode !== "live" ? (
        <p role="status">
          {context.mode === "fixture" ? "静态预览不提交决策。" : "正在重连，决策提交已暂停。"}
        </p>
      ) : (
        <>
          {/是否|能否|可否|要不要|吗[？?]?$/.test(decision.question) && (
            <div className="rv-actions rv-choices">
              {["同意", "不同意"].map((option) => (
                <button
                  key={option}
                  type="button"
                  className="btn-secondary"
                  disabled={pending}
                  aria-pressed={draft === option}
                  onClick={() => edit(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          )}
          <textarea
            aria-label="决策内容"
            value={draft}
            onChange={(e) => edit(e.target.value)}
            disabled={pending}
            placeholder="写下决定和需要注意的事项"
            maxLength={300}
          />
          <p>确认后将通知 Lead 和该目标下正在执行任务的非隔离 Worker。</p>
          {error && (
            <p role="alert" className="rv-warning">
              {error}
            </p>
          )}
          <div className="rv-actions">
            <button className="btn-secondary" onClick={close} disabled={pending}>
              取消
            </button>
            <button
              className="btn-primary"
              onClick={() => void submit()}
              disabled={pending || !draft.trim()}
            >
              {pending ? "提交中…" : "确认决策"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
