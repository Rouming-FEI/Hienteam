import type { BudgetAlert, BudgetPolicy, BudgetRules, BudgetUsage } from "../../../shared/budget";
import {
  builtInTeams,
  resolveRole,
  type ProjectTeam,
  type WorkerRole,
} from "../../../shared/teams";
import type { Workspace } from "../workspace/workspace";
import type { Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import type { BudgetCommand } from "./budget-schema";
import { measure, restrictedModel, thresholdAlerts } from "./budget-usage";
import type { Objective } from "./objectives";
import type { ProjectSessions } from "./project-sessions";
import type { ProjectStore } from "./store";
import type { TeamStore } from "./teams";

export class BudgetBlocked extends Error {}

export class DispatchBudget {
  readonly watching = new Set<string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private closed = false;

  constructor(
    private teams: TeamStore,
    private projects: ProjectStore,
    private registry: BoardRegistry,
    private activity: () => Activity,
    private sessions: ProjectSessions,
    private defaultModel: () => string,
  ) {}

  close() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.watching.clear();
  }

  private concurrency() {
    let count = 0;
    for (const project of this.projects.list()) {
      if (project.archivedAt != null) continue;
      const assigned = new Set<string>();
      for (const o of this.registry.objectives(project.id)) {
        if (o.archived) continue;
        for (const t of o.tasks) {
          if (t.state !== "doing") continue;
          count++;
          if (t.session) assigned.add(t.session);
        }
      }
      for (const w of this.sessions.workers(project.id))
        if (!assigned.has(w.id) && !w.isArchived && !w.isQuiet) count++;
    }
    return count;
  }

  usage(
    pid: string,
    scopes = ["project", ...Object.keys(this.teams.get(pid)?.runs ?? {})],
    objectives = this.registry.objectives(pid),
  ) {
    const { rows, tasks } = this.activity().budget(pid, objectives);
    const concurrent = this.concurrency();
    const result: Record<string, BudgetUsage> = {};
    for (const key of scopes)
      result[key] = measure(rows, tasks, concurrent, key === "project" ? undefined : key);
    return result;
  }

  team(pid: string): ProjectTeam | undefined {
    const team = this.teams.get(pid);
    if (!team?.budgets) return team;
    clearTimeout(this.timers.get(pid));
    this.timers.delete(pid);
    this.watching.delete(pid);
    const project = this.projects.get(pid);
    if (!project || project.archivedAt != null || this.closed) return team;
    const all = this.registry.objectives(pid);
    const scopes = Object.keys(team.budgets).filter(
      (key) =>
        key === "project" ||
        (team.runs[key] &&
          team.runs[key].state !== "cancelled" &&
          all.some(
            (o) =>
              o.area === key && !o.archived && o.status !== "dropped" && team.runs[key].roles[o.id],
          )),
    );
    if (!scopes.length) return team;
    const budgetAlerts: BudgetAlert[] = [];
    let budgetUsage: Record<string, BudgetUsage>;
    try {
      budgetUsage = this.usage(pid, scopes, all);
    } catch {
      const blocked = scopes.some((key) => team.budgets![key].rules.mode === "block");
      return {
        ...team,
        budgetAlerts: [
          { code: "unavailable", blocked, message: "无法读取用量，请检查项目执行记录。" },
        ],
      };
    }
    let workers: Map<string, Workspace> | undefined;
    for (const key of scopes) {
      const area = key === "project" ? undefined : key;
      const policy = team.budgets[key];
      if (policy.rules.concurrency) this.watching.add(pid);
      budgetAlerts.push(...thresholdAlerts(policy, budgetUsage[key], area));
      if (
        policy.rules.minutes &&
        (budgetUsage[key].minutes ?? 0) < policy.rules.minutes &&
        !this.timers.has(pid) &&
        all.some(
          (o) =>
            !o.archived && (!area || o.area === area) && o.tasks.some((t) => t.state === "doing"),
        )
      ) {
        const timer = setTimeout(() => {
          this.timers.delete(pid);
          this.registry.publish(pid);
        }, 60000);
        timer.unref();
        this.timers.set(pid, timer);
      }
      if (!policy.rules.models?.length || policy.rules.mode === "observe") continue;
      candidates: for (const o of all) {
        if (o.archived || o.status !== "active" || (area && o.area !== area)) continue;
        const run = team.runs[o.area];
        if (run?.state === "cancelled") continue;
        for (const task of o.tasks) {
          const role = task.id === "t1" ? run?.roles[o.id] : undefined;
          let alert: BudgetAlert | undefined;
          if (task.state === "todo" && role) {
            const profile = resolveRole({ roles: run.profiles }, role);
            alert = restrictedModel(policy, role, [profile.model || this.defaultModel()], area);
          } else if (task.state === "doing" && task.session && policy.rules.mode === "alert") {
            workers ??= new Map(this.sessions.workers(pid).map((w) => [w.id, w]));
            const w = workers.get(task.session);
            if (w)
              alert = restrictedModel(
                policy,
                role || team.workers[w.id]?.name || "",
                [...w.agents.values()].map((a) => a.info.model),
                area,
              );
          }
          if (alert) {
            budgetAlerts.push(alert);
            break candidates;
          }
        }
      }
    }
    return { ...team, budgetAlerts, budgetUsage };
  }

  validate(rules: BudgetRules, models: string[], roles: string[]) {
    if (rules.models?.some((model) => !models.includes(model)))
      throw Error("受限模型不可用，请重新选择。");
    if (rules.roles?.some((role) => !roles.includes(role)))
      throw Error("许可角色已变化，请重新选择。");
    if (
      rules.mode !== "observe" &&
      !rules.models?.length &&
      !rules.tokens &&
      !rules.minutes &&
      !rules.failures &&
      !rules.rework &&
      !rules.concurrency
    )
      throw Error("请选择受限模型或至少一个阈值。");
  }

  change(request: BudgetCommand, models: string[]) {
    const { projectId: pid, area, revision, version } = request;
    const project = this.projects.get(pid);
    if (this.closed || !project || project.archivedAt != null) throw Error("项目已归档或不可用。");
    const team = this.teams.get(pid);
    const key = area ?? "project";
    const previous = team?.budgets?.[key];
    const run = area ? team?.runs[area] : undefined;
    if (
      area &&
      (!run ||
        run.state === "cancelled" ||
        !this.registry
          .objectives(pid)
          .some((o) => o.area === area && !o.archived && o.status !== "dropped" && run.roles[o.id]))
    )
      throw Error("计划已取消、归档或不存在。");
    if (
      version !== (previous?.version ?? 0) ||
      revision !== (run ? (run.revision ?? 0) : undefined)
    )
      throw Error("策略或计划已变化，请重新加载。");
    let next: BudgetPolicy;
    if (request.action === "configureBudget") {
      const roles = (team?.config ?? builtInTeams[0]).roles.map((r) => r.name);
      for (const plan of run ? [run] : Object.values(team?.runs ?? {}))
        roles.push(...Object.values(plan.roles));
      this.validate(request.rules, models, roles);
      next = { rules: request.rules, version: version + 1 };
    } else {
      if (!previous || previous.rules.mode !== "block") throw Error("当前没有需要授权的限制。");
      const usage = this.usage(pid, [key])[key];
      const grant = thresholdAlerts(previous, usage, area).flatMap(({ code }) =>
        code === "model" || code === "unavailable" || code === "concurrency" ? [] : [code],
      );
      if (!grant.length) throw Error("没有可授权的阈值，请等待空闲名额或调整角色许可。");
      next = { ...previous, version: version + 1, grant: [...(previous.grant ?? []), ...grant] };
    }
    this.teams.update(pid, (state) => {
      (state.budgets ??= {})[key] = next;
    });
    this.registry.changed(pid);
  }

  assign(pid: string, o: Objective, taskId: string, worker?: Workspace) {
    const team = this.teams.get(pid);
    if (!team?.budgets) return;
    if (!worker) {
      const owner = o.tasks.find((t) => t.id === taskId)?.session;
      if (owner) worker = this.sessions.workers(pid).find((w) => w.id === owner);
    }
    const role = worker && team.workers[worker.id]?.name;
    this.claim(
      pid,
      o,
      taskId,
      role,
      worker ? [...worker.agents.values()].map((a) => a.info.model) : [],
    );
  }

  preview(pid: string, o: Objective, profile: WorkerRole) {
    this.claim(pid, o, "t1", profile.name, [profile.model || this.defaultModel()], {
      preview: true,
    });
  }

  claim(
    pid: string,
    o: Objective | undefined,
    taskId: string | undefined,
    role: string | undefined,
    models: string[],
    options?: { consultant?: boolean; preview?: boolean; transferFrom?: string },
  ) {
    const project = this.projects.get(pid);
    if (this.closed || !project || project.archivedAt != null || o?.archived)
      throw Error("项目或任务已归档，不能派发。");
    const team = this.teams.get(pid);
    if (!team?.budgets) return;
    const area = o && team.runs[o.area]?.roles[o.id] ? o.area : undefined;
    const name =
      (!options?.consultant && area && o && taskId === "t1" && team.runs[area].roles[o.id]) ||
      role ||
      "";
    const keys = (area ? ["project", area] : ["project"]).filter(
      (key) => team.budgets![key]?.rules.mode === "block",
    );
    if (!keys.length) return;
    if (keys.some((key) => team.budgets![key].rules.concurrency)) this.watching.add(pid);
    let usage: Record<string, BudgetUsage>;
    try {
      usage = this.usage(pid, keys);
    } catch {
      throw new BudgetBlocked("无法读取用量，请检查项目执行记录。");
    }
    const existing =
      !options?.consultant && o?.tasks.find((t) => t.id === taskId && t.state === "doing");
    const replacing =
      existing &&
      (!existing.session ||
        existing.session === options?.transferFrom ||
        !this.sessions
          .workers(pid)
          .some((w) => w.id === existing.session && !w.isArchived && !w.isQuiet));
    for (const key of keys) {
      const policy = team.budgets[key];
      if (replacing) usage[key].concurrency--;
      const alert = restrictedModel(policy, name, models) ?? thresholdAlerts(policy, usage[key])[0];
      if (alert)
        throw new BudgetBlocked((key === "project" ? "项目" : "计划") + "预算：" + alert.message);
    }
    if (options?.preview || !keys.some((key) => team.budgets![key].grant)) return;
    this.teams.update(pid, (state) => {
      for (const key of keys) {
        const policy = state.budgets![key];
        if (!policy.grant) continue;
        delete policy.grant;
        policy.version++;
      }
    });
    this.registry.publish(pid);
  }
}
