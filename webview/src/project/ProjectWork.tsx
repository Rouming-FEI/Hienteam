import { useLayoutEffect, useMemo, useState, useRef, type ReactNode } from "react";
import { planLimits } from "../../../shared/execution-plan";
import type { IntakeSnapshot, IntakeSource, StepScope } from "../../../shared/intake";
import type { DeliveryPreview } from "../../../shared/review";
import type { Position } from "./location";
import { IntakePanel } from "./IntakePanel";
import { BudgetPanel } from "./BudgetPanel";
import { ReleasePanel } from "./ReleasePanel";
import { ProjectOverview } from "./ProjectOverview";
import { Collaboration } from "./Collaboration";
import { Icon } from "../panels/Icon";
import type { Objective, Workspace } from "../state/useServer";
import { isBroken, relations, compareObjectives } from "./board";
import { TaskBoard } from "./TaskBoard";
import { ExecutionPlanner } from "./ExecutionPlanner";
import { nextId, request, usePlanDraft, type StartedPlan } from "./usePlanDraft";
import { QualitySettings } from "./QualitySettings";
import { TeamSettings } from "./TeamSettings";
import { AgentStatus } from "./AgentStatus";
import type { WorkItem, WorkProps } from "./work";

const views = [
  { key: "overview", label: "项目概览", icon: "layers" },
  { key: "history", label: "项目动态", icon: "inbox" },
  { key: "intake", label: "需求池", icon: "inbox" },
  { key: "tasks", label: "任务看板", icon: "board" },
  { key: "plan", label: "执行计划", icon: "network" },
  { key: "agents", label: "Agent 状态", icon: "activity" },
  { key: "collab", label: "项目协作", icon: "branch" },
  { key: "quality", label: "测试验收", icon: "checklist" },
  { key: "release", label: "需求交付", icon: "reviewed" },
  { key: "budget", label: "资源预算", icon: "activity" },
  { key: "team", label: "团队配置", icon: "team" },
] as const;

export function ProjectWork({
  children,
  pending,
  archived,
  position,
  navigate,
  onSource,
  ...props
}: WorkProps & {
  archived: Workspace[];
  children: ReactNode;
  pending: ReactNode;
  position: Position;
  navigate: (position: Position, replace?: boolean) => void;
  onSource: (source: IntakeSource) => void;
}) {
  const { view, filter, period } = position;
  const current = useRef<Position | null>(null);
  useLayoutEffect(() => {
    current.current = position;
    return () => {
      current.current = null;
    };
  }, [position]);
  const setTab = (next: Position) => navigate(next);
  const openPlan = (plan: StartedPlan) => {
    if (current.current === position && view === "plan") setTab({ view: "tasks", filter: plan });
  };
  const draft = usePlanDraft(props.project.id, props.ready && !props.fixture, openPlan);
  const { project } = props;
  const [replace, confirm] = useState<Parameters<typeof draft.update>[0]>();
  function prepare(
    text: string,
    role: string,
    scope?: StepScope,
    rework?: { area: string; version: string },
  ) {
    if (draft.sending || draft.waiting) throw Error("请先等待当前计划生成或停止等待。");
    const task = text.replace(/[\r\n]+/g, " ");
    const next = {
      planId: nextId(),
      requirement: text.slice(0, planLimits.requirement),
      plan: {
        title: task.slice(0, planLimits.title),
        steps: [{ id: "t1", role, text: task.slice(0, planLimits.text), dependsOn: [] }],
      },
      intake: scope ? { scopes: { t1: scope } } : undefined,
      rework,
      automatic: false,
      budget: undefined,
      worktrees: undefined,
    };
    if (draft.requirement || draft.plan || draft.intake) confirm(next);
    else {
      draft.update(next);
      setTab({ view: "plan" });
    }
  }
  async function copy({ objective: o, task: t }: WorkItem) {
    const source = position;
    const projectId = project.id;
    const [pool, result] = await Promise.all([
      request<IntakeSnapshot>("intake", { projectId, request: { op: "read" } }),
      t.state === "done"
        ? request<{ preview?: DeliveryPreview }>("deliveryPreview", {
            projectId,
            objectiveId: o.id,
            taskId: t.id,
          })
        : undefined,
    ]);
    if (current.current !== source) return;
    const scope = t.id === "t1" ? pool.scopes[o.area]?.[o.id.slice(o.area.length + 1)] : undefined;
    const recorded = result?.preview?.delivery?.criteria.map((c) => c.text).join("\n");
    const role = project.team?.runs[o.area]?.roles[o.id] || "开发";
    prepare(t.text, role, scope?.criteria || !recorded ? scope : { ...scope, criteria: recorded });
  }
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
  const goPlan = (area: string) =>
    setTab({ view: "tasks", filter: { area, title: project.team?.runs[area]?.title ?? area } });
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
      {replace && (
        <div role="alert" className="plan-replace">
          执行计划中已有草稿，是否替换？
          <button className="home-button" onClick={() => confirm(undefined)}>
            取消
          </button>
          <button
            className="home-button"
            onClick={() => {
              draft.update(replace);
              confirm(undefined);
              setTab({ view: "plan" });
            }}
          >
            替换草稿
          </button>
        </div>
      )}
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
      ) : view === "intake" ? (
        <IntakePanel
          {...props}
          draft={draft}
          onSource={onSource}
          onPlan={() => setTab({ view: "plan" })}
        />
      ) : view === "budget" ? (
        <BudgetPanel {...props} />
      ) : view === "release" ? (
        <ReleasePanel
          {...props}
          ready={props.ready && !draft.sending && !draft.waiting}
          onPlan={goPlan}
          onRework={(area, text, version) => prepare(text, "开发", undefined, { area, version })}
        />
      ) : view === "collab" ? (
        <Collaboration key={props.project.id} {...props} />
      ) : view === "quality" ? (
        <QualitySettings key={props.project.id} {...props} items={items} />
      ) : view === "team" ? (
        <TeamSettings {...props} />
      ) : view === "plan" ? (
        <ExecutionPlanner
          {...props}
          objectives={objectives}
          draft={draft}
          onStarted={openPlan}
          single={position.single}
          onTeam={() => setTab({ view: "team" })}
        />
      ) : view === "tasks" ? (
        <TaskBoard
          {...props}
          position={position}
          locate={(next) => navigate(next, next.view === "tasks")}
          onFirst={(single) => setTab({ view: "plan", single })}
          onCopy={copy}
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
