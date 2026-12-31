import { useState } from "react";
import type { Position } from "./location";
import { TaskBatch } from "./TaskBatch";
import { IntakeTrace } from "./IntakeTrace";
import { livePlan } from "../../../shared/live-plan";
import { TaskCoordination } from "./Coordination";
import { AcceptedPreview } from "./DeliveryPreview";
import { PlanManager } from "./PlanManager";
import { dispatchedCount } from "../../../shared/teams";
import { hasAssignment } from "../../../shared/progress";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import { SessionAvatar } from "../shell/Identity";
import type { Objective } from "../state/useServer";
import { priorityLabel } from "./boardShared";
import { lanes, useWorkTime, type WorkItem, type WorkProps } from "./work";
import { request, type StartedPlan } from "./usePlanDraft";
import { TaskEditor, type EditTask } from "./TaskEditor";

export function TaskBoard({
  project,
  team,
  ready,
  fixture,
  onSession,
  onBoard,
  items,
  filter,
  clearFilter,
  dependencies,
  objectives: allObjectives,
  position,
  locate,
  onFirst,
  onCopy,
}: WorkProps & {
  items: WorkItem[];
  filter?: StartedPlan;
  clearFilter: () => void;
  dependencies: Objective[];
  objectives: Objective[];
  position: Position;
  locate: (position: Position) => void;
  onFirst: (single: boolean) => void;
  onCopy: (item: WorkItem) => Promise<void>;
}) {
  const now = useWorkTime();
  const objectives = filter ? allObjectives.filter((o) => o.area === filter.area) : allObjectives;
  const [managing, manage] = useState(false);
  const { query = "", goal = "", owner = "", lane: mobileLane = "" } = position;
  const apply = (next: Partial<Position>) =>
    locate({ ...position, task: undefined, lane: "", ...next });
  const [batch, select] = useState<Set<string> | null>(null);
  const [edit, setEdit] = useState<EditTask | null>(null);
  const sessions = new Map(team.map((w) => [w.id, w]));
  const workers = team.filter(
    (w) =>
      w.projectLink?.role === "worker" &&
      !w.projectLink.unreported &&
      w.archivedAt == null &&
      !(w.projectLink.isolated && hasAssignment(project.objectives, w.id)),
  );
  const selected = objectives.find((o) => o.id === goal);
  const search = query.trim().toLowerCase();
  const visible = items.filter(({ objective: o, task: t }) => {
    if (filter && o.area !== filter.area) return false;
    if (goal && o !== selected) return false;
    if (position.task && (!selected || position.task !== t.id)) return false;
    if (owner === "none" ? t.session : owner && sessions.has(owner) && t.session !== owner)
      return false;
    return (
      !search ||
      [o.title, o.id, t.id, t.text, t.session && sessions.get(t.session)?.name].some((s) =>
        s?.toLowerCase().includes(search),
      )
    );
  });
  const columns = Object.entries(lanes).map(([state, label]) => ({
    state,
    label,
    cards: visible.filter(({ task }) => task.state === state),
  }));
  const active = mobileLane || columns.find((c) => c.cards.length)?.state || "todo";
  const disabled = !ready || fixture;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const settings = project.team;
  const lead = project.leadWorkspaceId;
  if (!allObjectives.length && !filter && !goal && !position.task && !fixture)
    return (
      <section className="task-board first-task" aria-label="项目任务">
        <h2>从第一项工作开始</h2>
        <p>创建任务或生成计划后仍可编辑。确认前不会派发。</p>
        <div>
          <button
            className="home-button home-primary"
            disabled={!ready}
            onClick={() => onFirst(true)}
          >
            创建首个任务
          </button>
          <button className="home-button" disabled={!ready} onClick={() => onFirst(false)}>
            让 Lead 制定计划
          </button>
          <button
            className="home-button"
            disabled={!ready || !lead}
            onClick={() => lead && onSession(lead)}
          >
            与 Lead 讨论方案
          </button>
        </div>
      </section>
    );
  const current = filter && settings?.runs[filter.area];
  const live =
    filter && current && settings ? livePlan(filter.area, settings, dependencies) : undefined;
  const cancelled = current?.state === "cancelled";
  const automatic =
    !!settings &&
    Object.values(settings.runs).some((run) => run.automatic && run.state !== "cancelled");
  const count = settings ? dispatchedCount(settings, dependencies) : 0;
  const full = !!settings && count >= settings.config.concurrency;
  const parents = new Map(dependencies.map((o) => [o.id, o]));
  async function control(action: string, values: Record<string, unknown>, success?: () => void) {
    if (disabled || pending) return;
    setPending(true);
    setError("");
    try {
      await request(action, { projectId: project.id, ...values });
      success?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }
  if (managing && live && current && !cancelled)
    return (
      <PlanManager
        key={live.area}
        projectId={project.id}
        source={live}
        run={current}
        lead={!!project.leadWorkspaceId}
        disabled={disabled}
        close={() => manage(false)}
      />
    );
  return (
    <section className="task-board" aria-label="项目任务">
      {((goal && !selected) ||
        (position.task &&
          !selected?.tasks.some((t) => t.id === position.task && t.state !== "dropped")) ||
        (filter && !current && !objectives.length)) && (
        <p role="alert">
          链接中的目标、任务或计划已归档、已移除或不再可用。请清除筛选或查看目标看板。
        </p>
      )}
      {filter && ready && !fixture && <IntakeTrace projectId={project.id} area={filter.area} />}
      {error && (
        <span className="dispatch-error" role="alert">
          {error}
        </span>
      )}
      {(filter || automatic || settings?.paused) && (
        <div className="plan-current" role="status">
          <Icon name="network" />
          <strong>{current?.title ?? filter?.title ?? "项目调度"}</strong>
          {filter && !current && (
            <button
              className="home-button"
              disabled={disabled || pending}
              onClick={() =>
                void control("planDispatch", { area: filter.area, automatic: false }, () =>
                  manage(true),
                )
              }
            >
              管理计划
            </button>
          )}
          {cancelled ? (
            <span>计划已取消</span>
          ) : (
            live &&
            current && (
              <>
                {current.state === "paused" && <span>计划已暂停</span>}
                <button
                  className="home-button"
                  disabled={disabled || pending}
                  onClick={() => manage(true)}
                >
                  管理计划
                </button>
                <button
                  className="home-button"
                  disabled={disabled || pending}
                  title="仅控制本计划的新派发与自动返工，正在执行的任务继续运行"
                  onClick={() =>
                    void control("controlPlan", {
                      area: live.area,
                      basis: live.basis,
                      operation: current.state === "paused" ? "resume" : "pause",
                    })
                  }
                >
                  {current.state === "paused" ? "恢复计划" : "暂停计划"}
                </button>
              </>
            )
          )}
          {filter?.warning && <span>{filter.warning}</span>}
          {filter && !cancelled && (
            <button
              type="button"
              className="work-link"
              disabled={disabled || pending}
              onClick={() =>
                void control("planDispatch", { area: filter.area, automatic: !current?.automatic })
              }
            >
              {current?.automatic ? "转为手动派发" : "开启自动调度"}
            </button>
          )}
          {settings &&
            (!filter || (current?.automatic && !current.state)) &&
            (automatic || settings.paused) && (
              <>
                <span className={settings.paused ? undefined : "dispatch-active"}>
                  {settings.paused ? "项目调度已暂停" : "自动调度中"} · {count} /{" "}
                  {settings.config.concurrency} 执行中
                </span>
                <button
                  type="button"
                  className="home-button"
                  disabled={disabled || pending}
                  title="暂停新任务派发，已派发的任务继续执行"
                  onClick={() => void control("pauseDispatch", { paused: !settings.paused })}
                >
                  {filter
                    ? settings.paused
                      ? "继续项目调度"
                      : "暂停项目调度"
                    : settings.paused
                      ? "继续调度"
                      : "暂停调度"}
                </button>
              </>
            )}
          {filter && (
            <button type="button" className="work-link" onClick={clearFilter}>
              查看全部任务
            </button>
          )}
        </div>
      )}
      <div className="task-tools">
        <label className="work-search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="搜索任务"
            placeholder="搜索任务或目标"
            value={query}
            onChange={(e) => apply({ query: e.target.value })}
          />
        </label>
        <select
          aria-label="筛选所属目标"
          value={selected?.id ?? ""}
          onChange={(e) => apply({ goal: e.target.value })}
        >
          <option value="">全部目标</option>
          {objectives.map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
        </select>
        <select
          aria-label="筛选负责人"
          value={owner === "none" || sessions.has(owner) ? owner : ""}
          onChange={(e) => apply({ owner: e.target.value })}
        >
          <option value="">全部负责人</option>
          <option value="none">暂无负责人</option>
          {team
            .filter((w) => w.projectLink?.role === "worker")
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
        </select>
        {(owner || goal || query || position.task) && (
          <button
            type="button"
            className="work-link"
            onClick={() => apply({ goal: "", owner: "", query: "" })}
          >
            清除筛选
          </button>
        )}
        {!batch && (
          <button
            type="button"
            className="work-link"
            disabled={disabled || !visible.length}
            onClick={() => select(new Set())}
          >
            批量操作
          </button>
        )}
        <button
          className="home-button home-primary"
          type="button"
          disabled={disabled || !objectives.length || cancelled}
          onClick={() => {
            const objective =
              selected ?? objectives.find((o) => settings?.runs[o.area]?.state !== "cancelled");
            if (objective) setEdit({ action: "create", objective });
          }}
        >
          <Icon name="plus" />
          新建任务
        </button>
      </div>
      {fixture && <p className="work-note">静态预览仅供浏览。</p>}
      {batch && (
        <TaskBatch
          projectId={project.id}
          workers={workers}
          disabled={disabled}
          items={visible.filter(({ objective, task }) => batch.has(objective.id + "/" + task.id))}
          close={() => select(null)}
        />
      )}
      <nav className="task-switch" aria-label="任务状态">
        {columns.map(({ state, label, cards }) => (
          <button
            type="button"
            key={state}
            data-lane={state}
            aria-pressed={active === state}
            onClick={() => locate({ ...position, lane: state })}
          >
            {label}
            <span>{cards.length}</span>
          </button>
        ))}
      </nav>
      <div className="task-lanes">
        {columns.map(({ state, label, cards }) => {
          return (
            <section
              key={state}
              className="task-lane"
              data-active={active === state}
              data-lane={state}
              aria-label={label}
            >
              <h2>
                <i />
                {label}
                <span>{cards.length}</span>
              </h2>
              <div className="task-stack">
                {!cards.length && (
                  <p className="work-note">
                    {items.length && !visible.length ? "没有匹配的任务" : "暂无任务"}
                  </p>
                )}
                {cards.map(({ objective: o, task: t, blockedBy }) => {
                  const w = t.session ? sessions.get(t.session) : undefined;
                  const paused = t.state === "todo" && !!t.session;
                  const dispatch = t.state === "todo" || (t.state === "doing" && !t.session);
                  const run = t.id === "t1" ? settings?.runs[o.area] : undefined;
                  const scheduled = !!run?.automatic && !!run.roles[o.id];
                  const held = run?.held[o.id];
                  const tree = settings?.trees?.[o.id + "/" + t.id];
                  const planned = !!run?.code && !!run.roles[o.id];
                  const code = run?.code?.includes(o.id);
                  const merging = tree?.phase === "pending";
                  const progress = settings?.reviews?.[o.id + "/" + t.id];
                  const blockedIds =
                    scheduled || planned
                      ? o.dependsOn.filter((dep) => parents.get(dep)?.status !== "done")
                      : blockedBy;
                  const blocked = dispatch && blockedIds.length > 0;
                  const open = () => onBoard(project.id, o.id, t.id);
                  const key = o.id + "/" + t.id;
                  return (
                    <article key={o.id + "/" + t.id} className="task-card">
                      <div className="task-meta">
                        {batch && (t.state === "doing" || t.state === "todo") && (
                          <input
                            type="checkbox"
                            aria-label={`选择任务：${t.text}`}
                            checked={batch.has(key)}
                            onChange={() => {
                              const next = new Set(batch);
                              if (batch.has(key)) next.delete(key);
                              else next.add(key);
                              select(next);
                            }}
                          />
                        )}
                        <span title={o.id}>{o.title}</span>
                        <span data-priority={o.priority} title="继承所属目标的优先级">
                          {priorityLabel[o.priority]}
                        </span>
                        <button
                          className="work-link"
                          title="复制到执行计划，保留已记录的验收要求"
                          disabled={disabled || pending}
                          aria-label={`复制任务：${t.text}`}
                          onClick={() => {
                            setPending(true);
                            setError("");
                            void onCopy({ objective: o, task: t, blockedBy })
                              .catch((e: Error) => setError(e.message))
                              .finally(() => setPending(false));
                          }}
                        >
                          复制
                        </button>
                      </div>
                      <button type="button" className="task-title" disabled={!ready} onClick={open}>
                        {t.text}
                      </button>
                      {blocked && (
                        <span className="task-blocked">
                          等待{" "}
                          {blockedIds
                            .map((id) => {
                              const parent = parents.get(id);
                              if (!parent) return id + "（不可用）";
                              if (parent.status === "dropped") return parent.title + "（已放弃）";
                              const step = parent.tasks.find((t) => t.id === "t1");
                              if ((!scheduled && !planned) || !step) return parent.title;
                              const reason = settings?.runs[parent.area]?.held[id]
                                ? "异常"
                                : step.state === "review"
                                  ? settings?.trees?.[id + "/t1"]?.phase === "pending"
                                    ? "待合并"
                                    : "待验收"
                                  : step.state === "todo" && step.session
                                    ? "已暂停"
                                    : "未完成";
                              return step.text + "（" + reason + "）";
                            })
                            .join("、")}
                        </span>
                      )}
                      {progress &&
                        !merging &&
                        (t.state === "review" ||
                          (t.state === "doing" && progress.phase === "returned")) && (
                          <div className="task-automation" data-phase={progress.phase}>
                            <span>{progress.message}</span>
                            {!!progress.history.length && (
                              <small>
                                已返工 {progress.history.length} / {progress.maxReworks} 次
                              </small>
                            )}
                          </div>
                        )}
                      <TaskCoordination
                        projectId={ready && !fixture ? project.id : undefined}
                        settings={settings}
                        item={{ objective: o, task: t, blockedBy }}
                      />
                      {planned && !code && <span className="task-delivery">直接交付</span>}
                      {tree && (
                        <span className="task-delivery">
                          {tree.phase === "merged"
                            ? "已合并"
                            : tree.phase === "recycled"
                              ? "已回收"
                              : merging
                                ? "待合并"
                                : "独立分支"}{" "}
                          · {tree.branch}
                        </span>
                      )}
                      {paused && <span className="task-paused">已暂停</span>}
                      {t.state === "todo" && held ? (
                        <div className="task-blocked">
                          {held}
                          <button className="work-link" onClick={() => locate({ view: "team" })}>
                            检查配置
                          </button>
                          {scheduled && !paused && !run?.state && (
                            <button
                              type="button"
                              className="work-link"
                              disabled={disabled || pending || settings?.paused}
                              onClick={() => void control("retryDispatch", { objectiveId: o.id })}
                            >
                              重试派发
                            </button>
                          )}
                        </div>
                      ) : (
                        scheduled &&
                        !run?.state &&
                        t.state === "todo" &&
                        !blocked &&
                        !paused && (
                          <span className="task-paused">
                            {settings?.paused
                              ? "项目调度已暂停"
                              : full
                                ? "并发已满，等待自动派发"
                                : "等待自动派发"}
                          </span>
                        )
                      )}
                      {w ? (
                        <button
                          type="button"
                          className="task-owner"
                          title={(w.archivedAt != null ? "已归档 · " : "进入会话 · ") + w.name}
                          disabled={!ready || w.archivedAt != null}
                          onClick={() => onSession(w.id)}
                        >
                          <SessionAvatar workspace={w} />
                          <span>
                            {w.agents.map((a) => a.name).join("、") || "暂无 Agent"} · {w.name}
                            {w.archivedAt != null && "（已归档）"}
                          </span>
                        </button>
                      ) : (
                        <span className="task-owner">
                          {t.session
                            ? "原会话不可用"
                            : t.state === "done"
                              ? "未记录负责人"
                              : "暂无负责人"}
                        </span>
                      )}
                      {t.state === "done" && ready && !fixture && (
                        <AcceptedPreview projectId={project.id} objectiveId={o.id} taskId={t.id} />
                      )}
                      <footer>
                        <span title={new Date(o.updatedAt).toLocaleString()}>
                          目标更新 {formatRelative(o.updatedAt, now)}
                        </span>
                        {dispatch && run?.state ? (
                          <span className="task-paused">
                            {run.state === "paused" ? "计划已暂停" : "计划已取消"}
                          </span>
                        ) : dispatch && !blocked && (code || (planned && !scheduled)) && !paused ? (
                          scheduled ? (
                            <span className="task-delivery">{held ? "等待重试" : "自动派发"}</span>
                          ) : (
                            <button
                              type="button"
                              className="work-link"
                              disabled={disabled || pending}
                              onClick={() => void control("launchStep", { objectiveId: o.id })}
                            >
                              {held ? "重试启动" : code ? "启动独立工作树" : "启动直接交付"}
                            </button>
                          )
                        ) : dispatch && !blocked ? (
                          <button
                            type="button"
                            className="work-link"
                            disabled={disabled || (scheduled && full && t.state === "todo")}
                            title={
                              scheduled && full && t.state === "todo"
                                ? "项目并发已满，请等待空闲名额"
                                : undefined
                            }
                            onClick={() => setEdit({ action: "assign", objective: o, task: t })}
                          >
                            {paused ? "继续或改派" : "分配任务"}
                          </button>
                        ) : run?.state !== "cancelled" &&
                          t.state === "doing" &&
                          w?.projectLink?.role === "worker" &&
                          !w.projectLink.unreported ? (
                          <button
                            type="button"
                            className="work-link"
                            disabled={disabled}
                            onClick={() => setEdit({ action: "pause", objective: o, task: t })}
                          >
                            暂停任务
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="work-link"
                            disabled={!ready}
                            onClick={open}
                          >
                            {merging
                              ? "去合并"
                              : t.state === "review"
                                ? "去验收"
                                : blocked
                                  ? "查看依赖"
                                  : "查看目标"}
                            <Icon name="chevron" />
                          </button>
                        )}
                      </footer>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {edit && (
        <TaskEditor
          edit={edit}
          projectId={project.id}
          runs={settings?.runs}
          objectives={objectives.filter(
            (o) => settings?.runs[o.area]?.state !== "cancelled" || edit.action !== "create",
          )}
          workers={workers.filter((w) => {
            const key = edit.action === "assign" ? edit.objective.id + "/" + edit.task.id : "";
            const own = settings?.trees?.[key];
            if (
              !own &&
              edit.action === "assign" &&
              edit.task.id === "t1" &&
              settings?.runs[edit.objective.area]?.code
            )
              return w.cwd === project.root;
            return own
              ? own.cwd === w.cwd
              : !Object.values(settings?.trees ?? {}).some((tree) => tree.cwd === w.cwd);
          })}
          ready={!disabled}
          onClose={() => setEdit(null)}
          onSaved={() => {
            apply({
              lane: edit.action === "assign" ? "doing" : "todo",
              ...(edit.action === "create" && { query: "", goal: "", owner: "" }),
              ...(edit.action === "assign" && { owner: "" }),
            });
            setEdit(null);
          }}
        />
      )}
    </section>
  );
}
