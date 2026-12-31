import {
  defaultCoordination,
  type TeamConfig,
  type CoordinationPolicy,
  type ProjectTeam,
} from "../../../shared/teams";
import type { WorkProps, WorkItem } from "./work";
import type { ModelOption } from "../state/useServer";
import { HandoffHistory } from "./HandoffHistory";

export function CoordinationFields({
  config,
  models,
  edit,
}: {
  config: TeamConfig;
  models: Pick<ModelOption, "label" | "id">[];
  edit: (next: Partial<TeamConfig>) => void;
}) {
  const policy = config.coordination ?? defaultCoordination;
  const change = (next: Partial<CoordinationPolicy>) =>
    edit({ coordination: { ...policy, ...next } });
  return (
    <div className="team-review coordination-fields">
      <div>
        <label className="team-toggle">
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />
          Agent 自主协调
        </label>
        <p>
          仅作用于自动调度的计划。Worker 可向其他角色求助，长时间未汇报时提醒
          Lead。协助会占用一个并发名额。
        </p>
      </div>
      {policy.enabled && (
        <>
          <label>
            失败重试上限
            <select
              aria-label="失败重试上限"
              value={policy.retries}
              onChange={(e) => change({ retries: Number(e.target.value) })}
            >
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n ? n + " 次" : "不重试"}
                </option>
              ))}
            </select>
          </label>
          <label>
            提醒间隔（分钟）
            <select
              aria-label="提醒间隔（分钟）"
              value={policy.stallMinutes}
              onChange={(e) => change({ stallMinutes: Number(e.target.value) })}
            >
              {[...new Set([5, 15, 30, 60, 120, policy.stallMinutes])]
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n} 分钟
                  </option>
                ))}
            </select>
          </label>
          <div>
            <label className="team-toggle">
              <input
                type="checkbox"
                checked={policy.reassign}
                onChange={(e) => change({ reassign: e.target.checked })}
              />
              允许自动改派
            </label>
            <p>
              重试用尽或 Worker
              主动交接时，新会话接手原任务与工作树。每项最多改派一次，再次失败由你处理。
            </p>
          </div>
          {policy.reassign && (
            <label className="coordination-model">
              备用模型
              <select
                aria-label="备用模型"
                value={policy.fallbackModel}
                onChange={(e) => change({ fallbackModel: e.target.value })}
              >
                <option value="">额度不足时等待原模型恢复</option>
                {policy.fallbackModel && !models.some((m) => m.id === policy.fallbackModel) && (
                  <option disabled value={policy.fallbackModel}>
                    模型不可用
                  </option>
                )}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {config.concurrency === 1 && (
            <p className="team-flow">
              并发上限为 1，无法同时发起角色协助。需要求助时请将上限调到 2 或更高。
            </p>
          )}
        </>
      )}
    </div>
  );
}

function history(team: ProjectTeam | undefined, { objective, task }: WorkItem) {
  if (task.id !== "t1") return;
  const r = team?.recovery?.[objective.id],
    a = team?.assistance?.[objective.id];
  const recovery = r && r.session === task.session ? r : undefined;
  const help =
    a && (a.session === task.session || a.session === recovery?.previous) ? a : undefined;
  if (!recovery && !help) return;
  return { recovery, help, at: Math.max(recovery?.at ?? 0, help?.at ?? 0) };
}
const labels = { working: "协助中", answered: "已答复", failed: "协助中断" };
export function TaskCoordination({
  settings,
  item,
  projectId,
}: {
  settings?: ProjectTeam;
  item: WorkItem;
  projectId?: string;
}) {
  const entry = history(settings, item);
  const { help, recovery } = entry ?? {};
  if (!entry && (!projectId || (!item.task.session && !item.objective.sessions.length)))
    return null;
  return (
    <div className="task-automation">
      {recovery && <span>{recovery.message}</span>}
      {help && (
        <span>
          {help.role} · {labels[help.state]}
        </span>
      )}
      {(recovery?.handoff || help) && (
        <details>
          <summary>协调记录</summary>
          {recovery?.handoff && <p>{recovery.handoff}</p>}
          {help && (
            <>
              <p>{help.question}</p>
              <p>{help.answer}</p>
            </>
          )}
        </details>
      )}
      {projectId && (
        <HandoffHistory
          projectId={projectId}
          objectiveId={item.objective.id}
          taskId={item.task.id}
          revision={`${item.objective.updatedAt}:${entry?.at}:${help?.state}`}
        />
      )}
    </div>
  );
}

export function CoordinationLog({
  project,
  team,
  onSession,
  items,
  ready,
}: Pick<WorkProps, "project" | "team" | "onSession" | "ready"> & { items: WorkItem[] }) {
  const entries = items
    .flatMap((item) => {
      const record = history(project.team, item);
      return record ? [{ ...record, item }] : [];
    })
    .sort((a, b) => b.at - a.at);
  const policy = project.team?.config.coordination;
  if (!policy?.enabled && !entries.length) return null;
  return (
    <section className="coordination-log" aria-label="协调与恢复">
      <header>
        <strong>协调与恢复</strong>
        <span>
          {policy?.enabled
            ? "自动重试 " +
              policy.retries +
              " 次 · " +
              (policy.reassign ? "允许改派" : "手动改派") +
              " · " +
              policy.stallMinutes +
              " 分钟未汇报提醒"
            : "自动协调已关闭"}
        </span>
      </header>
      {!entries.length && <p>暂无求助或异常记录</p>}
      {entries.length > 0 && (
        <div className="coordination-entries">
          {entries.map(({ item: { objective, task }, recovery, help, at }) => (
            <details key={objective.id}>
              <summary>
                {task.text} ·{" "}
                {help && help.at >= (recovery?.at ?? 0)
                  ? help.role + " " + labels[help.state]
                  : recovery?.message}
              </summary>
              <div>
                <span>
                  {new Date(at).toLocaleString()}
                  {recovery ? " · 已重试 " + recovery.retries + " 次" : ""}
                </span>
                {help && recovery && help.at >= recovery.at && <strong>{recovery.message}</strong>}
                {recovery?.handoff && <p>{recovery.handoff}</p>}
                {help && (
                  <>
                    <strong>
                      {help.role} · {labels[help.state]}
                    </strong>
                    <p>{help.question}</p>
                    <p>{help.answer}</p>
                  </>
                )}
                {recovery?.previous && team.some((w) => w.id === recovery.previous) && (
                  <button
                    className="work-link"
                    disabled={!ready}
                    onClick={() => onSession(recovery.previous!)}
                  >
                    原会话
                  </button>
                )}
                {task.session && team.some((w) => w.id === task.session) && (
                  <button
                    className="work-link"
                    disabled={!ready}
                    onClick={() => onSession(task.session!)}
                  >
                    当前会话
                  </button>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
