import { CoordinationLog } from "./Coordination";
import { useEffect, useState } from "react";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import { SessionAvatar } from "../shell/Identity";
import type { Workspace } from "../state/useServer";
import type { LocalChangesPayload } from "../workbench/useExplorerChanges";
import { agentState, runLabels } from "../workspace/agents";
import { lanes, useWorkTime, type WorkProps, type WorkItem } from "./work";

function CheckoutChanges({ workspace: w }: { workspace: Workspace }) {
  const [snapshot, setSnapshot] = useState<{ paths: string[]; truncated: boolean } | null>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`api/diff?ws=${encodeURIComponent(w.id)}&mode=local`, {
          signal: controller.signal,
        });
        const body = (await response.json()) as LocalChangesPayload;
        if (!response.ok || body.mode !== "local") throw new Error("Local changes unavailable");
        const paths = [
          ...new Set([...body.staged, ...body.unstaged, ...body.untracked].map((f) => f.path)),
        ];
        if (!controller.signal.aborted) setSnapshot({ paths, truncated: body.truncated });
      } catch {
        if (!controller.signal.aborted) setSnapshot(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [w.id, w.git?.dirty, w.git?.branch, w.lastMessageAt, refresh]);
  return (
    <div className="work-files">
      <div>
        <strong>工作区改动 {snapshot?.paths.length ?? ""}</strong>
        <button type="button" className="work-link" onClick={() => setRefresh((n) => n + 1)}>
          刷新
        </button>
      </div>
      {snapshot === undefined ? (
        "正在读取文件…"
      ) : snapshot === null ? (
        "未能读取本地改动，请检查工作目录。"
      ) : !snapshot.paths.length ? (
        "暂无本地改动"
      ) : (
        <>
          <ul>
            {snapshot.paths.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {snapshot.truncated && <span>仅显示部分改动</span>}
        </>
      )}
    </div>
  );
}

export function AgentStatus({
  team,
  project,
  items,
  ready,
  fixture,
  onSession,
  onBoard,
}: WorkProps & { items: WorkItem[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const now = useWorkTime();
  const agents = team.flatMap((w) => w.agents);
  const running = agents.filter((a) => agentState(a) === "working").length;
  const waiting = team.filter((w) => w.awaitsUser).length;
  return (
    <section className="work-team" aria-label="Agent 工作状态">
      <div className="work-totals">
        <strong>{agents.length} 个 Agent</strong>
        <span>{running} 个工作中</span>
        <span>{waiting} 个会话等你回复</span>
      </div>
      <CoordinationLog
        project={project}
        team={team}
        items={items}
        ready={ready}
        onSession={onSession}
      />
      {!team.length && <p className="home-empty">当前项目暂无会话</p>}
      {team.map((w) => {
        const tasks = items.filter(({ task: t }) => t.session === w.id && t.state !== "done");
        const objectives = [...new Set(tasks.map((t) => t.objective))];
        const open = expanded === w.id;
        return (
          <article key={w.id} className="work-session">
            <header>
              <SessionAvatar workspace={w} />
              <div className="home-copy">
                <strong title={w.name}>{w.name}</strong>
                <small>
                  {w.projectLink?.role === "lead"
                    ? "Lead"
                    : w.projectLink?.unreported
                      ? "独立会话"
                      : "Worker"}
                  {project.team?.workers[w.id] && " · " + project.team.workers[w.id].name}
                  {w.git?.branch ? " · " + w.git.branch : ""}
                </small>
              </div>
              {w.awaitsUser && <span className="work-reply">等你回复</span>}
              <span className="work-recent">
                {w.lastMessageAt ? "最近消息 " + formatRelative(w.lastMessageAt, now) : "暂无消息"}
              </span>
              <button
                type="button"
                className="home-button"
                disabled={!ready}
                onClick={() => onSession(w.id)}
              >
                {w.awaitsUser ? "去回复" : "进入会话"}
                <Icon name="chevron" />
              </button>
            </header>
            <div className="work-body">
              <div>
                {w.agents.length === 0 && <span className="work-note">尚未添加 Agent</span>}
                {w.agents.map((a) => {
                  const state = agentState(a);
                  const activity =
                    a.activity || a.backgroundTasks?.[0]?.description || a.wake?.reason || a.goal;
                  return (
                    <div className="work-agent" key={a.id} data-run={state}>
                      <span className="work-state">
                        <i />
                        {runLabels[state]}
                      </span>
                      <strong>{a.name}</strong>
                      <span className="work-model">{a.model}</span>
                      {activity && <p>{activity}</p>}
                    </div>
                  );
                })}
              </div>
              <div className="work-assignments">
                {tasks.length === 0 && (
                  <span className="work-note">
                    {w.projectLink?.role === "lead" ? "负责项目协调" : "暂无进行中的任务"}
                  </span>
                )}
                {tasks.map(({ objective: o, task: t }) => (
                  <button
                    type="button"
                    key={o.id + "/" + t.id}
                    disabled={!ready}
                    title={o.title}
                    onClick={() => onBoard(project.id, o.id, t.id)}
                    data-lane={t.state}
                  >
                    <span>
                      {t.state === "review"
                        ? project.team?.trees?.[o.id + "/" + t.id]?.phase === "pending"
                          ? "去合并"
                          : "去验收"
                        : t.state === "todo"
                          ? "已暂停"
                          : t.state !== "dropped" && lanes[t.state]}
                    </span>
                    {t.text}
                    <Icon name="chevron" />
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              className="work-toggle"
              aria-expanded={open}
              aria-label={"工作详情 · " + w.name}
              onClick={() => setExpanded(open ? null : w.id)}
            >
              <Icon name="chevronDown" />
              {open ? "收起详情" : "工作详情"}
              {w.git && <span>{w.git.dirty} 个文件有改动</span>}
            </button>
            {open && (
              <div className="work-details">
                <div>
                  <strong>关联目标进展</strong>
                  {!objectives.length && <p>暂无关联任务</p>}
                  {objectives.map((o) => (
                    <p key={o.id}>
                      {o.title} · {o.context || o.goal}
                    </p>
                  ))}
                  {w.agents.flatMap(
                    (a) =>
                      a.backgroundTasks?.map((t) => (
                        <p key={a.id + t.id}>后台 · {t.description}</p>
                      )) ?? [],
                  )}
                </div>
                {fixture || !ready ? (
                  <span>{fixture ? "静态预览不读取工作区。" : "重新连接后可查看改动。"}</span>
                ) : (
                  <CheckoutChanges workspace={w} />
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
