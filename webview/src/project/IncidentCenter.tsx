import { useState } from "react";
import type { Incident } from "../../../shared/collaboration";
import { operation, useOperations } from "./operations";
import { request } from "./usePlanDraft";
import { TaskEditor, type EditTask } from "./TaskEditor";
import type { WorkProps, WorkItem } from "./work";
import "./operations.css";

export function IncidentCenter(props: WorkProps & { items: WorkItem[] }) {
  const { project, team, onBoard, onSession, items } = props;
  const { data, act, error, notice, disabled, refresh, loading } = useOperations(
    props,
    "incidents",
  );
  const [kind, filter] = useState("");
  const [edit, change] = useState<EditTask>();
  const [hand, choose] = useState<{ item: Incident; model: string; version: number }>();
  const rows = data?.incidents ?? [];
  const pid = project.id;
  const workers = team.filter(
    (w) => w.projectLink?.role === "worker" && !w.projectLink.unreported && !w.archivedAt,
  );
  const target =
    edit && edit.action !== "create"
      ? project.team?.trees?.[edit.objective.id + "/" + edit.task.id]
      : undefined;
  return (
    <section className="ops" aria-label="项目异常中心">
      <header>
        <div>
          <h2>异常中心 · {rows.length}</h2>
          <p>按当前任务状态核对，合并检查只做预览。</p>
        </div>
        <button className="home-button" disabled={disabled} onClick={refresh}>
          重新检查
        </button>
      </header>
      {loading && <p role="status">正在核对任务和投递记录…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && !rows.length && <p>没有待处理的异常</p>}
      {!!rows.length && (
        <div className="ops-actions">
          {["", ...new Set(rows.map((i) => i.kind))].map((k) => (
            <button
              type="button"
              className="home-button"
              key={k}
              aria-pressed={k === kind}
              onClick={() => filter(k)}
            >
              {k || "全部"} · {rows.filter((r) => !k || r.kind === k).length}
            </button>
          ))}
        </div>
      )}
      {rows
        .filter((i) => !kind || i.kind === kind || !rows.some((r) => r.kind === kind))
        .map((i) => {
          const entry = items.find(
            (x) => x.objective.id === i.objectiveId && x.task.id === i.taskId,
          );
          const run = entry && project.team?.runs[entry.objective.area];
          return (
            <article key={JSON.stringify([i.kind, i.objectiveId, i.taskId, i.decisionId])}>
              <div className="ops-actions">
                <strong>{i.kind}</strong>
                <h3>{i.title}</h3>
              </div>
              <p>{i.detail}</p>
              <div className="ops-actions">
                {entry &&
                  entry.task.state === "todo" &&
                  !entry.task.session &&
                  run?.automatic &&
                  !run.state && (
                    <button
                      className="home-button"
                      disabled={disabled || project.team?.paused}
                      onClick={() =>
                        void act(async () => {
                          await request("retryDispatch", {
                            projectId: pid,
                            objectiveId: i.objectiveId,
                          });
                        })
                      }
                    >
                      重试派发
                    </button>
                  )}
                {entry && ["doing", "todo"].includes(entry.task.state) && (
                  <button
                    className="home-button"
                    disabled={disabled}
                    onClick={() =>
                      change({
                        ...entry,
                        action: entry.task.state === "doing" ? "pause" : "assign",
                      })
                    }
                  >
                    {entry.task.state === "doing" ? "暂停并接管" : "继续或改派"}
                  </button>
                )}
                {i.canReplace && entry && (
                  <button
                    className="home-button"
                    disabled={disabled}
                    onClick={() =>
                      choose({ item: i, model: "", version: entry.objective.updatedAt })
                    }
                  >
                    更换模型
                  </button>
                )}
                {i.session && team.some((w) => w.id === i.session) && (
                  <button className="work-link" onClick={() => onSession(i.session!)}>
                    会话日志
                  </button>
                )}
                <button
                  className="work-link"
                  onClick={() => onBoard(pid, i.objectiveId, i.taskId, i.decisionId)}
                >
                  {i.decisionId
                    ? "核对通知"
                    : i.kind === "合并冲突"
                      ? "处理合并"
                      : i.kind === "验收异常"
                        ? "查看检查与返工"
                        : "打开目标"}
                </button>
              </div>
              {hand?.item === i && (
                <div className="ops-actions">
                  <select
                    aria-label="接手模型"
                    value={hand.model}
                    onChange={(e) => choose({ ...hand, model: e.target.value })}
                  >
                    <option value="">选择接手模型</option>
                    {data?.models?.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="home-button"
                    disabled={disabled || !hand.model}
                    onClick={() =>
                      void act(() =>
                        operation(pid, "takeover", {
                          model: hand.model,
                          objectiveId: i.objectiveId,
                          updatedAt: hand.version,
                        }),
                      )
                    }
                  >
                    新建会话并改派
                  </button>
                </div>
              )}
            </article>
          );
        })}
      {edit && (
        <TaskEditor
          edit={edit}
          projectId={pid}
          objectives={items.map((e) => e.objective)}
          runs={project.team?.runs}
          workers={workers.filter((w) =>
            target
              ? target.cwd === w.cwd
              : !Object.values(project.team?.trees ?? {}).some((tree) => tree.cwd === w.cwd),
          )}
          ready={!disabled}
          onClose={() => change(undefined)}
          onSaved={() => {
            change(undefined);
            refresh();
          }}
        />
      )}
    </section>
  );
}
