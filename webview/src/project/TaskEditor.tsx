import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { sessionState } from "../panels/scope";
import type { Objective, ObjectiveTask, Workspace } from "../state/useServer";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { runLabels } from "../workspace/agents";

export type EditTask =
  | { action: "create"; objective: Objective }
  | {
      action: "assign" | "pause";
      objective: Objective;
      task: ObjectiveTask;
    };

function workerState(w: Workspace) {
  const state = sessionState(w);
  return state === "archived" ? "已归档" : runLabels[state];
}

export function TaskEditor({
  runs,
  edit,
  projectId,
  objectives,
  workers,
  ready,
  onClose,
  onSaved,
}: {
  runs?: import("../../../shared/teams").ProjectTeam["runs"];
  edit: EditTask;
  projectId: string;
  objectives: Objective[];
  workers: Workspace[];
  ready: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [objective, setObjective] = useState(edit.objective);
  const [text, setText] = useState("");
  const [sessionId, setSession] = useState(
    edit.action === "assign" ? (edit.task.session ?? "") : "",
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const focus = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const dismiss = () => {
    if (!pending) onClose();
  };
  useDialogKeys(edit.action === "create" ? nameInput : focus, dismiss);
  const overlay = useOverlayDismiss(dismiss, pending);
  const selected = workers.find((w) => w.id === sessionId);
  const current = objectives.find((o) => o.id === objective.id);
  const stale = current?.updatedAt !== objective.updatedAt;
  const resume = edit.action === "assign" && Boolean(edit.task.session);
  const available = (w: Workspace) =>
    w.agents.length > 0 &&
    sessionState(w) === "idle" &&
    (!w.awaitsUser || (edit.action === "assign" && edit.task.session === w.id));
  const title =
    edit.action === "create"
      ? "新建任务"
      : edit.action === "pause"
        ? "暂停任务"
        : resume
          ? "继续或改派"
          : "分配任务";
  const label =
    edit.action === "create"
      ? "创建任务"
      : edit.action === "pause"
        ? "确认暂停"
        : resume
          ? edit.task.session === sessionId
            ? "确认继续"
            : "确认改派"
          : "确认分配";
  const valid =
    edit.action === "create"
      ? !!text.trim()
      : edit.action === "pause" || !!(selected && available(selected));

  async function submit() {
    if (!valid || !ready || stale || pending) return;
    setPending(true);
    setError("");
    const fields =
      edit.action === "create"
        ? {
            text: text.trim(),
            asStep: runs?.[objective.area]?.roles[objective.id] ? true : undefined,
          }
        : { taskId: edit.task.id, ...(edit.action === "assign" && { sessionId }) };
    try {
      const response = await fetch("./api/tasks", {
        method: "POST",
        headers: { "X-Agent-Team-UI": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          action: edit.action,
          projectId,
          objectiveId: objective.id,
          updatedAt: objective.updatedAt,
          ...fields,
        }),
      });
      const body = (await response.json()) as { action?: string; error?: string };
      if (!response.ok || body.action !== edit.action) {
        setError(body.error ?? "操作未完成，请核对任务状态。");
        return;
      }
      onSaved();
    } catch {
      setError("连接中断，请先核对任务状态再重试。");
    } finally {
      setPending(false);
    }
  }

  return createPortal(
    <div className="dialog-overlay" {...overlay}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-edit-title"
        className="dialog task-edit"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div id="task-edit-title" className="dialog-title">
          {title}
        </div>
        {edit.action === "create" ? (
          <>
            <label>
              所属目标
              <select
                aria-label="所属目标"
                value={objective.id}
                disabled={pending}
                onChange={(e) => {
                  setObjective(objectives.find((o) => o.id === e.target.value)!);
                  setError("");
                }}
              >
                {objectives.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.title}
                    {o.status === "done" ? " · 已完成" : ""}
                  </option>
                ))}
              </select>
            </label>
            {runs?.[objective.area]?.roles[objective.id] ? (
              <p>将作为计划的新步骤，沿用所选任务的角色，在该目标交付后按计划调度。</p>
            ) : (
              objective.status === "done" && <p>添加任务将重新开启这个目标。</p>
            )}
            <label>
              任务名称
              <input
                ref={nameInput}
                aria-label="任务名称"
                placeholder="描述要交付的结果"
                maxLength={200}
                value={text}
                disabled={pending}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <p>
              {objective.title} · {edit.task.id}
            </p>
            <strong>{edit.task.text}</strong>
            {edit.action === "pause" ? (
              <p>停止当前执行，保留会话和本地修改。任务将回到待分配列，可继续或改派。</p>
            ) : (
              <>
                <label>
                  执行会话
                  <select
                    aria-label="执行会话"
                    value={selected?.id ?? ""}
                    disabled={pending}
                    onChange={(e) => {
                      setSession(e.target.value);
                      setError("");
                    }}
                  >
                    <option value="">选择空闲 Worker</option>
                    {workers.map((w) => (
                      <option key={w.id} value={w.id} disabled={!available(w)}>
                        {w.name} ·{" "}
                        {w.awaitsUser
                          ? "等你回复"
                          : !w.agents.length
                            ? "暂无 Agent"
                            : workerState(w)}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  {!workers.length
                    ? "项目暂无可派发的 Worker，请先联系 Lead 创建会话。"
                    : !workers.some(available)
                      ? "当前没有空闲的 Worker。"
                      : resume && sessionId !== edit.task.session
                        ? "改派会发送任务说明，原会话的本地修改不会自动转移。"
                        : "确认后将立即发送任务，使用该会话的工作目录。"}
                </p>
              </>
            )}
          </>
        )}
        {(!ready || stale || error) && (
          <p role="alert">
            {!ready ? "正在重连，操作已暂停。" : stale ? "目标已更新，请重新核对。" : error}
            {ready && stale && edit.action === "create" && current && (
              <button
                className="btn-secondary"
                type="button"
                onClick={() => {
                  setObjective(current);
                  setError("");
                }}
              >
                载入最新目标
              </button>
            )}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn-secondary"
            disabled={pending}
            ref={focus}
            onClick={dismiss}
          >
            取消
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={!ready || stale || pending || !valid}
          >
            {pending ? "提交中…" : label}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
