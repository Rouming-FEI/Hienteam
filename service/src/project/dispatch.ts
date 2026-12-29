import { dispatchedCount, resolveRole, type WorkerRole } from "../../../shared/teams";
import type { BoardRegistry } from "./board-registry";
import type { Objective } from "./objectives";
import type { ProjectStore } from "./store";
import type { TeamStore } from "./teams";
import type { ExecutionPlan } from "../../../shared/execution-plan";

export class PlanDispatcher {
  private queued = new Set<string>();
  private closed = false;
  constructor(
    private teams: TeamStore,
    private projects: ProjectStore,
    private registry: BoardRegistry,
    private launch: (pid: string, objective: Objective, role: WorkerRole, reuse: boolean) => void,
  ) {}

  close() {
    this.closed = true;
  }

  remember(pid: string, area: string, plan: ExecutionPlan, automatic: boolean) {
    this.teams.update(pid, (team) => {
      team.runs[area] = {
        automatic,
        profiles: team.config.roles,
        held: {},
        roles: Object.fromEntries(plan.steps.map((t) => [area + "/" + t.id, t.role])),
      };
    });
    this.registry.changed(pid);
  }

  enable(pid: string, area: string, automatic: boolean) {
    const found = this.registry.objectives(pid).filter((o) => !o.archived && o.area === area);
    if (!found.length) throw Error("计划不存在或已归档。");
    this.teams.update(pid, (team) => {
      if (!team.runs[area]) {
        // Plans created before team profiles had one t1 per step, with the role in the title.
        const roles: Record<string, string> = {};
        for (const o of found) {
          if (!o.tasks.some((t) => t.id === "t1")) continue;
          roles[o.id] = o.title.split(" · ").at(-1)?.replace(/^\d+ /, "").slice(0, 40) || "开发";
        }
        team.runs[area] = { automatic, profiles: team.config.roles, roles, held: {} };
      }
      team.runs[area].automatic = automatic;
    });
    this.registry.changed(pid);
  }

  schedule(pid: string) {
    if (this.closed || this.queued.has(pid)) return;
    const team = this.teams.get(pid);
    if (!team || team.paused || !Object.values(team.runs).some((r) => r.automatic)) return;
    this.queued.add(pid);
    // Coalesce the board writes of a report or decision before picking the next assignments.
    queueMicrotask(() => {
      try {
        if (!this.closed) this.dispatch(pid);
      } catch (err) {
        console.error("[dispatch] Cannot update plan", pid, err);
      } finally {
        this.queued.delete(pid);
      }
    });
  }

  checkAssignment(pid: string, objective: Objective, taskId: string) {
    const team = this.teams.get(pid);
    const run = team?.runs[objective.area];
    if (!team || !run?.automatic || taskId !== "t1" || !run.roles[objective.id]) return;
    const all = this.registry.objectives(pid);
    if (objective.dependsOn.some((id) => !all.some((o) => o.id === id && o.status === "done")))
      throw Error("请先完成依赖目标再派发任务。");
    if (objective.tasks.some((t) => t.id === taskId && t.state === "doing")) return;
    if (dispatchedCount(team, all) >= team.config.concurrency)
      throw Error("自动计划已达到项目并发上限，请等待空闲名额。");
  }

  private dispatch(pid: string) {
    const p = this.projects.get(pid);
    const team = this.teams.get(pid);
    if (!p || p.archivedAt != null || !team || team.paused) return;
    const all = new Map(this.registry.objectives(pid).map((o) => [o.id, o]));
    const runs = Object.values(team.runs).filter((r) => r.automatic);
    let available = team.config.concurrency - dispatchedCount(team, all.values());
    for (const run of runs)
      for (const [id, name] of Object.entries(run.roles)) {
        if (available <= 0) return;
        const o = all.get(id);
        const t = o?.tasks.find((t) => t.id === "t1");
        if (
          !o ||
          o.archived ||
          o.status !== "active" ||
          !t ||
          t.state !== "todo" ||
          t.session ||
          run.held[id]
        )
          continue;
        if (o.dependsOn.some((dep) => all.get(dep)?.status !== "done")) continue;
        try {
          this.launch(pid, o, resolveRole({ roles: run.profiles }, name), true);
          available--;
        } catch {
          this.teams.update(pid, (state) => {
            state.runs[o.area].held[id] = "派发失败，请检查模型和工作目录。";
          });
          this.registry.changed(pid);
        }
      }
  }
}
