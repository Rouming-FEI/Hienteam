import { useEffect, useState } from "react";
import { topics, type Discussion } from "../../../shared/discussions";
import { operation, useOperations } from "./operations";
import { useProjectDraft } from "./useProjectDraft";
import { useProjectValue } from "./ViewPosition";
import type { WorkItem, WorkProps } from "./work";

type Props = WorkProps & { items: WorkItem[] };
type Run = (command: object) => Promise<boolean>;
const keyOf = ({ objective, task }: WorkItem) => objective.id + "/" + task.id;
export function Discussions(props: Props) {
  const { project, items } = props;
  const pid = project.id;
  const { data, notice, error, act, refresh, disabled, loading } = useOperations(
    props,
    "discussions",
  );
  const [draft, edit] = useProjectDraft<{ key: string; topic: string; body: string }>(
    pid,
    "discussion",
  );
  const [filter, select] = useProjectValue(pid, "thread-filter", "all");
  const threads = data?.threads ?? [];
  const pending = threads.some((t) => t.reviewing);
  useEffect(() => {
    if (disabled) return;
    const id = setInterval(refresh, pending ? 2500 : 15000);
    return () => clearInterval(id);
  }, [pending, refresh, disabled]);
  const input = draft ?? { key: items.length ? keyOf(items[0]) : "", topic: topics[0], body: "" };
  const item = items.find((i) => keyOf(i) === input.key);
  const run: Run = (c) => act(() => operation(pid, "discussions", { command: c }));
  const visible = threads.filter(
    (t) => filter === "all" || (filter === "resolved" ? !!t.conclusion : !t.conclusion),
  );
  return (
    <section className="ops" aria-label="任务协作讨论">
      <header>
        <div>
          <h2>团队讨论</h2>
          <p>按任务邀请同事、组织方案评审，确认后将结论置顶到共享记忆。</p>
        </div>
        <button className="home-button" disabled={disabled} onClick={refresh}>
          刷新
        </button>
      </header>
      {items.length > 0 ? (
        <div className="ops-block">
          <div className="ops-actions">
            <select
              aria-label="讨论任务"
              disabled={disabled}
              value={input.key}
              onChange={(e) => edit({ ...input, key: e.target.value })}
            >
              {!item && <option value={input.key}>任务已移除，请重新选择</option>}
              {items.map((i) => (
                <option key={keyOf(i)} value={keyOf(i)}>
                  {i.task.text} · {i.objective.title}
                </option>
              ))}
            </select>
            <select
              aria-label="讨论类型"
              disabled={disabled}
              value={input.topic}
              onChange={(e) => edit({ ...input, topic: e.target.value })}
            >
              {topics.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          <textarea
            aria-label="发起话题"
            placeholder="说明要讨论的方案、接口或测试场景…"
            disabled={disabled}
            maxLength={1500}
            value={input.body}
            onChange={(e) => edit({ ...input, body: e.target.value })}
          />
          <button
            className="home-button"
            disabled={!item || disabled || !input.body.trim()}
            onClick={() => {
              if (item)
                void run({
                  action: "open",
                  objectiveId: item.objective.id,
                  taskId: item.task.id,
                  topic: input.topic,
                  body: input.body,
                }).then((ok) => {
                  if (ok) edit(undefined);
                });
            }}
          >
            发起讨论
          </button>
        </div>
      ) : (
        <p>添加任务后即可发起讨论。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">正在读取讨论…</p>}
      <p className="ops-actions">
        {[
          ["all", "全部"],
          ["open", "讨论中"],
          ["resolved", "已有结论"],
        ].map(([key, title]) => (
          <button
            className="work-link"
            key={key}
            aria-pressed={filter === key}
            onClick={() => select(key)}
          >
            {title}
          </button>
        ))}
      </p>
      {data && !visible.length && <p>暂无相关讨论</p>}
      {visible.map((t) => (
        <Thread {...props} thread={t} key={t.id} run={run} disabled={disabled} />
      ))}
    </section>
  );
}

function Thread({
  thread: t,
  run,
  disabled,
  project,
  items,
  onBoard,
  team,
}: Props & { thread: Discussion; run: Run; disabled: boolean }) {
  const [draft, edit] = useProjectDraft<{ body: string; last: string }>(
    project.id,
    "reply-" + t.id,
  );
  const [roles, setRoles] = useState<string[]>([]);
  const [peer, pick] = useState("");
  const [role, assign] = useState("");
  const last = t.posts.at(-1)!.id;
  const changed = !!draft && draft.last !== last;
  const text = draft?.body ?? "";
  const item = items.find((i) => i.objective.id === t.objectiveId && i.task.id === t.taskId);
  const plan = item && project.team?.runs[item.objective.area];
  const config = project.team?.config;
  const owner = item?.task.session;
  const canReview =
    plan?.automatic &&
    !plan.state &&
    config?.coordination?.enabled &&
    item?.task.state === "doing" &&
    t.taskId === "t1";
  const peers = team.filter(
    (w) =>
      w.projectLink?.role === "worker" &&
      !w.projectLink.unreported &&
      !w.projectLink.isolated &&
      !w.archivedAt,
  );
  async function send(action: "reply" | "conclude" | "delegate") {
    if (
      await run({
        action,
        id: t.id,
        ...(action === "delegate"
          ? { role, text }
          : action === "reply"
            ? { body: text }
            : { last, body: text }),
      })
    )
      edit(undefined);
  }
  return (
    <article>
      <div className="ops-actions">
        <strong>{t.topic}</strong>
        <b>{t.title}</b>
        {item && (
          <button
            className="work-link"
            onClick={() => onBoard(project.id, t.objectiveId, t.taskId)}
          >
            查看任务
          </button>
        )}
      </div>
      {t.posts.map((p) => (
        <div className="ops-event" key={p.id}>
          <b>{p.author}</b> · {new Date(p.at).toLocaleString()}
          <p>{p.body}</p>
        </div>
      ))}
      {t.conclusion ? (
        <p>
          <strong>已置顶的结论</strong> · {t.conclusion}
        </p>
      ) : (
        <>
          {t.reviewing && <p role="status">{t.reviewing} 正在评审…</p>}
          <textarea
            aria-label="回复或结论"
            placeholder="填写回复、结论或要追加的子任务…"
            value={text}
            disabled={disabled}
            maxLength={1500}
            onChange={(e) =>
              edit(e.target.value ? { body: e.target.value, last: draft?.last ?? last } : undefined)
            }
          />
          {changed && (
            <p>
              有新回复，请核对后再确认结论。
              <button className="work-link" onClick={() => edit({ body: text, last })}>
                已核对
              </button>
            </p>
          )}
          <div className="ops-actions">
            <button
              className="home-button"
              disabled={disabled || !text.trim()}
              onClick={() => void send("reply")}
            >
              发送回复
            </button>
            <button
              className="work-link"
              disabled={disabled || !text.trim() || !!t.reviewing || changed}
              onClick={() => void send("conclude")}
            >
              确认结论并置顶
            </button>
          </div>
          <details>
            <summary>邀请与多角色评审</summary>
            <div className="ops-actions">
              <select aria-label="邀请 Worker" value={peer} onChange={(e) => pick(e.target.value)}>
                <option value="">选择空闲 Worker</option>
                {peers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <button
                className="home-button"
                disabled={disabled || !peer}
                onClick={() => void run({ action: "invite", id: t.id, sessionId: peer })}
              >
                邀请回复
              </button>
            </div>
            {canReview ? (
              <>
                <p>依次邀请最多五个角色。评审占用一个项目并发名额。</p>
                <div className="ops-actions">
                  {config.roles
                    .filter(
                      (r) =>
                        r.tools !== "isolated" &&
                        (!owner || project.team?.workers[owner]?.name !== r.name),
                    )
                    .map((r) => (
                      <label key={r.name}>
                        <input
                          type="checkbox"
                          checked={roles.includes(r.name)}
                          onChange={(e) =>
                            setRoles(
                              e.target.checked
                                ? [...roles, r.name]
                                : roles.filter((x) => x !== r.name),
                            )
                          }
                        />
                        {r.name}
                      </label>
                    ))}
                  <button
                    className="home-button"
                    disabled={disabled || !!t.reviewing || !roles.length || roles.length > 5}
                    onClick={() => void run({ action: "review", id: t.id, roles })}
                  >
                    发起评审
                  </button>
                </div>
              </>
            ) : (
              <p>开启团队自主协调后，执行中的自动计划任务可邀请角色评审。</p>
            )}
          </details>
          {plan && !plan.state && item?.objective.status === "active" && (
            <details>
              <summary>委派子任务或补测</summary>
              <p>在回复框输入单行任务说明（最多 200 字）。确认后将追加依赖当前步骤的任务。</p>
              <div className="ops-actions">
                <select
                  aria-label="子任务角色"
                  value={role}
                  onChange={(e) => assign(e.target.value)}
                >
                  <option value="">选择角色</option>
                  {plan.profiles.map((r) => (
                    <option key={r.name}>{r.name}</option>
                  ))}
                </select>
                <button
                  className="home-button"
                  disabled={
                    disabled || !role || !text.trim() || text.length > 200 || text.includes("\n")
                  }
                  onClick={() => void send("delegate")}
                >
                  提交给 Lead 巡检
                </button>
              </div>
            </details>
          )}
        </>
      )}
    </article>
  );
}
