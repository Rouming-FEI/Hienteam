import { useState, Fragment } from "react";
import type { ProjectEvent } from "../../../shared/collaboration";
import { releaseSummary, type ReleaseStatus } from "../../../shared/release";
import { copyText } from "../chat/clipboard";
import { formatRelative } from "../format";
import { Icon } from "../panels/Icon";
import {
  category,
  counts,
  eventLabels,
  filters,
  periodEntries,
  periods,
  reportText,
  type Overview,
  type Period,
} from "./digest";
import type { HistoryData } from "./useTimeline";
import type { WorkProps } from "./work";
import type { StartedPlan } from "./usePlanDraft";

type Links = WorkProps & { onPlan: (plan: StartedPlan) => void };
const day = (ms: number) => new Date(ms).toLocaleDateString("zh-CN");
const time = (ms: number) =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function HistoryStatus({ history }: { history: HistoryData }) {
  if (history.failed)
    return (
      <p className="co-warning" role="alert">
        未能加载项目动态{" "}
        <button className="work-link" onClick={history.reload}>
          重试加载动态
        </button>
      </p>
    );
  if (!history.events.length)
    return (
      <p className="overview-muted">
        {history.loaded ? "还没有记录到项目动态" : "等待同步项目动态…"}
      </p>
    );
  return null;
}
export function EventList({
  events,
  now,
  compact,
  project,
  team,
  onBoard,
  onPlan,
  onSession,
  ready,
}: Links & { events: ProjectEvent[]; now: number; compact?: boolean }) {
  return (
    <div className={"history-list" + (compact ? " compact" : "")}>
      {events.map((e, i) => {
        const o = project.objectives.find((o) => o.id === e.objectiveId);
        const area = e.area;
        const run = area && project.team?.runs[area];
        const workspace = team.find((w) => w.id === e.sessionId);
        const open =
          o && "tasks" in o && !o.archived && o.status !== "dropped"
            ? () =>
                onBoard(
                  project.id,
                  o.id,
                  o.tasks.some((t) => t.id === e.taskId) ? e.taskId : undefined,
                )
            : area && run
              ? () => onPlan({ area, title: run.title || e.title })
              : workspace
                ? () => onSession(workspace.id)
                : undefined;
        const body = (
          <>
            <time dateTime={new Date(e.at).toISOString()}>
              {compact ? formatRelative(e.at, now) : time(e.at)}
            </time>
            <i aria-hidden="true" data-kind={e.kind} />
            <span className="history-body">
              <span>
                {e.agent && <b>{e.agent} · </b>}
                {eventLabels[e.kind]}
              </span>
              <strong>{e.title}</strong>
              {e.detail && (!compact || ["check", "report", "ai", "resolved"].includes(e.kind)) && (
                <small>{e.detail}</small>
              )}
            </span>
          </>
        );
        return (
          <Fragment key={e.id}>
            {!compact && (!i || day(events[i - 1].at) !== day(e.at)) && (
              <h3>{day(e.at) === day(now) ? "今天" : day(e.at)}</h3>
            )}
            {open ? (
              <button className="history-entry" type="button" disabled={!ready} onClick={open}>
                {body}
              </button>
            ) : (
              <div className="history-entry">{body}</div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

export function ProjectHistory({
  history,
  now,
  initial,
  data,
  releases,
  onPeriod,
  ...props
}: Links & {
  history: HistoryData;
  now: number;
  data: Overview;
  initial?: Period;
  releases?: ReleaseStatus[];
  onPeriod: (period: Period) => void;
}) {
  const [filter, select] = useState<keyof typeof filters>("all");
  const [limit, show] = useState(30);
  const [copy, setCopy] = useState("");
  const { events, cursor } = history;
  const unseen = periodEntries(events, "away", now, cursor, history.through);
  const period = initial ?? (unseen.length ? "away" : "today");
  const range = periodEntries(events, period, now, cursor, history.through);
  const visible = range.filter((e) => filter === "all" || category(e.kind) === filter);
  const stats = counts(range);
  const name = period === "week" ? "周报" : period === "today" ? "日报" : "摘要";
  const reports = new Map<string, ProjectEvent>();
  for (const e of range)
    if ((e.kind === "report" || e.kind === "submitted") && e.detail) {
      const key = e.sessionId || e.agent || "Worker";
      if (!reports.has(key)) reports.set(key, e);
    }
  const next = data.rows.filter((r) =>
    ["待合并", "待验收", "待派发", "执行中", "任务暂停", "计划暂停", "调度暂停"].includes(r.state),
  );
  const truncated = !!events.length && events.at(-1)!.id > 1 && range.includes(events.at(-1)!);
  const copyReport = async () => {
    const date =
      period === "week" || period === "away" || period === "all"
        ? [day(range.at(-1)?.at ?? now), day(now)].join(" – ")
        : day(now);
    const text =
      reportText(
        props.project.name +
          " · " +
          (period === "away" ? "离开期间" : "") +
          name +
          " · " +
          date +
          (truncated ? "（仅含最近记录）" : ""),
        range,
        data.blockers.map((b) => b.targets.map((t) => t.title).join("、") + " · " + b.reason),
        next.map((r) => [r.agent, r.t.text, r.state].join(" · ")),
      ) +
      (releases?.length
        ? "\n\n## 当前需求交付状态\n" + releases.map(releaseSummary).join("\n\n")
        : "");
    setCopy((await copyText(text)) ? "已复制" : "复制失败，请重试");
  };
  return (
    <div className="project-history">
      <div className="history-tools">
        <nav aria-label="摘要时段">
          {(Object.keys(periods) as Period[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={period === key}
              onClick={() => {
                onPeriod(key);
                select("all");
                show(30);
                setCopy("");
              }}
            >
              {periods[key]}
            </button>
          ))}
        </nav>
        <span role="status">{copy}</span>
        <button
          type="button"
          className="home-button"
          disabled={!history.loaded}
          onClick={() => void copyReport()}
        >
          <Icon name="files" />
          复制{name}
        </button>
      </div>
      <div className="history-columns">
        <section className="history-summary" aria-label="工作摘要">
          <h2>工作摘要</h2>
          <div className="history-counts">
            {Object.entries(stats).map(([label, n]) => (
              <div key={label}>
                <strong>{history.loaded ? n : "—"}</strong>
                {label}
              </div>
            ))}
          </div>
          {period === "away" &&
            (unseen.length ? (
              <div className="confirm-handoff">
                <button
                  className="home-button"
                  disabled={history.saving || !props.ready || history.failed}
                  onClick={() => void history.confirm()}
                >
                  确认本次交接
                </button>
                <small>确认截至第 {history.through} 条动态，不会关闭待办。</small>
              </div>
            ) : (
              <p className="overview-muted">没有未确认的交接。</p>
            ))}
          {history.notice && <p role="status">{history.notice}</p>}
          {truncated && <p className="overview-muted">当前仅包含最近 {events.length} 条记录。</p>}
          <h3>
            当前阻塞 <span>{data.blockers.length}</span>
          </h3>
          {!data.blockers.length && <p className="overview-muted">暂无阻塞</p>}
          {data.blockers.map(({ targets, reason }, i) => {
            const links = targets.map((b) => (
              <button
                key={b.objectiveId + "/" + b.taskId}
                type="button"
                className="history-action"
                disabled={!props.ready}
                onClick={() => props.onBoard(props.project.id, b.objectiveId, b.taskId)}
              >
                <strong>{b.title}</strong>
                {targets.length === 1 && <small>{reason}</small>}
              </button>
            ));
            return targets.length === 1 ? (
              <Fragment key={i}>{links}</Fragment>
            ) : (
              <details key={i} className="shared-blocker">
                <summary>
                  <span>{targets.length} 项任务等待同一前置条件</span>
                  <small>{reason}</small>
                </summary>
                {links}
              </details>
            );
          })}
          <h3>
            Agent 工作汇报 <span>{reports.size}</span>
          </h3>
          {!reports.size && <p className="overview-muted">这段时间没有新的汇报</p>}
          {[...reports].map(([key, r]) => (
            <div key={key} className="history-report">
              <strong>{r.agent || "Worker"}</strong>
              <small>{day(r.at) === day(now) ? time(r.at) : day(r.at)}</small>
              <p>{r.detail}</p>
            </div>
          ))}
          <h3>下一步</h3>
          {!next.length && <p className="overview-muted">暂无可推进的任务</p>}
          {next.map((r) => (
            <button
              type="button"
              className="history-action"
              key={r.key}
              disabled={!props.ready}
              onClick={() => props.onBoard(props.project.id, r.o.id, r.t.id)}
            >
              <strong>{r.t.text}</strong>
              <small>
                {r.agent} · {r.state}
              </small>
            </button>
          ))}
        </section>
        <section className="history-detail" aria-label="动态时间线">
          <div className="home-heading">
            <h2>
              项目动态 <span>{visible.length}</span>
            </h2>
            <label className="home-filter">
              <Icon name="filter" />
              {filters[filter]}
              <Icon name="chevronDown" />
              <select
                aria-label="筛选项目动态"
                value={filter}
                onChange={(e) => {
                  select(e.target.value as keyof typeof filters);
                  show(30);
                }}
              >
                {Object.entries(filters).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <HistoryStatus history={history} />
          {history.loaded && !!events.length && !visible.length && (
            <p className="overview-muted">这段时间没有符合条件的动态</p>
          )}
          <EventList {...props} events={visible.slice(0, limit)} now={now} />
          {visible.length > limit && (
            <button type="button" className="home-expand" onClick={() => show(limit + 30)}>
              查看更多动态
            </button>
          )}
        </section>
      </div>
    </div>
  );
}
