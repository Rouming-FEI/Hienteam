import { useState } from "react";
import type { Workspace } from "../state/useServer";
import type { WorkItem } from "./work";
import { sessionState } from "../panels/scope";
import { request } from "./usePlanDraft";

export function TaskBatch({
  items,
  workers,
  projectId,
  disabled,
  close,
}: {
  items: WorkItem[];
  workers: Workspace[];
  projectId: string;
  disabled: boolean;
  close: () => void;
}) {
  const [mode, setMode] = useState("pause");
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [sending, send] = useState(false);
  const targets = items.map(({ objective: o, task: t }) => ({
    objectiveId: o.id,
    updatedAt: o.updatedAt,
    taskId: t.id,
    sessionId:
      mode === "resume" ? t.session : mode === "assign" ? owners[o.id + "/" + t.id] : undefined,
  }));
  const enabled =
    !disabled &&
    !sending &&
    items.length > 0 &&
    items.length <= 50 &&
    items.every(({ task }, i) =>
      mode === "pause"
        ? task.state === "doing" && task.session
        : task.state === "todo" && targets[i].sessionId,
    );
  async function submit() {
    send(true);
    setError("");
    try {
      const { failures } = await request<{ failures: string[] }>("batchTasks", {
        projectId,
        operation: mode === "pause" ? "pause" : "assign",
        targets,
      });
      if (!failures.length) close();
      else setError(`成功 ${items.length - failures.length} 项；${failures.join("；")}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "请核对看板后重试。");
    } finally {
      send(false);
    }
  }
  return (
    <section className="batch-tasks" aria-label="批量操作">
      <div>
        <strong>已选 {items.length} 项</strong>
        <select
          aria-label="批量操作类型"
          value={mode}
          onChange={(e) => setMode(e.target.value)}
          disabled={sending}
        >
          <option value="pause">批量暂停</option>
          <option value="resume">继续原会话</option>
          <option value="assign">批量改派</option>
        </select>
        <button className="home-button" disabled={!enabled} onClick={() => void submit()}>
          确认执行
        </button>
        <button className="work-link" onClick={close} disabled={sending}>
          退出批量操作
        </button>
      </div>
      <small>
        {mode === "pause"
          ? "仅选择执行中的任务；将停止对应 Worker。"
          : mode === "resume"
            ? "仅选择已暂停且保留原会话的任务。"
            : "请先暂停执行中的任务，再为每项选择空闲 Worker。"}{" "}
        每次最多 50 项，逐项生效。
      </small>
      {mode === "assign" &&
        items.map(({ objective, task }) => {
          const key = objective.id + "/" + task.id;
          return (
            <label key={key}>
              {task.text}
              <select
                disabled={sending}
                value={owners[key] ?? ""}
                onChange={(e) => setOwners({ ...owners, [key]: e.target.value })}
              >
                <option value="">选择会话</option>
                {workers.map((w) => (
                  <option
                    disabled={
                      sessionState(w) !== "idle" ||
                      !w.agents.length ||
                      (w.awaitsUser && task.session !== w.id) ||
                      Object.entries(owners).some(
                        ([k, id]) =>
                          k !== key &&
                          id === w.id &&
                          items.some(({ objective: o, task: t }) => o.id + "/" + t.id === k),
                      )
                    }
                    key={w.id}
                    value={w.id}
                  >
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
