import { useMemo, useState, type ReactNode } from "react";
import { livePlan } from "../../../shared/live-plan";
import type { Objective } from "../state/useServer";
import { Icon } from "../panels/Icon";
import { agentState } from "../workspace/agents";
import { overview, periodEntries, counts, type Overview, type Period } from "./digest";
import { request, type StartedPlan } from "./usePlanDraft";
import { useTimeline, type HistoryData } from "./useTimeline";
import { useWorkTime, type WorkItem, type WorkProps } from "./work";
import { ProjectHistory, EventList, HistoryStatus } from "./ProjectHistory";
import { useReleases } from "./ReleasePanel";
import { releaseLabels } from "../../../shared/release";

type Props = WorkProps & {
  items: WorkItem[];
  all: Objective[];
  onPlan: (plan: StartedPlan) => void;
};
function PlanCard({
  plan,
  history,
  props,
}: {
  plan: Overview["plans"][number];
  history: HistoryData;
  props: Props;
}) {
  const { project, ready, fixture, onPlan, onBoard, all } = props;
  const { area, title, tasks, done, status, next, closed, run } = plan;
  const [busy, save] = useState(false);
  const [error, warn] = useState("");
  const [more, show] = useState(false);
  const recent = history.events.find(
    (e) => e.area === area && e.detail && ["report", "submitted", "resolved"].includes(e.kind),
  );
  const visible = tasks
    .filter((r) => r.state !== "已完成")
    .sort((a, b) => Number(b.t.state !== "todo") - Number(a.t.state !== "todo"));
  const totals = new Map<string, number>();
  for (const r of visible) totals.set(r.state, 1 + (totals.get(r.state) ?? 0));
  const ratio = Math.round((done * 100) / tasks.length);
  const pause = run?.state !== "paused";
  async function toggle() {
    if (!project.team || busy) return;
    save(true);
    warn("");
    try {
      await request("controlPlan", {
        projectId: project.id,
        area,
        basis: livePlan(area, project.team, all).basis,
        operation: pause ? "pause" : "resume",
      });
    } catch (e) {
      warn(e instanceof Error ? e.message : "请稍后重试。");
    } finally {
      save(false);
    }
  }
  return (
    <section className="overview-plan" aria-label={title}>
      <header>
        <Icon name="layers" />
        <h3>{title}</h3>
        <span className="overview-state" data-state={status}>
          {status}
        </span>
      </header>
      <div className="overview-meter">
        <strong>{ratio}%</strong>
        <span>
          <i style={{ width: ratio + "%" }} />
        </span>
        <span>
          已完成任务 {done}/{tasks.length}
        </span>
      </div>
      {visible.length >= 3 && (
        <div className="overview-breakdown">
          {[...totals].map(([label, n]) => (
            <span key={label}>
              {label} {n}
            </span>
          ))}
        </div>
      )}
      {(more ? tasks : visible.slice(0, 3)).map(({ o, t, key, state, agent, reason }) => (
        <button
          type="button"
          key={key}
          className="overview-step"
          disabled={!ready}
          onClick={() => onBoard(project.id, o.id, t.id)}
          title={reason || t.text}
        >
          <span>{agent}</span>
          <strong>{t.text}</strong>
          <span className="overview-state" data-state={state}>
            {state}
          </span>
        </button>
      ))}
      <div className="overview-notes">
        {recent && (
          <p>
            <span>最近进展</span>
            <span title={recent.detail}>{recent.detail}</span>
          </p>
        )}
        {next && !closed && (
          <p>
            <span>下一步</span>
            {next.reason ||
              (next.state === "待验收"
                ? "验收 "
                : next.state === "待合并"
                  ? "合并 "
                  : next.state === "任务暂停"
                    ? "恢复 "
                    : "") + next.t.text}
          </p>
        )}
      </div>
      <footer>
        {tasks.length > Math.min(3, visible.length) && (
          <button
            type="button"
            className="work-link"
            aria-expanded={more}
            onClick={() => show(!more)}
          >
            {more ? "收起任务" : "全部 " + tasks.length + " 项"}
            <Icon name="chevronDown" />
          </button>
        )}
        {run && !closed && run.state !== "cancelled" && (
          <button
            type="button"
            className="home-button"
            title="控制本计划的新派发与自动返工，正在执行的任务继续运行"
            disabled={!ready || fixture || busy}
            onClick={() => void toggle()}
          >
            {pause ? "暂停计划" : "恢复计划"}
          </button>
        )}
        <button className="home-button" type="button" onClick={() => onPlan({ area, title })}>
          查看详情
          <Icon name="arrowRight" />
        </button>
      </footer>
      {error && (
        <p className="co-warning" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function ProjectOverview({
  children,
  pending,
  detailed,
  initial,
  navigate,
  ...props
}: Props & {
  children: ReactNode;
  pending: ReactNode;
  detailed: boolean;
  initial?: Period;
  navigate: (view: "plan" | "agents" | "history" | "tasks" | "release", period?: Period) => void;
}) {
  const history = useTimeline(props);
  const { project, team, items, all } = props;
  const data = useMemo(() => overview(project, items, all, team), [project, items, all, team]);
  const now = useWorkTime();
  const [expanded, setExpanded] = useState(false);
  const active = data.plans.filter((plan) => !plan.closed);
  const past = data.plans.filter((plan) => plan.closed);
  const { releases, error } = useReleases(
    project,
    props.ready && !props.fixture && (detailed || past.length > 0),
  );
  const shown = expanded ? [...active, ...past] : active.slice(0, 3);
  const agents = team.flatMap((w) => w.agents).filter((a) => agentState(a) === "working").length;
  const today = counts(periodEntries(history.events, "today", now, null));
  const away = periodEntries(history.events, "away", now, history.cursor, history.through).length;
  if (detailed)
    return (
      <ProjectHistory
        {...props}
        initial={initial}
        history={history}
        now={now}
        data={data}
        releases={releases}
        onPeriod={(period) => navigate("history", period)}
      />
    );
  return (
    <>
      <div className="overview-summary" aria-label="项目概况">
        <button type="button" onClick={() => navigate("tasks")}>
          <strong>{data.rows.filter((r) => r.t.state === "doing").length}</strong>执行中
        </button>
        <button type="button" onClick={() => navigate("agents")}>
          <strong>{agents}</strong>活跃 Agent
        </button>
        <button type="button" onClick={() => navigate("history", "today")}>
          <strong>{history.loaded ? today.完成任务 : "—"}</strong>今日完成任务
        </button>
        <button
          type="button"
          data-warn={data.blockers.length > 0}
          onClick={() => navigate("history")}
        >
          <strong>{data.blockers.length}</strong>当前阻塞
        </button>
        <button type="button" className="summary-open" onClick={() => navigate("history")}>
          {away > 0 && <span>新增 {away} 条</span>}工作摘要 <Icon name="arrowRight" />
        </button>
      </div>
      <div className="home-columns overview-layout">
        <div className="home-overview">
          <div className="overview-plans">
            <div className="home-heading">
              <h2>
                计划进度 <span>{active.length}</span>
              </h2>
              <button type="button" className="work-link" onClick={() => navigate("plan")}>
                <Icon name="plus" />
                新建计划
              </button>
            </div>
            {shown.map((plan) => (
              <PlanCard key={plan.area} plan={plan} props={props} history={history} />
            ))}
            {!shown.length && <p className="overview-muted">暂无进行中的计划</p>}
            {error && <p className="overview-muted">{error}</p>}
            {releases
              ?.filter((r) => r.state !== "working" && r.state !== "pending")
              .map((r) => (
                <button key={r.area} className="home-expand" onClick={() => navigate("release")}>
                  {r.title} · {releaseLabels[r.state]} <Icon name="arrowRight" />
                </button>
              ))}
            {data.plans.length > Math.min(3, active.length) && (
              <button type="button" className="home-expand" onClick={() => setExpanded(!expanded)}>
                {expanded ? "收起计划" : "全部 " + data.plans.length + " 个计划"}
                <Icon name="chevronDown" />
              </button>
            )}
          </div>
          {children}
        </div>
        <div className="home-pending">
          <section className="overview-latest" aria-label="最近动态">
            <div className="home-heading">
              <h2>最近动态</h2>
              <button
                type="button"
                className="work-link"
                onClick={() => navigate("history", "all")}
              >
                查看全部 <Icon name="arrowRight" />
              </button>
            </div>
            <HistoryStatus history={history} />
            <EventList {...props} events={history.events.slice(0, 3)} compact now={now} />
          </section>
          {pending}
        </div>
      </div>
    </>
  );
}
