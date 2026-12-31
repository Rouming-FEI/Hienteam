import { useEffect, useRef, useState } from "react";
import { DecisionPanel } from "./DecisionPanel";
import { HandoffHistory } from "./HandoffHistory";
import { TaskReview, type ReviewContext } from "./TaskReview";
import type { Objective } from "../state/useServer";
import { InlineMd, MdBlock, NoLinks } from "../chat/markdown";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import { progress, type Relations } from "./board";
import { isOpen, issueSummary, type IssueEntry } from "./issues";
import { lanes } from "./work";
import { DetailSection } from "./parts";
import { priorityLabel, STATUS_LABEL, TASK_MARK, type SessionInfo } from "./boardShared";

export function ObjectiveDetail({
  objective: o,
  review,
  all,
  rel,
  sessions,
  issues,
  onSelect,
  onClose,
  onOpenSession,
  onOpenIssue,
  onAskLead,
}: {
  objective: Objective;
  review?: ReviewContext;
  all: Objective[];
  rel: Relations;
  sessions: Map<string, SessionInfo>;
  // Linked to it, by the issue, its group or its module.
  issues: IssueEntry[];
  onSelect: (id: string) => void;
  onClose: () => void;
  onOpenSession: (workspaceId: string) => void;
  onOpenIssue: (id: string) => void;
  onAskLead: ((objectiveId: string) => void) | null;
}) {
  const self = useRef<HTMLElement>(null);
  // Opened from one of its own links, the details replace the button that
  // had focus: the keyboard goes on from the new details, not the page.
  useEffect(() => {
    if (document.activeElement === document.body) self.current?.focus({ preventScroll: true });
  }, []);
  const byId = new Map(all.map((x) => [x.id, x]));
  const { done, total } = progress(o);
  const [decisionId, selectDecision] = useState(review?.decisionId);
  const selected = o.decisions.find((d) => d.id === decisionId);
  const open = o.decisions.filter((d) => !d.outcome && d !== selected);
  const settled = o.decisions.filter((d) => d.outcome);
  // Dropped and kept as its title and the reason only.
  const kept =
    o.status === "dropped" && !o.goal && o.tasks.length === 0 && o.dependsOn.length === 0;
  const ref = (id: string) => {
    const target = byId.get(id);
    if (!target) {
      return (
        <span key={id} className="bp-ref missing" title="未找到该目标">
          <span className="clip">{id}</span>
        </span>
      );
    }
    const note = target.archived ? "（已归档）" : "";
    return (
      <button
        key={id}
        className={`bp-ref st-${target.status}${rel.blockedBy.includes(id) ? " blocking" : ""}`}
        onClick={() => onSelect(id)}
        title={`${STATUS_LABEL[target.status]}${note}: ${target.goal || target.reason || ""}`}
      >
        {/* A button holds no links of its own. */}
        <NoLinks>
          <span className="clip">
            <InlineMd>{target.title}</InlineMd>
          </span>
        </NoLinks>
      </button>
    );
  };
  const openIssues = issues.filter(isOpen);
  const accepted = issues.length - openIssues.length;
  const session = (id: string) => {
    const s = sessions.get(id);
    if (!s) return null;
    return (
      <button
        key={id}
        className={`bp-session ss-${s.state}`}
        title={s.name}
        onClick={() => onOpenSession(id)}
      >
        <span className="bp-session-dot" />
        <span className="clip">{s.name}</span>
      </button>
    );
  };

  return (
    <aside ref={self} tabIndex={-1} className="bp-detail" aria-label={o.title}>
      <div className="bp-detail-head">
        <button className="bp-back" aria-label="返回" onClick={onClose}>
          ‹
        </button>
        <span className="bp-id">{o.id}</span>
        {onAskLead && (
          <button className="bp-ask" onClick={() => onAskLead(o.id)}>
            <Icon name="sessions" />与 Lead 对话
          </button>
        )}
        <button
          className="side-panel-btn bp-close bp-detail-close"
          aria-label="关闭详情"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <h2 className="bp-detail-title">
        <InlineMd>{o.title}</InlineMd>
      </h2>
      <div className="bp-meta">
        <span className={`bp-pill st-${o.status}`}>{STATUS_LABEL[o.status]}</span>
        {o.archived && <span className="bp-pill">已归档</span>}
        <span className={`bp-prio prio-${o.priority}`}>{priorityLabel[o.priority]}</span>
        <span className="bp-updated">更新于 {formatRelative(o.updatedAt)}</span>
      </div>
      {review && selected && !o.archived && (o.status === "active" || selected.outcome) && (
        <DecisionPanel
          key={JSON.stringify([selected.id, selected.question])}
          context={review}
          objective={o}
          decision={selected}
          sessions={sessions}
          onOpenSession={onOpenSession}
          close={() => selectDecision(undefined)}
        />
      )}
      {review && !o.archived && (o.status === "active" || o.status === "done") && (
        <TaskReview context={review} objective={o} sessions={sessions} />
      )}
      {o.reason && (
        <p className="bp-reason">
          <InlineMd>{o.reason}</InlineMd>
        </p>
      )}

      {o.goal && (
        <DetailSection title="目标">
          <p className="bp-goal">
            <InlineMd>{o.goal}</InlineMd>
          </p>
        </DetailSection>
      )}

      {!kept && (
        <DetailSection title="依赖目标">
          {o.dependsOn.length ? (
            <div className="bp-refs">{o.dependsOn.map(ref)}</div>
          ) : (
            <p className="bp-none">无依赖，可随时开始。</p>
          )}
        </DetailSection>
      )}
      {rel.unblocks.length > 0 && (
        <DetailSection title="后续目标">
          <div className="bp-refs">{rel.unblocks.map(ref)}</div>
        </DetailSection>
      )}

      {o.context && (
        <DetailSection title="当前进展">
          <div className="message-content bp-md">
            <MdBlock>{o.context}</MdBlock>
          </div>
          {o.contextWritten !== undefined && (
            <p className="bp-updated bp-written">
              记录于 {formatRelative(o.contextWritten)}
              {o.contextCommit && ` · ${o.contextCommit}`}
            </p>
          )}
        </DetailSection>
      )}

      {!kept && (
        <DetailSection title={total ? `任务 · ${done}/${total}` : "任务"}>
          {o.tasks.length ? (
            <ul className="bp-tasks">
              {o.tasks.map((t) => (
                <li key={t.id} className={`task-${t.state}`}>
                  <span
                    className="bp-task-mark"
                    title={t.state === "dropped" ? "已放弃" : lanes[t.state]}
                  >
                    {TASK_MARK[t.state]}
                  </span>
                  <span className="bp-task-text">
                    <InlineMd>{t.text}</InlineMd>
                  </span>
                  {t.session && session(t.session)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="bp-none">暂无任务</p>
          )}
        </DetailSection>
      )}
      {review?.mode === "live" && (
        <HandoffHistory projectId={review.projectId} objectiveId={o.id} revision={o.updatedAt} />
      )}

      {open.length > 0 && (
        <DetailSection title={`待决策 · ${open.length}`}>
          <ul className="bp-decisions open">
            {open.map((d) => (
              <li key={d.id}>
                <InlineMd>{d.question}</InlineMd>
                {review && !o.archived && o.status === "active" && (
                  <button className="btn-secondary rv-answer" onClick={() => selectDecision(d.id)}>
                    处理决策
                  </button>
                )}
              </li>
            ))}
          </ul>
        </DetailSection>
      )}
      {settled.length > 0 && (
        <DetailSection title="已决策">
          <ul className="bp-decisions">
            {settled.map((d) => (
              <li key={d.id}>
                <span className="bp-question">
                  <InlineMd>{d.question}</InlineMd>
                </span>
                <span className="bp-outcome">
                  <InlineMd>{d.outcome ?? ""}</InlineMd>
                </span>
                {review?.mode === "live" &&
                  !o.archived &&
                  (o.status === "active" || o.status === "done") &&
                  d !== selected && (
                    <button
                      className="btn-secondary rv-answer"
                      onClick={() => selectDecision(d.id)}
                    >
                      查看通知
                    </button>
                  )}
              </li>
            ))}
          </ul>
        </DetailSection>
      )}

      {issues.length > 0 && (
        <DetailSection title={`问题 · ${openIssues.length} 个未解决`}>
          {openIssues.length > 0 && (
            <ul className="bi-linked">
              {openIssues.map((e) => (
                <li key={e.issue.id}>
                  <button
                    className={`bi-ref is-${e.issue.state}`}
                    onClick={() => onOpenIssue(e.issue.id)}
                  >
                    <span className="bp-id">{e.issue.id}</span>
                    <NoLinks>
                      <span className="bi-ref-text">
                        <InlineMd>{issueSummary(e.issue.text)}</InlineMd>
                      </span>
                    </NoLinks>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {accepted > 0 && <p className="bp-none">已接受 {accepted} 个问题，暂不修复。</p>}
        </DetailSection>
      )}

      {o.sessions.some((s) => sessions.has(s)) && (
        <DetailSection title="团队会话">
          <div className="bp-refs">{o.sessions.map(session)}</div>
        </DetailSection>
      )}
      {o.notes && (
        <DetailSection title="笔记">
          <div className="message-content bp-md">
            <MdBlock>{o.notes}</MdBlock>
          </div>
        </DetailSection>
      )}
    </aside>
  );
}
