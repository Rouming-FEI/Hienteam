import { useMemo, useState, type ReactNode } from "react";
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

const views = [
  { key: "overview", label: "项目概览", icon: "layers" },
  { key: "incidents", label: "异常中心", icon: "inbox" },
  { key: "history", label: "项目动态", icon: "inbox" },
  { key: "tasks", label: "任务看板", icon: "board" },
  { key: "plan", label: "执行计划", icon: "network" },
  { key: "agents", label: "Agent 状态", icon: "activity" },
  { key: "collab", label: "项目协作", icon: "branch" },
  { key: "quality", label: "测试验收", icon: "checklist" },
  { key: "team", label: "团队配置", icon: "team" },
] as const;

export function ProjectWork({
  children,
  pending,
  archived,
  ...props
}: WorkProps & { archived: Workspace[]; children: ReactNode; pending: ReactNode }) {
  const [{ view, filter, period }, setTab] = useState<{
    view: (typeof views)[number]["key"];
    filter?: StartedPlan;
    period?: Period;
  }>({ view: "overview" });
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
      <nav className="work-views" aria-label="项目视图">
        {views.map(({ key, icon, label }) => (
          <button
            key={key}
            type="button"
            aria-pressed={view === key}
            onClick={() => setTab({ view: key })}
          >
            <Icon name={icon} />
            {label}
          </button>
        ))}
      </nav>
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
      ) : view === "collab" ? (
        <Collaboration key={props.project.id} {...props} />
      ) : view === "quality" ? (
        <QualitySettings key={props.project.id} {...props} items={items} />
      ) : view === "team" ? (
        <TeamSettings {...props} />
      ) : view === "plan" ? (
        <ExecutionPlanner {...props} objectives={objectives} draft={draft} onStarted={openPlan} />
      ) : view === "tasks" ? (
        <TaskBoard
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
    </>
  );
}
