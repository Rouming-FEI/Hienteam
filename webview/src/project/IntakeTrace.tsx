import { useState } from "react";
import {
  demandStates,
  sourceKey,
  type IntakeIssue,
  type IntakeRef,
  type IntakeOp,
  type IssueOrigin,
} from "../../../shared/intake";
import { useIntake } from "./IntakeClient";
import "./Intake.css";

type TraceProps = { projectId: string; area: string; stepId?: string };

export function IntakeTrace(props: TraceProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="intake-trace">
      <button
        type="button"
        className="work-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        需求来源与验收标准
      </button>
      {open && <TraceDetails {...props} key={props.projectId + props.area} />}
    </div>
  );
}

function TraceDetails({ projectId, area, stepId }: TraceProps) {
  const { data, error, reload, busy, save } = useIntake(projectId, true);
  if (!data && !error) return <p role="status">读取中…</p>;
  const demands = data?.items.filter((d) => d.areas.includes(area)) ?? [];
  const scopes = Object.entries(data?.scopes[area] ?? {}).filter(
    ([id]) => !stepId || id === stepId,
  );
  return (
    <div className="intake-related">
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" className="work-link" onClick={reload}>
            刷新
          </button>
        </p>
      )}
      {!error && !demands.length && !scopes.length && <p>暂无关联需求或范围记录。</p>}
      {demands.map(({ id, version, state, text, sources }) => (
        <p key={id}>
          {demandStates[state]} · {text}
          {sources.map((s) => {
            const key = sourceKey(s);
            const issue = data?.issues?.[key];
            return s.kind === "issue" ? (
              <IssueAction
                key={key + version + (issue?.version ?? issue?.mode ?? "")}
                source={s}
                item={{ id, version }}
                issue={issue}
                save={save}
                busy={busy}
              />
            ) : (
              <span key={key}> · 消息 {s.messageId}</span>
            );
          })}
          {(state === "accepted" || state === "closed" || state === "parked") && (
            <button
              type="button"
              className="work-link"
              disabled={busy}
              onClick={() => void save({ op: "state", item: { id, version }, state: "open" })}
            >
              重新打开需求
            </button>
          )}
        </p>
      ))}
      {scopes.map(([id, scope]) => (
        <p key={id}>
          {id} ·{" "}
          {[scope.paths, scope.owner, scope.criteria, scope.parallel && "保留并行"]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
    </div>
  );
}

function IssueAction({
  source,
  item,
  issue,
  save,
  busy,
}: {
  source: IssueOrigin;
  item: IntakeRef;
  issue?: IntakeIssue;
  save: (op: IntakeOp) => Promise<boolean>;
  busy: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  if (!issue || issue.mode === "blocked")
    return (
      <span>
        {" "}
        · 问题 {source.issueId}（{issue?.reason ?? "缺少原始记录"}）
      </span>
    );
  if (issue.mode === "open") return <span> · 问题 {source.issueId} 已打开</span>;
  const { mode, version } = issue;
  const restore = mode === "restore";
  return (
    <span>
      {" · "}
      {confirm ? (
        <span className="intake-row">
          <strong>
            {restore ? "从原始记录恢复" : "重新打开"} {source.moduleId} / {source.issueId}？
          </strong>
          <span>{issue.text}</span>
          <button
            type="button"
            className="work-link"
            disabled={busy}
            onClick={() => setConfirm(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="home-button"
            disabled={busy || !version}
            onClick={() => {
              if (version) void save({ op: "reopenIssue", item, source, mode, version });
            }}
          >
            {restore ? "确认恢复问题" : "确认重新打开问题"}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="work-link"
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          {restore ? "恢复已关闭问题" : "重新打开问题"} {source.issueId}
        </button>
      )}
    </span>
  );
}
