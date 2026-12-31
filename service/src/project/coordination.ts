import { z } from "zod";
import {
  dispatchedCount,
  resolveRole,
  type Recovery,
  type WorkerRole,
  type ProjectTeam,
} from "../../../shared/teams";
import { HandoffJournal, type Transfer } from "./handoff";
import { transferContext } from "./handoff-context";
import { brief } from "./handoff-scope";
import type { Workspace } from "../workspace/workspace";
import type { ProjectHost } from "./project-host";
import type { ProjectSessions } from "./project-sessions";
import type { TeamStore } from "./teams";
import type { ProjectStore } from "./store";
import type { BoardRegistry } from "./board-registry";
import type { Objective, Task } from "./objectives";
import type { PanelToolset } from "./tools";
import type { Activity } from "./activity";
import type { WorkerScheduler } from "./worker-scheduler";

type Hooks = {
  replace: (pid: string, o: Objective, profile: WorkerRole, handoff: string, cwd?: string) => void;
  hold: (pid: string, o: Objective, reason: string) => void;
  stopConsultant: (w: Workspace) => void;
  consult: (
    pid: string,
    o: Objective,
    w: Workspace,
    r: WorkerRole,
    prompt: string,
  ) => { reviewer: Workspace; abort: () => void };
  checkTree: (pid: string, o: Objective, w: Workspace) => void;
};
const note = z.string().trim().min(1).max(1600);
export const RECOVERY_ORIGIN = "任务恢复";
const refusal = "Only the assigned Worker can request coordination.";
function owner(o: Objective) {
  return o.tasks.find((t) => t.id === "t1" && t.state === "doing")?.session;
}
function automaticStep(team: ProjectTeam, o: Objective) {
  const run = team.runs[o.area];
  return run?.automatic && run.roles[o.id] && !o.archived && o.status === "active";
}

export class Coordination {
  private closed = false;
  private timer: ReturnType<typeof setInterval>;
  private helping = new Map<string, () => void>();
  private journal: HandoffJournal;
  constructor(
    private host: ProjectHost,
    private sessions: ProjectSessions,
    private store: ProjectStore,
    private teams: TeamStore,
    private registry: BoardRegistry,
    private scheduler: WorkerScheduler,
    private activity: Activity,
    private hooks: Hooks,
  ) {
    this.journal = new HandoffJournal(activity);
    this.timer = setInterval(() => this.scan(), 30000);
    this.timer.unref();
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const cancel of this.helping.values()) cancel();
  }

  history(pid: string, oid: string, taskId?: string) {
    this.registry.objective(pid, oid);
    return this.journal.history(pid, oid, taskId);
  }

  private context(pid: string, o: Objective, task: Task, kind: Transfer["kind"], reason: string) {
    return transferContext(
      pid,
      o,
      task,
      this.teams.get(pid),
      this.activity,
      this.registry,
      this.host,
      kind,
      reason,
    );
  }

  manual(pid: string, o: Objective, taskId: string, to: Workspace) {
    const task = o.tasks.find((t) => t.id === taskId);
    if (!task?.session || task.session === to.id) return;
    const context = this.context(pid, o, task, "manual", "手动改派给其他 Worker");
    return {
      prompt: context.prompt(to.projectLink?.isolated === true),
      commit: () => this.journal.append(pid, context.record, to.id),
    };
  }

  private replace(
    pid: string,
    o: Objective,
    profile: WorkerRole,
    kind: Transfer["kind"],
    reason: string,
    cwd?: string,
  ) {
    const context = this.context(
      pid,
      o,
      o.tasks.find((t) => t.id === "t1")!,
      kind,
      reason,
    );
    this.hooks.replace(pid, o, profile, context.prompt(profile.tools === "isolated"), cwd);
    const session = owner(this.registry.objective(pid, o.id))!;
    this.journal.append(pid, context.record, session);
    return session;
  }

  private assignment(w: Workspace) {
    if (this.closed || w.isArchived) return;
    const link = w.projectLink!;
    const pid = link.projectId;
    const team = this.teams.get(pid);
    const policy = team?.config.coordination;
    const project = this.store.get(pid);
    if (!project || project.archivedAt != null || !team || !policy?.enabled) return;
    let o: Objective | undefined;
    for (const candidate of this.registry.objectives(pid)) {
      if (owner(candidate) !== w.id) continue;
      if (o) return;
      o = candidate;
    }
    if (!o || !automaticStep(team, o)) return;
    const paused = team.paused || !!team.runs[o.area].state;
    return { pid, link, team, policy, o, paused };
  }

  private assigned(w: Workspace) {
    this.sessions.checkReporting(w);
    const assignment = this.assignment(w);
    if (!assignment || assignment.paused)
      throw Error("仅运行中的自动计划可发起协调，请检查团队设置和任务归属。");
    return assignment;
  }
  tools(w: Workspace, base: PanelToolset): PanelToolset {
    const link = w.projectLink!;
    if (
      link.role !== "worker" ||
      link.isolated ||
      link.unreported ||
      !this.teams.get(link.projectId)?.config.coordination?.enabled
    )
      return base;
    return {
      ...base,
      tools: [
        ...base.tools,
        {
          name: "request_role_help",
          description:
            "Ask an available project role for a focused second opinion. Wait for its reply here. The helper does not take ownership. Use the exact role name.",
          shape: { role: z.string().min(1), question: note },
          subagentRefusal: refusal,
          handler: async (a) => this.help(w, z.string().parse(a.role), note.parse(a.question)),
        },
        {
          name: "request_handoff",
          description:
            "When you cannot proceed, summarize work, files, checks and remaining steps. Stop working and end the turn after a successful request. Do not call finish_task.",
          shape: { summary: note },
          subagentRefusal: refusal,
          handler: (a) =>
            Promise.resolve().then(() => {
              const { pid, team, o } = this.assigned(w);
              const record = this.record(team, o, w);
              if (
                !team.config.coordination?.reassign ||
                record.previous ||
                record.requested ||
                this.activeHelp(team, o.id)
              )
                throw Error("当前无法自动改派，请向 Lead 汇报。");
              const summary = brief(note.parse(a.summary));
              this.save(pid, o, {
                ...record,
                requested: summary,
                requestTurn: w.lastTurns()[0]?.input.id,
                message: "已申请交接，等待本轮结束。",
                at: Date.now(),
              });
              return "已记录交接。请结束本轮，不要提交验收。";
            }),
        },
      ],
      instructions:
        base.instructions +
        "\n自动计划遇到专业问题时可用 request_role_help 咨询其他角色。无法继续时用 request_handoff 交接。可用角色：" +
        this.teams
          .get(link.projectId)!
          .config.roles.filter((r) => r.tools !== "isolated")
          .map((r) => r.name)
          .join("、"),
    };
  }

  private activeHelp(team: ProjectTeam, id: string) {
    return team.assistance?.[id]?.state === "working";
  }
  private async help(w: Workspace, name: string, question: string) {
    const { pid, team, o } = this.assigned(w);
    const role = team.config.roles.find((r) => r.name === name && r.tools !== "isolated");
    if (!role || role.name === team.workers[w.id]?.name)
      throw Error("请选择团队中的其他可协作角色。");
    if (this.activeHelp(team, o.id) || this.record(team, o, w).requested)
      throw Error("当前任务正在协调中。");
    if (dispatchedCount(team, this.registry.objectives(pid)) >= team.config.concurrency)
      throw Error("项目并发已满，请稍后重试或向 Lead 汇报。");
    const context = this.context(
      pid,
      o,
      o.tasks.find((t) => t.id === "t1")!,
      "assistance",
      question,
    );
    context.record.assistance = { role: brief(name), state: "working" };
    const prompt = [role.prompt, context.prompt(false)].join("\n");
    const { reviewer: helper, abort } = this.hooks.consult(pid, o, w, role, prompt);
    this.journal.append(pid, context.record, helper.id);
    const requestId = helper.messages.find((m) => m.from?.role === "panel")?.id;
    const job = {
      role: name,
      session: w.id,
      helper: helper.id,
      at: Date.now(),
      question: brief(question),
    };
    let success = false;
    let answer = "协助中断，请重试。";
    try {
      this.teams.update(pid, (t) => {
        (t.assistance ??= {})[o.id] = { ...job, state: "working" };
      });
      this.registry.changed(pid);
      await new Promise<void>((resolve) => {
        const stop = () => {
          clearInterval(timer);
          resolve();
        };
        const timer = setInterval(() => {
          const state = this.teams.get(pid);
          if (
            this.closed ||
            helper.isQuiet ||
            helper.isArchived ||
            !state ||
            !this.activeHelp(state, o.id) ||
            Date.now() - job.at >= 180000 ||
            !this.host.workspace(helper.id) ||
            !this.host.workspace(w.id) ||
            w.isIdle ||
            state.paused ||
            state.runs[o.area]?.state ||
            !state.config.coordination?.enabled
          )
            stop();
        }, 250);
        this.helping.set(helper.id, stop);
      });
      if (this.closed || !helper.isQuiet || helper.isArchived || w.isIdle) throw Error(answer);
      const current = this.assigned(w);
      if (current.o.id !== o.id) throw Error(answer);
      const turn = helper.lastDelivered().find((t) => t.input.id === requestId);
      if (!turn || turn.since || turn.stopped) throw Error(answer);
      const reply = turn.replies.at(-1);
      if (reply?.status !== "done" || !reply.content.trim()) throw Error(answer);
      answer = brief(reply.content);
      success = true;
      return answer;
    } finally {
      this.helping.delete(helper.id);
      if (!helper.isQuiet) abort();
      if (!this.closed && this.store.get(pid)) {
        if (helper.isIdle && !helper.isArchived) this.host.archiveWorkspaces(helper);
        this.journal.answer(pid, o.id, helper.id, success ? "answered" : "failed", answer);
        this.teams.update(pid, (t) => {
          const request = t.assistance?.[o.id];
          if (request?.helper === helper.id)
            Object.assign(request, { state: success ? "answered" : "failed", answer });
        });
        this.registry.changed(pid);
      }
    }
  }

  private record(team: ProjectTeam, o: Objective, w: Workspace): Recovery {
    const prev = team.recovery?.[o.id];
    if (prev?.session !== w.id) return { session: w.id, retries: 0, at: Date.now(), message: "" };
    if (prev.requested && prev.requestTurn !== w.lastTurns()[0]?.input.id)
      return { ...prev, requested: undefined, requestTurn: undefined };
    return prev;
  }
  private save(pid: string, o: Objective, record: Recovery) {
    this.teams.update(pid, (t) => {
      (t.recovery ??= {})[o.id] = record;
    });
    this.registry.changed(pid);
  }

  private recoveryTarget(w: Workspace) {
    const link = w.projectLink;
    if (link?.role !== "worker" || link.unreported || !w.messagesLoaded || w.agents.size !== 1)
      return;
    return this.assignment(w);
  }

  managesRestart(w: Workspace) {
    return !!this.recoveryTarget(w);
  }

  idle(w: Workspace) {
    const target = this.recoveryTarget(w);
    if (!target || target.paused) return false;
    const { pid, link, team, o, policy } = target;
    const last = w.lastDelivered()[0];
    const agent = w.resolveAgent()!;
    const pending = agent.retryPending;
    const canSwitch =
      pending &&
      last &&
      !last.since &&
      (last.input.from?.role === "lead" || last.input.from?.role === "panel") &&
      policy.reassign &&
      policy.fallbackModel &&
      policy.fallbackModel !== agent.info.model;
    if (
      !w.isQuiet &&
      !(canSwitch && w.isIdle && w.agentInfo(agent).state === "idle" && !agent.retryTaskIds)
    )
      return true;
    const record = this.record(team, o, w);
    const turn = w.lastTurns()[0];
    const explicit = record.requested;
    if (team.recovery?.[o.id]?.requested && (!explicit || turn?.stopped === "user")) {
      this.save(pid, o, {
        ...record,
        requested: undefined,
        requestTurn: undefined,
        message: "原回合已中止或有新消息，交接已取消。",
        at: Date.now(),
      });
    }
    if (
      !turn ||
      turn.stopped === "user" ||
      (!explicit &&
        (!last ||
          last.stopped === "user" ||
          last.answered ||
          last.since ||
          !["lead", "panel"].includes(last.input.from?.role ?? "")))
    )
      return true;
    const reply = turn.replies.at(-1);
    if (!explicit && !pending && last.stopped !== "restart" && reply?.status !== "error")
      return true;
    if (pending && (!canSwitch || record.previous)) return true;
    const problem =
      explicit ||
      (pending
        ? "模型额度不足"
        : last.stopped === "restart"
          ? "服务重启中断任务"
          : brief(reply?.events?.filter((e) => e.kind === "error").at(-1)?.content || "执行失败"));
    const run = team.runs[o.area];
    const profile = team.workers[w.id] ?? resolveRole({ roles: run.profiles }, run.roles[o.id]);
    const action = turn.stopped === "restart" ? "恢复" : "重试";
    const contextLimit =
      !explicit &&
      !pending &&
      /context[_ -](?:length[_ -]exceeded|window|limit)|maximum context length|prompt is too long|上下文.{0,10}(?:不足|已满|过长|超限)/i.test(
        problem,
      );
    const canRetry =
      !explicit &&
      !pending &&
      !(contextLimit && policy.reassign) &&
      !record.previous &&
      record.retries < policy.retries;
    try {
      if (canRetry) {
        this.hooks.checkTree(pid, o, w);
        const message =
          action + " " + (record.retries + 1) + "/" + policy.retries + " · " + problem;
        const body =
          message +
          "\n请核对当前文件和已完成工作，继续原任务，避免重复操作。完成后用 finish_task 提交验收。";
        this.scheduler.spaceStart(w);
        this.sessions.deliver(
          w,
          body,
          { role: "panel", workspaceId: w.id, name: RECOVERY_ORIGIN },
          body,
        );
        this.save(pid, o, {
          ...record,
          retries: record.retries + 1,
          message,
          at: Date.now(),
          warnedAt: undefined,
        });
        return true;
      }
      if (policy.reassign && !record.previous) {
        const kind = pending
          ? "quota"
          : explicit
            ? "requested"
            : contextLimit
              ? "context"
              : last.stopped === "restart"
                ? "restart"
                : "failure";
        const replacement = pending
          ? { ...profile, model: policy.fallbackModel, effort: "" }
          : profile;
        const next = this.replace(pid, o, replacement, kind, problem, w.cwd);
        if (pending) w.dropLeadRetries();
        if (last) w.markAnswered(last.input.id);
        if (explicit) {
          link.handedOffTurn = turn.input.id;
          this.scheduler.showAwaiting(w);
        }
        this.host.persistWorkspace(w);
        this.save(pid, o, {
          session: next,
          previous: w.id,
          retries: record.retries,
          at: Date.now(),
          handoff: problem,
          message: pending
            ? "已切换备用模型 · " + policy.fallbackModel
            : "已改派给新的 " + profile.name,
        });
        return true;
      }
    } catch (error) {
      if (owner(this.registry.objective(pid, o.id)) !== w.id) return true;
      if (pending) return true;
      this.hooks.hold(
        pid,
        o,
        "恢复失败 · " + brief(error instanceof Error ? error.message : "请手动处理。"),
      );
      return true;
    }
    this.hooks.hold(pid, o, "自动恢复次数已用尽，请继续或手动改派。");
    return true;
  }

  private missing(pid: string, o: Objective, id: string, team: ProjectTeam) {
    const run = team.runs[o.area];
    const prev = team.recovery?.[o.id];
    if (team.config.coordination?.reassign && !prev?.previous) {
      const profile = team.workers[id] ?? resolveRole({ roles: run.profiles }, run.roles[o.id]);
      try {
        const handoff = "服务重启后原会话缺失。";
        const session = this.replace(pid, o, profile, "missing", handoff);
        this.save(pid, o, {
          session,
          previous: id,
          retries: prev?.retries ?? 0,
          handoff,
          message: "重启后已改派给新的 " + profile.name,
          at: Date.now(),
        });
        return;
      } catch {
        if (owner(this.registry.objective(pid, o.id)) !== id) return;
      }
    }
    this.hooks.hold(pid, o, "原 Worker 不可用，请检查后重新分配。");
  }

  scan(restart = false) {
    if (this.closed) return;
    for (const project of this.store.list()) {
      const pid = project.id;
      try {
        const team = this.teams.get(pid);
        if (!team || project.archivedAt != null) continue;
        const interrupted = restart
          ? Object.entries(team.assistance ?? {}).filter(
              ([, a]) => a.state === "working" && !this.helping.has(a.helper),
            )
          : [];
        if (interrupted.length) {
          // Startup has already scheduled queued messages. Remove the orphaned prompt
          // before returning its slot, even if coordination was disabled in the meantime.
          for (const [, a] of interrupted) {
            const w = this.host.workspace(a.helper);
            const link = w?.projectLink;
            if (
              !w ||
              w.isArchived ||
              link?.projectId !== pid ||
              link.role !== "worker" ||
              !link.isolated ||
              !link.unreported
            )
              continue;
            this.hooks.stopConsultant(w);
            if (w.isIdle) this.host.archiveWorkspaces(w);
          }
          this.teams.update(pid, (t) => {
            for (const [id, a] of interrupted)
              t.assistance![id] = { ...a, state: "failed", answer: "重启中断协助，请重新申请。" };
          });
          for (const [id, a] of interrupted)
            this.journal.answer(pid, id, a.helper, "failed", "重启中断协助，请重新申请。");
          this.registry.changed(pid);
        }
        if (!team.config.coordination?.enabled || team.paused) continue;
        for (const o of this.registry.objectives(pid)) {
          if (!automaticStep(team, o) || team.runs[o.area].state) continue;
          const run = team.runs[o.area];
          const retry = run.starts?.[o.id];
          if (
            retry &&
            run.held[o.id] &&
            retry.count <= team.config.coordination.retries &&
            retry.updatedAt === o.updatedAt &&
            retry.at <= Date.now() &&
            o.tasks.some((t) => t.id === "t1" && t.state === "todo" && !t.session)
          ) {
            this.teams.update(pid, (state) => {
              delete state.runs[o.area].held[o.id];
            });
            this.registry.changed(pid);
          }
          const id = owner(o);
          if (!id) continue;
          const w = this.host.workspace(id);
          if (!w && restart) {
            this.missing(pid, o, id, team);
            continue;
          }
          if (!w || w.isArchived || !w.agents.size) {
            this.hooks.hold(pid, o, "原 Worker 不可用，请检查后重新分配。");
            continue;
          }
          if (w.isDisposed || !w.messagesLoaded || w.projectLink?.unreported) continue;
          if (w.isQuiet || w.resolveAgent()?.retryPending) {
            this.idle(w);
            continue;
          }
          const lead = this.sessions.leadOf(pid);
          const latest = Math.max(o.updatedAt, w.lastActivityAt);
          if (
            !lead ||
            lead.isArchived ||
            Date.now() - latest < team.config.coordination.stallMinutes * 60000
          )
            continue;
          const record = this.record(team, o, w);
          if (
            w.agents.size !== 1 ||
            w.agentInfo(w.resolveAgent()!).state !== "working" ||
            w.lastDelivered()[0]?.since
          )
            continue;
          const progress = this.activity.timeline
            .read(pid)
            .find((e) => e.kind === "report" && e.objectiveId === o.id && e.sessionId === id);
          if (record.warnedAt && record.warnedAt >= Math.max(latest, progress?.at ?? 0)) continue;
          if (progress && Date.now() - progress.at < team.config.coordination.stallMinutes * 60000)
            continue;
          const message =
            "长时间未汇报 · " + w.name + " · " + o.title + "。请核对进展，不要重复派发。";
          this.sessions.deliver(
            lead,
            message,
            { role: "panel", workspaceId: id, name: "任务巡检" },
            message,
          );
          this.save(pid, o, { ...record, message, at: Date.now(), warnedAt: Date.now() });
        }
      } catch {
        console.error("[coordination] Cannot reconcile project", pid);
      }
    }
  }
}
