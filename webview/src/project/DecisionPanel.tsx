import { useState, useRef, useEffect } from "react";
import type { Objective, ObjectiveDecision } from "../state/types/projects";
import { Icon } from "../panels/Icon";
import { InlineMd } from "../chat/markdown";
import { reviewRequest, errorMessage, type ReviewContext } from "./TaskReview";

interface Receipt {
  action: "decide";
  notified: number;
  missed: number;
}

export function DecisionPanel({
  context,
  objective,
  decision,
  close,
}: {
  context: ReviewContext;
  objective: Objective;
  decision: ObjectiveDecision;
  close: () => void;
}) {
  const [draft, edit] = useState("");
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const lock = useRef(false);
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const answer = decision.outcome ?? (receipt ? draft.trim() : undefined);
  const submit = async () => {
    if (!draft.trim() || lock.current || answer || context.mode !== "live") return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const result = await reviewRequest<Receipt>({
        action: "decide",
        projectId: context.projectId,
        objectiveId: objective.id,
        decisionId: decision.id,
        updatedAt: objective.updatedAt,
        outcome: draft.trim(),
      });
      if (result.action !== "decide") throw new Error("未收到决策确认，请核对看板。");
      setReceipt(result);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      lock.current = false;
      setPending(false);
    }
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
            <p className={receipt.missed ? "rv-warning" : ""}>
              已通知 {receipt.notified} 个会话
              {receipt.missed ? `，另有 ${receipt.missed} 个会话未收到通知` : ""}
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
          <p>确认后将通知 Lead 和该目标下正在执行任务的 Worker。</p>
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
