import { useMemo, type ReactNode } from "react";
import type { Period } from "./digest";
import { IncidentCenter } from "./IncidentCenter";
import { ProjectOverview } from "./ProjectOverview";
import { Collaboration } from "./Collaboration";
import { Icon } from "../panels/Icon";
import type { Objective, Workspace } from "../state/useServer";
import { isBroken, relations, compareObjectives } from "./board";
import { TaskBoard } from "./TaskBoard";
import { ExecutionPlanner } from "./ExecutionPlanner";
import { usePlanDraft, type StartedPlan } from "./usePlanDraft";
import { QualitySettings } from "./QualitySettings";
import { TeamSettings } from "./TeamSettings";
import { AgentStatus } from "./AgentStatus";
import type { WorkProps } from "./work";

import { useProjectValue, ViewPosition } from "./ViewPosition";
import { Discussions } from "./Discussions";
import { Leadership } from "./Leadership";
import { DeliveryCenter } from "./DeliveryCenter";
import "./operations.css";
const groups = [
  {
    label: "项目概览",
    icon: "layers",
    tabs: [
      ["overview", "进度总览"],
      ["history", "项目动态"],
      ["incidents", "异常中心"],
      ["metrics", "效率统计"],
    ],
  },
  {
    label: "任务管理",
    icon: "board",
    tabs: [
      ["tasks", "任务看板"],
      ["plan", "执行计划"],
    ],
  },
  {
    label: "Agent 团队",
    icon: "team",
    tabs: [
      ["agents", "Agent 状态"],
      ["discussions", "团队讨论"],
      ["team", "团队配置"],
    ],
  },
  {
    label: "交付中心",
    icon: "checklist",
    tabs: [
      ["delivery", "交付列表"],
      ["quality", "测试验收"],
      ["git", "Git 协作"],
    ],
  },
  {
    label: "项目设置",
    icon: "network",
    tabs: [
      ["memory", "共享记忆"],
      ["policy", "Lead 巡检"],
    ],
  },
] as const;
type View = (typeof groups)[number]["tabs"][number][0];

export function ProjectWork({
  children,
  pending,
  archived,
  ...props
}: WorkProps & { archived: Workspace[]; children: ReactNode; pending: ReactNode }) {
  const [{ view, filter, period }, setTab] = useProjectValue<{
    view: View;
    filter?: StartedPlan;
    period?: Period;
  }>(props.project.id, "tab", { view: "overview" });
  const current = groups.find((group) => group.tabs.some(([key]) => key === view)) ?? groups[0];
  const openPlan = (plan: StartedPlan) =>
    setTab((current) => (current.view === "plan" ? { view: "tasks", filter: plan } : current));
  const draft = usePlanDraft(props.project.id, props.ready && !props.fixture, openPlan);
  const { objectives, items, all } = useMemo(() => {
    const all = props.project.objectives.filter((o): o is Objective => !isBroken(o));
    const links = relations(all);
    const objectives = all
      .filter((o) => !o.archived && (o.status === "active" || o.status === "done"))
      .sort(compareObjectives);
    const items = objectives.flatMap((objective) =>
      objective.tasks
        .filter((t) => t.state !== "dropped")
        .map((task) => ({
          objective,
          task,
          blockedBy: links.get(objective.id)!.blockedBy,
        })),
    );
    return { objectives, items, all };
  }, [props.project.objectives]);
  return (
    <>
      <nav className="primary-views" aria-label="项目视图">
        {groups.map((group) => (
          <button
            type="button"
            key={group.label}
            aria-pressed={group === current}
            onClick={() => setTab({ view: group.tabs[0][0] })}
          >
            <Icon name={group.icon} />
            {group.label}
          </button>
        ))}
      </nav>
      <nav className="section-views" aria-label={current.label + "视图"}>
        {current.tabs.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === view}
            onClick={() => setTab({ view: key })}
          >
            {label}
          </button>
        ))}
      </nav>
      <ViewPosition
        key={view === "history" ? "overview" : view}
        scope={JSON.stringify([props.project.id, view, filter?.area])}
      >
        {view === "overview" || view === "history" ? (
          <ProjectOverview
            {...props}
            all={all}
            items={items}
            pending={pending}
            detailed={view === "history"}
            initial={period}
            navigate={(view, period) => setTab({ view, period })}
            onPlan={(filter) => setTab({ view: "tasks", filter })}
          >
            {children}
          </ProjectOverview>
        ) : view === "incidents" ? (
          <IncidentCenter {...props} items={items} />
        ) : view === "discussions" ? (
          <Discussions {...props} items={items} />
        ) : view === "policy" ? (
          <Leadership {...props} />
        ) : view === "delivery" ? (
          <DeliveryCenter {...props} items={items} />
        ) : view === "memory" || view === "metrics" || view === "git" ? (
          <Collaboration tab={view} {...props} />
        ) : view === "quality" ? (
          <QualitySettings key={props.project.id} {...props} items={items} />
        ) : view === "team" ? (
          <TeamSettings {...props} />
        ) : view === "plan" ? (
          <ExecutionPlanner {...props} objectives={objectives} draft={draft} onStarted={openPlan} />
        ) : view === "tasks" ? (
          <TaskBoard
            key={filter?.area ?? ""}
            {...props}
            filter={filter}
            dependencies={all}
            clearFilter={() => setTab({ view: "tasks" })}
            team={[...props.team, ...archived]}
            objectives={objectives}
            items={items}
          />
        ) : (
          <AgentStatus {...props} items={items} />
        )}
      </ViewPosition>
    </>
  );
}
