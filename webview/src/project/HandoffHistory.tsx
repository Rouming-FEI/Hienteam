import { useEffect, useState } from "react";
import { handoffFields, handoffKinds, type Handoff } from "../../../shared/handoff";
import { request } from "./usePlanDraft";
import "../styles/handoff.css";

type Location = { projectId: string; objectiveId: string; taskId?: string };

export function HandoffHistory({
  revision,
  ...location
}: Location & { revision: number | string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="handoff-history">
      <button
        type="button"
        className="work-link"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        交接历史
      </button>
      {open && (
        <Versions
          key={[location.projectId, location.objectiveId, location.taskId, revision].join(":")}
          {...location}
        />
      )}
    </div>
  );
}

function Versions({ projectId, objectiveId, taskId }: Location) {
  const [records, setRecords] = useState<Handoff[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void request<{ records: Handoff[] }>(
      "handoffHistory",
      { projectId, objectiveId, taskId },
      signal,
    ).then(
      (result) => {
        if (!signal.aborted) setRecords(result.records);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [projectId, objectiveId, taskId]);
  if (failed) return <p role="alert">读取交接记录失败，请重新展开后重试。</p>;
  if (!records) return <p role="status">正在读取交接记录…</p>;
  if (!records.length) return <p role="status">暂无交接记录。</p>;
  return records.map((entry, index) => (
    <Version key={`${entry.taskId}:${entry.version}`} entry={entry} first={index === 0} />
  ));
}

function Version({ entry, first }: { entry: Handoff; first: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {entry.taskId} · v{entry.version} · {handoffKinds[entry.kind]}{" "}
        <time>{new Date(entry.at).toLocaleString()}</time>
      </summary>
      {open && (
        <>
          <p>
            {entry.from} → {entry.to}
            {entry.assistance ? "（仅协助，不变更负责人）" : ""}
          </p>
          <dl>
            {handoffFields(entry).map(([label, values]) => (
              <div key={label}>
                <dt>{label}</dt>
                {values.length ? (
                  values.map((value, i) => <dd key={i}>{value || "未知"}</dd>)
                ) : (
                  <dd className="handoff-unknown">未知</dd>
                )}
              </div>
            ))}
          </dl>
        </>
      )}
    </details>
  );
}
