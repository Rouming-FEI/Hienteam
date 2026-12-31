import { dispatchedCount, resolveRole, type WorkerRole } from "../../../shared/teams";
import type { BoardRegistry } from "./board-registry";
import type { Objective } from "./objectives";
import type { ProjectStore } from "./store";
import type { TeamStore } from "./teams";
import { prepareTree } from "../repo/task-trees";
import type { ExecutionPlan } from "../../../shared/execution-plan";
import type { BudgetRules } from "../../../shared/budget";
import type { Activity } from "./activity";
import type { ProjectSessions } from "./project-sessions";
import { BudgetBlocked, DispatchBudget } from "./budget";

export class PlanDispatcher {
  readonly budget: DispatchBudget;
  private preparing = new Map<string, Set<string>>();
  private queued = new Set<string>();
  private closed = false;
  constructor(
    private teams: TeamStore,
    private projects: ProjectStore,
    private registry: BoardRegistry,
    private launch: (pid: string, objective: Objective, role: WorkerRole, reuse: boolean) => void,
    activity: () => Activity,
    sessions: ProjectSessions,
    defaultModel: () => string,
  ) {
    this.budget = new DispatchBudget(teams, projects, registry, activity, sessions, defaultModel);
  }

  close() {
    this.closed = true;
    this.budget.close();
  }

  isPreparing(pid: string, area: string) {
    return [...(this.preparing.get(pid) ?? [])].some((key) => key.startsWith(area + "/"));
  }

  remember(
    pid: string,
    area: string,
    plan: ExecutionPlan,
    automatic: boolean,
    worktrees = false,
    target?: string,
    requirement?: string,
    budget?: BudgetRules,
    reworkOf?: string,
  ) {
    this.teams.update(pid, (team) => {
      if (budget) (team.budgets ??= {})[area] = { version: 1, rules: budget };
      const now = Date.now();
      team.runs[area] = {
        reworkOf,
        introduced: Object.fromEntries(plan.steps.map((t) => [area + "/" + t.id, now])),
        automatic,
        title: plan.title,
        requirement,
        ...(worktrees
          ? { target, code: plan.steps.filter((s) => !s.direct).map((s) => area + "/" + s.id) }
          : {}),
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
      const run = team.runs[area];
      if (run.state === "cancelled") throw Error("计划已取消。");
      run.automatic = automatic;
    });
    this.registry.changed(pid);
  }

  schedule(pid: string) {
    if (this.closed) return;
    if (!this.projects.get(pid)) this.budget.watching.delete(pid);
    for (const other of this.budget.watching) if (other !== pid) this.enqueue(other, true);
    this.enqueue(pid, false);
  }

  private enqueue(pid: string, refresh: boolean) {
    if (this.closed || this.queued.has(pid)) return;
    const team = this.teams.get(pid);
    if (!team || (!refresh && (team.paused || !Object.values(team.runs).some((r) => r.automatic))))
      return;
    this.queued.add(pid);
    // Coalesce the board writes of a report or decision before picking the next assignments.
    queueMicrotask(() => {
      try {
        if (this.closed || !this.projects.get(pid)) return;
        if (refresh) this.registry.publish(pid);
        this.dispatch(pid);
      } catch (err) {
        console.error("[dispatch] Cannot update plan", pid, err);
      } finally {
        this.queued.delete(pid);
      }
    });
  }

  checkAssignment(pid: string, objective: Objective, taskId: string, returning = false) {
    const team = this.teams.get(pid);
    const run = team?.runs[objective.area];
    if (run?.state && !returning)
      throw Error(run.state === "paused" ? "计划已暂停，请先恢复。" : "计划已取消。");
    if (!team || !run || taskId !== "t1" || !run.roles[objective.id]) return;
    const all = this.registry.objectives(pid);
    if (objective.dependsOn.some((id) => !all.some((o) => o.id === id && o.status === "done")))
      throw Error("请先完成依赖目标再派发任务。");
    if (!run.automatic || objective.tasks.some((t) => t.id === taskId && t.state === "doing"))
      return;
    if (dispatchedCount(team, all) >= team.config.concurrency)
      throw Error("自动计划已达到项目并发上限，请等待空闲名额。");
  }

  startStep(pid: string, o: Objective, automatic: boolean) {
    const team = this.teams.get(pid);
    const run = team?.runs[o.area];
    const project = this.projects.get(pid);
    const task = o.tasks.find((t) => t.id === "t1");
    if (
      !team ||
      !project ||
      project.archivedAt != null ||
      !run?.code ||
      run.state ||
      !run.roles[o.id] ||
      run.automatic !== automatic ||
      o.status !== "active" ||
      o.archived ||
      task?.state !== "todo" ||
      task.session
    )
      throw Error("计划任务不可派发，请刷新任务。");
    const all = this.registry.objectives(pid);
    if (o.dependsOn.some((id) => !all.some((d) => d.id === id && d.status === "done")))
      throw Error("请等待前置任务交付。");
    const profile = resolveRole({ roles: run.profiles }, run.roles[o.id]);
    if (!run.code.includes(o.id)) {
      this.launch(pid, o, profile, true);
      return;
    }
    const jobs = this.preparing.get(pid) ?? new Set<string>();
    if (jobs.has(o.id)) return;
    this.budget.preview(pid, o, profile);
    jobs.add(o.id);
    this.preparing.set(pid, jobs);
    const key = o.id + "/t1";
    const heads = o.dependsOn.flatMap((id) => team.trees?.[id + "/t1"]?.head ?? []);
    const prepare = async () => {
      const tree = await prepareTree(project.root, team.trees?.[key], run.target, heads);
      if (this.closed || this.projects.get(pid) !== project || project.archivedAt != null) return;
      const latest = this.registry.objective(pid, o.id);
      if (latest.updatedAt !== o.updatedAt || latest.status !== "active" || latest.archived) return;
      const current = this.teams.get(pid)!;
      const live = current.runs[o.area];
      if (!live || live.state === "cancelled") return;
      if (live.target && live.target !== tree.target) throw Error("请核对计划目标分支。");
      if (latest.dependsOn.some((id) => this.registry.objective(pid, id).status !== "done")) return;
      const deferred =
        live.state === "paused" || live.automatic !== automatic || (automatic && current.paused);
      this.teams.update(pid, (state) => {
        (state.trees ??= {})[key] = tree;
        const live = state.runs[o.area];
        live.target ??= tree.target;
        if (!deferred) delete live.held[o.id];
      });
      if (deferred) return;
      if (
        automatic &&
        dispatchedCount(current, this.registry.objectives(pid)) >= current.config.concurrency
      )
        return;
      this.launch(pid, latest, resolveRole({ roles: live.profiles }, live.roles[o.id]), false);
    };
    void prepare()
      .catch((err: unknown) => {
        if (
          err instanceof BudgetBlocked ||
          this.closed ||
          this.projects.get(pid) !== project ||
          project.archivedAt != null
        )
          return;
        this.failed(
          pid,
          o,
          err instanceof Error && /^[\u4e00-\u9fff]/.test(err.message)
            ? err.message
            : "派发失败，请检查工作树与模型。",
        );
      })
      .finally(() => {
        jobs.delete(o.id);
        if (!jobs.size) this.preparing.delete(pid);
        if (!this.closed && this.projects.get(pid) === project && project.archivedAt == null)
          this.registry.changed(pid);
      })
      .catch(() => console.error("[dispatch] Could not update worktree assignment", o.id));
  }

  private failed(pid: string, o: Objective, reason: string) {
    const latest = this.registry.objective(pid, o.id);
    if (latest.updatedAt !== o.updatedAt || latest.archived || latest.status !== "active") return;
    const task = latest.tasks.find((t) => t.id === "t1");
    if (task?.state !== "todo" || task.session) return;
    this.teams.update(pid, (t) => {
      const run = t.runs[o.area],
        policy = t.config.coordination;
      if (!run || !run.roles[o.id] || run.state === "cancelled") return;
      const count = (run.starts?.[o.id]?.count ?? 0) + 1;
      if (run.automatic && policy?.enabled && count <= policy.retries) {
        (run.starts ??= {})[o.id] = {
          at: Date.now() + 30000 * count,
          count,
          updatedAt: latest.updatedAt,
        };
        reason += " 等待自动重试 " + count + "/" + policy.retries;
      } else if (run.starts) delete run.starts[o.id];
      run.held[o.id] = reason;
    });
  }

  private dispatch(pid: string) {
    const p = this.projects.get(pid);
    const team = this.teams.get(pid);
    if (!p || p.archivedAt != null || !team || team.paused) return;
    const all = new Map(this.registry.objectives(pid).map((o) => [o.id, o]));
    const runs = Object.values(team.runs).filter((r) => r.automatic && !r.state);
    const preparing = this.preparing.get(pid);
    let available =
      team.config.concurrency - dispatchedCount(team, all.values()) - (preparing?.size ?? 0);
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
          preparing?.has(id) ||
          run.held[id]
        )
          continue;
        if (o.dependsOn.some((dep) => all.get(dep)?.status !== "done")) continue;
        try {
          if (run.code?.includes(id)) this.startStep(pid, o, true);
          else this.launch(pid, o, resolveRole({ roles: run.profiles }, name), true);
          available--;
        } catch (error) {
          if (error instanceof BudgetBlocked) continue;
          this.failed(pid, o, "派发失败，请检查模型和工作目录。");
          this.registry.changed(pid);
        }
      }
  }
}
