import type { CollaborationResult } from "../../../shared/collaboration";
import { snapshot } from "../repo/review";
import { incidents, transferableRetry } from "./incidents";
import { Discussions } from "./discussions";
import { Leadership } from "./leadership";
import { Coordination } from "./coordination";
import { ProjectQuality } from "./quality";
import { PlanManagement } from "./plan-management";
import { Timeline } from "./timeline";
import { checkPrerequisites, planTarget } from "../repo/task-trees";
import * as os from "os";
import * as path from "path";
import {
  AGENT_PRESETS,
  MODEL_OPTIONS,
  effortLevelsForModel,
  type Backend,
} from "../config/presets";
import { resolveWorkspacePath } from "../repo/dirs";
import { gitHead, repositoryRoot } from "../repo/git";
import { checkWorkspaceMembership, onHistoryRecovery } from "../workspace/state";
import type { Workspace } from "../workspace/workspace";
import { REVIEW_PROMPT, ReviewAutomation } from "./review-automation";
import { PlanDispatcher } from "./dispatch";
import { TeamStore, applyRole, teamModels, validateRoles } from "./teams";
import { builtInTeams, resolveRole, type WorkerRole } from "../../../shared/teams";
import type { Objective } from "./objectives";
import { ProjectStore, type Project } from "./store";
import { dependencies, type Stamp } from "./objectives";
import { planPrompt, readProposal, writePlan } from "./plans";
import { Delivery } from "./delivery";
import { Activity } from "./activity";
import { ResourceTracker } from "./resources";
import { Collaboration, type CollaborationOp } from "./collaboration";
import type { TaskRequest } from "./task-board";
import { locate, type IssueModule, type ModuleEntry } from "./issues";
import {
  leadToolset,
  workerToolset,
  type PanelApi,
  type PanelToolset,
  type StartSessionArgs,
} from "./tools";
import { requireProject, type ProjectHost, type ProjectInfo } from "./project-host";
import { sessionState } from "./session-format";
import { ProjectSessions } from "./project-sessions";
import { HistoryTools } from "./history-tools";
import { BoardRegistry } from "./board-registry";
import { hasAssignment } from "../../../shared/progress";
import { BOARD_ASSIGNMENT, WorkerScheduler } from "./worker-scheduler";
import { WorkerReports } from "./worker-reports";
import { ObjectiveFormat } from "./objective-format";
import { ObjectiveService } from "./objective-service";
import { DecisionService } from "./decisions";
import { ReviewService, type Locator, type ReviewTarget } from "./review";
import type { ReviewCheck } from "../config/config";

export type { ProjectHost, ProjectInfo } from "./project-host";
export { START_SPACING_MS, SETTLE_MS, awaitsUser } from "./worker-scheduler";

// A long-lived lead has the whole project in its context.
export const LEAD_MODEL = "agy/gemini-4-neon";

// Two leads can keep answering each other with nobody watching; past this
// many messages between two projects within the window, message_project is
// refused until it calms down.
const PEER_LIMIT = 6;
const PEER_WINDOW_MS = 10 * 60_000;

function endCancelledStep(o: Objective): Objective {
  return {
    ...o,
    ...(o.tasks.length === 1
      ? { status: "dropped" as const, reason: "计划已取消，执行已终止" }
      : {}),
    tasks: o.tasks.map((t) => (t.id === "t1" ? { ...t, state: "dropped" } : t)),
  };
}

// Projects: a lead workspace per repository that starts worker sessions
// through the panel tools, keeps the objectives, and talks to other
// projects' leads. Every message between sessions goes through the normal
// send path, shown with its sender (Message.from).
export class ProjectManager {
  private coordination: Coordination;
  private collaboration: Collaboration;
  private activity: Activity;
  readonly resources: ResourceTracker;
  private store: ProjectStore;
  private teams: TeamStore;
  private leadership: Leadership;
  private discussions: Discussions;
  private dispatch: PlanDispatcher;
  private peerLog = new Map<string, number[]>();

  private sessions: ProjectSessions;
  private registry: BoardRegistry;
  private history: HistoryTools;
  private scheduler: WorkerScheduler;
  private reports: WorkerReports;
  private format: ObjectiveFormat;
  private objectives: ObjectiveService;
  private plans: PlanManagement;
  private quality: ProjectQuality;
  readonly reviews: ReviewService;
  private automation: ReviewAutomation;

  constructor(
    private baseDir: string,
    private host: ProjectHost,
    checks: ReviewCheck[] = [],
  ) {
    this.store = new ProjectStore(baseDir);

    this.sessions = new ProjectSessions(host, this.store);
    this.teams = new TeamStore(baseDir, (pid, before, next) =>
      this.activity.timeline.team(pid, before, next),
    );
    this.registry = new BoardRegistry(
      this.store,
      host,
      (id) => this.teams.get(id),
      (id) => this.dispatch.schedule(id),
      (id) => this.activity.timeline.version(id),
    );
    this.dispatch = new PlanDispatcher(this.teams, this.store, this.registry, (pid, o, r, reuse) =>
      this.launchStep(pid, o, r, reuse),
    );
    this.plans = new PlanManagement(this.registry, this.teams, this.dispatch);
    this.history = new HistoryTools(host, this.store, this.sessions);
    this.scheduler = new WorkerScheduler(host, this.store, this.sessions, (w) =>
      this.coordination.managesRestart(w),
    );
    const timeline = new Timeline(
      (pid) => this.activity.file(pid, "timeline"),
      this.registry,
      (id) => host.workspace(id),
    );
    const activity = (this.activity = new Activity(
      baseDir,
      this.sessions,
      this.teams,
      this.store,
      timeline,
    ));
    this.resources = new ResourceTracker(this.registry, this.teams, activity);
    const delivery = new Delivery(this.teams, activity, this.registry, this.host, (pid, o) =>
      this.objectives.saveObjective(pid, o),
    );
    this.collaboration = new Collaboration(
      this.store,
      this.registry,
      this.sessions,
      activity,
      delivery,
      (w) => this.scheduler.spaceStart(w),
    );
    this.leadership = new Leadership(
      this.store,
      this.teams,
      this.registry,
      this.sessions,
      this.activity,
      this.plans,
      this.collaboration,
    );
    this.format = new ObjectiveFormat(host, this.store, this.registry, this.sessions);
    this.objectives = new ObjectiveService(
      this.registry,
      this.sessions,
      (pid, sid) => this.stamp(pid, sid),
      (pid, before, next, report) => {
        this.reviews.track(pid, before, next);
        activity.track(pid, before, next, report);
      },
    );
    this.coordination = new Coordination(
      host,
      this.sessions,
      this.store,
      this.teams,
      this.registry,
      this.scheduler,
      timeline,
      {
        feedback: (pid, o) => activity.lastFeedback(pid, o.id + "/t1"),
        checkTree: (pid, o, w) => this.checkTree(pid, o, "t1", w.cwd),
        replace: (pid, o, r, handoff, cwd) => this.launchStep(pid, o, r, false, handoff, cwd),
        hold: (pid, o, reason) => {
          const worker = host.workspace(o.tasks.find((t) => t.id === "t1")?.session ?? "");
          if (worker) this.reports.markAnswered(worker);
          this.teams.update(pid, (s) => {
            const run = s.runs[o.area];
            if (run.starts) delete run.starts[o.id];
            run.held[o.id] = reason;
          });
          this.objectives.saveObjective(pid, {
            ...o,
            tasks: o.tasks.map((t) => (t.id === "t1" ? { ...t, state: "todo" as const } : t)),
          });
        },
        stopConsultant: (helper) => this.stopConsultant(helper),
        consult: (pid, o, w, r, prompt) =>
          this.startConsultant(pid, w.cwd, "角色协助", o.title, r, prompt, o.id, "t1"),
      },
    );
    this.discussions = new Discussions(
      this.store,
      this.teams,
      this.registry,
      this.sessions,
      activity,
      this.leadership,
      this.coordination,
      this.collaboration,
    );
    this.quality = new ProjectQuality(this.teams, this.registry, activity);
    this.reviews = new ReviewService(
      baseDir,
      checks,
      (r, continuing) => this.reviewTarget(r, false, continuing),
      (target, request, tree, preview) => {
        const { projectId, objectiveId, taskId, session } = target;
        const objective = this.registry.objective(projectId, objectiveId);
        const worker =
          request.action === "return" && session
            ? this.sessions.managed(projectId, session)
            : undefined;
        if (
          worker &&
          (!worker.agents.size || !worker.isIdle || !this.host.restoreWorkspace(worker))
        )
          throw new Error("原 Worker 正忙或无法恢复，请稍后再试。");
        if (
          worker?.projectLink?.isolated &&
          hasAssignment(this.registry.objectives(projectId), worker.id)
        )
          throw new Error("原 Worker 正在处理其他任务，请待其完成或暂停后退回。");
        if (worker) this.dispatch.checkAssignment(projectId, objective, taskId, true);
        const state = request.action === "accept" ? ("done" as const) : ("doing" as const);
        const saveDecision = () =>
          this.objectives.saveObjective(
            projectId,
            {
              ...objective,
              tasks: objective.tasks.map((t) => (t.id === taskId ? { ...t, state } : t)),
            },
            request.action === "return" ? request.feedback : undefined,
          );
        delivery.ensureIdle(target);
        if (request.action === "accept") {
          if (target.managed) return delivery.stage(target, tree, preview);
          saveDecision();
          try {
            activity.accept(projectId, objectiveId + "/" + taskId, tree, false, preview);
          } catch {
            console.error("[activity] Could not save accepted revision", objectiveId, taskId);
          }
        }
        if (request.action === "return")
          this.objectives.onDelivery(projectId, objective, () => {
            saveDecision();
            if (!worker) return;
            const message = `任务退回修改 · ${objectiveId} / ${taskId}\n${target.text}\n\n${request.feedback}\n\n修改后请用 finish_task 重新提交审查。`;
            try {
              this.scheduler.spaceStart(worker);
              this.sessions.deliver(
                worker,
                message,
                { role: "panel", name: "任务验收", workspaceId: worker.id },
                message,
              );
            } catch (error) {
              this.objectives.saveObjective(projectId, objective);
              throw error;
            }
          });
        if (request.action === "return" && target.pendingMerge) delivery.returned(target);
      },
      new DecisionService(
        this.store,
        this.registry,
        this.objectives,
        this.sessions,
        host,
        this.scheduler,
        activity,
      ),
      (t, run) => timeline.check(t, run),
      this.quality,
    );
    this.automation = new ReviewAutomation(
      this.teams,
      this.registry,
      this.reviews,
      this.host,
      (t, r, prompt) => this.startReviewer(t, r, prompt),
    );
    this.reviews.automation = this.automation;
    this.reports = new WorkerReports(
      host,
      this.sessions,
      this.registry,
      this.objectives,
      (location, text, details) => {
        const target = this.reviewTarget(location, true);
        this.reviews.report(target, text, details);
        if (this.registry.objective(location.projectId, location.objectiveId).status === "active")
          this.automation.begin(target);
      },
      (pid, w, text) => timeline.report(pid, w, text),
    );
  }

  async collaborate(pid: string, request: CollaborationOp): Promise<CollaborationResult> {
    const p = this.require(pid);
    if (p.archivedAt != null) throw Error("项目已归档。");
    if (
      request.op === "management" ||
      request.op === "managePolicy" ||
      request.op === "inspectProject" ||
      request.op === "resolveProposal"
    )
      return this.leadership.handle(pid, request);
    if (request.op === "discussions") return this.discussions.handle(pid, request);
    if (request.op === "task") {
      const { objectiveId, taskId } = request;
      const o = this.registry.objective(pid, objectiveId);
      const t = o.tasks.find((x) => x.id === taskId);
      if (!t || o.archived) throw Error("任务已移除。");
      const key = objectiveId + "/" + taskId;
      const metrics = this.activity.metrics(pid, [o]);
      const current =
        t.state === "review"
          ? this.reviewTarget({ projectId: pid, objectiveId, taskId, updatedAt: o.updatedAt })
          : undefined;
      const rounds = this.reviews.rounds(pid, objectiveId, taskId, current);
      const task: import("../../../shared/collaboration").TaskHistory = {
        metrics: metrics.tasks.find((row) => row.key === key),
        usage: metrics.resources?.filter((row) => row.key === key) ?? [],
        events: this.activity.timeline.history(pid, objectiveId, taskId),
        rounds,
      };
      const tree = this.teams.get(pid)?.trees?.[key];
      if (t.state === "done" || tree?.phase === "pending") {
        if (!rounds.length && this.activity.summaries(pid, [o]).get(key)?.receipt) {
          try {
            rounds.push(this.activity.preview(pid, [o], key));
          } catch {
            task.warning = "旧任务没有完整验收记录。";
          }
        }
        if (this.activity.accepted(pid, [o]).some((e) => e.key === key))
          task.patch = (await this.collaboration.handle(pid, { op: "diff", key })).patch;
      } else if (t.session) {
        const cwd = tree?.cwd ?? this.host.workspace(t.session)?.cwd;
        if (cwd)
          try {
            const s = await snapshot(
              p.root,
              cwd,
              tree?.base ?? this.activity.baseline(pid, key, cwd),
            );
            task.patch = {
              title: t.text,
              head: s.head,
              branch: s.branch,
              diff: s.diff,
              truncated: s.truncated,
            };
            if (!tree) task.warning = "共享目录的实时差异可能包含其他任务的修改。";
          } catch {
            task.warning = "当前目录无法读取 Git 差异。";
          }
      }
      return {
        task,
        threads: this.discussions
          .list(pid)
          .filter((d) => d.objectiveId === objectiveId && d.taskId === taskId),
      };
    }
    if (request.op === "incidents")
      return {
        models: teamModels(this.workerModels()),
        incidents: await incidents(
          pid,
          this.registry.objectives(pid),
          this.teams.get(pid),
          this.host,
          this.reviews,
          (loc) => this.reviews.failedChecks(this.reviewTarget(loc)),
          this.activity.timeline.read(pid),
          (key) => this.collaboration.handle(pid, { op: "preview", key }),
        ),
      };
    if (request.op === "takeover") {
      const o = this.registry.objective(pid, request.objectiveId);
      const t = o.tasks.find((t) => t.id === "t1"),
        team = this.teams.get(pid),
        run = team?.runs[o.area];
      const old = t?.session ? this.host.workspace(t.session) : undefined;
      const quota = t?.state === "doing" && old?.resolveAgent()?.retryPending;
      if (
        !team ||
        team.paused ||
        !run?.automatic ||
        run.state ||
        !run.roles[o.id] ||
        o.updatedAt !== request.updatedAt ||
        o.archived ||
        o.status !== "active" ||
        !t ||
        (!quota && !(t.state === "todo" && run.held[o.id] && t.session)) ||
        !this.workerModels().includes(request.model)
      )
        throw Error("任务或模型已变化，请刷新后再试。");
      if (
        old &&
        (!old.isIdle ||
          (quota ? !transferableRetry(old) : !old.isQuiet) ||
          old.projectLink?.unreported ||
          old.projectLink?.projectId !== pid ||
          old.agents.size !== 1 ||
          this.registry.board(pid).assignment(old.id) === "shared")
      )
        throw Error("请核对原会话的执行状态。");
      const profile = resolveRole({ roles: run.profiles }, run.roles[o.id]);
      const feedback = this.activity.lastFeedback(pid, o.id + "/t1");
      const handoff = [
        "人工改派",
        run.held[o.id] || "原模型额度不足",
        team.recovery?.[o.id]?.handoff,
        feedback && "退回意见：" + feedback,
        "请核对现有改动后继续。",
      ]
        .filter(Boolean)
        .join("\n");
      this.launchStep(
        pid,
        o,
        { ...profile, model: request.model, effort: "" },
        false,
        handoff,
        old?.cwd,
      );
      if (old && quota) {
        old.dropLeadRetries();
        this.reports.markAnswered(old);
        this.host.persistWorkspace(old);
      }
      const session = this.registry.objective(pid, o.id).tasks.find((t) => t.id === "t1")!.session!;
      this.teams.update(pid, (s) => {
        delete s.runs[o.area].held[o.id];
        (s.recovery ??= {})[o.id] = {
          session,
          previous: t.session,
          retries: 0,
          at: Date.now(),
          message: "人工改派 · " + request.model,
          handoff,
        };
      });
      this.registry.changed(pid);
      return { message: "已交给新的 " + profile.name };
    }
    return this.collaboration.handle(pid, request);
  }

  changeTask(request: TaskRequest) {
    const { projectId } = request;
    const project = this.require(projectId);
    if (project.archivedAt != null) throw new Error("项目已归档。");
    switch (request.action) {
      case "controlPlan":
      case "revisePlan":
        this.plans.change(project.root, request);
        return { action: request.action };
      case "qualityCatalog":
        return {
          action: request.action,
          ...this.quality.catalog(projectId, project.root, this.reviews.presets(project.root)),
        };
      case "configureQuality":
        this.quality.configure(request, project.root, this.reviews.presets(project.root));
        return { action: request.action };
      case "tryCheck":
        if (this.reviews.busy(project.root)) throw Error("当前目录正在执行验收检查。");
        return {
          action: request.action,
          trial: this.quality.trial(projectId, project.root, request.source, request.version),
        };
      case "stopTrial":
        this.quality.stop(projectId, request.id);
        return { action: request.action };
      case "deliveryPreview":
        return {
          action: request.action,
          preview: this.activity.preview(
            projectId,
            this.registry.objectives(projectId),
            request.objectiveId + "/" + request.taskId,
          ),
        };
      case "teamCatalog":
        return {
          action: request.action,
          templates: this.teams.catalog(),
          checks: this.reviews.presets(project.root),
          models: teamModels(this.workerModels()),
        };
      case "saveTemplate":
        validateRoles(request.config, this.workerModels());
        return {
          action: request.action,
          templates: this.teams.template(request.config.name, request.config, request.replace),
        };
      case "deleteTemplate":
        return { action: request.action, templates: this.teams.template(request.name) };
      case "configureTeam":
        validateRoles(request.config, this.workerModels());
        this.teams.update(projectId, (s) => {
          if (request.qualityVersion !== undefined) {
            if (request.qualityVersion !== (s.quality?.version ?? 0))
              throw Error("配置已变化，请重新加载后再应用。");
            s.quality ??= { version: 0, mode: "manual", checks: [], critical: [] };
          }
          s.config = request.config;
          if (s.quality) {
            s.quality.version++;
            if (!request.config.review?.enabled) s.quality.mode = "manual";
          }
        });
        for (const w of this.sessions.workers(projectId)) {
          if (w.isArchived || w.projectLink?.unreported || w.projectLink?.isolated) continue;
          const tools = this.toolsFor(w);
          for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
        }
        this.registry.changed(projectId);
        return { action: request.action };
      case "pauseDispatch":
        this.teams.update(projectId, (s) => {
          s.paused = request.paused;
        });
        this.registry.changed(projectId);
        return { action: request.action };
      case "planDispatch":
        this.dispatch.enable(projectId, request.area, request.automatic);
        return { action: request.action };
      case "launchStep": {
        this.dispatch.startStep(
          projectId,
          this.registry.objective(projectId, request.objectiveId),
          false,
        );
        return { action: request.action };
      }
      case "retryDispatch": {
        const o = this.registry.objective(projectId, request.objectiveId);
        this.teams.update(projectId, (s) => {
          const run = s.runs[o.area];
          if (!run?.automatic || run.state || !run.held[o.id]) throw Error("当前任务无需重试。");
          delete run.held[o.id];
          if (run.starts) delete run.starts[o.id];
        });
        this.registry.changed(projectId);
        return { action: request.action };
      }
    }
    const team = this.teams.get(projectId);
    const config = team?.config ?? builtInTeams[0];
    if (request.action === "generatePlan" || request.action === "readPlan") {
      const lead = this.sessions.leadOf(projectId);
      if (!lead || lead.isArchived || !this.host.restoreWorkspace(lead))
        throw new Error("项目 Lead 不可用，请先恢复会话。");
      if (request.action === "readPlan")
        return { action: request.action, ...readProposal(lead, request.planId) };
      if (!lead.isQuiet) throw new Error("Lead 正在工作，请稍后重试或手动拆解。");
      this.sessions.deliver(
        lead,
        "生成执行计划\n\n" + request.requirement,
        { role: "panel", workspaceId: lead.id, name: "执行计划 " + request.planId },
        planPrompt(
          request.requirement,
          (request.replan
            ? (team?.runs[request.replan.area]?.profiles ?? config.roles)
            : config.roles
          ).map((r) => r.name),
          request.replan ? this.plans.context(projectId, request.replan) : undefined,
        ),
      );
      return { action: request.action };
    }
    if (request.action === "startPlan") {
      const automatic = request.automatic === true;
      const worktrees = request.worktrees ?? config.worktrees ?? false;
      const target =
        worktrees && request.plan.steps.some((s) => !s.direct)
          ? planTarget(project.root)
          : undefined;
      const first = writePlan(this.registry, request);
      this.dispatch.remember(
        projectId,
        first.area,
        request.plan,
        automatic,
        worktrees,
        target,
        request.requirement,
      );
      if (automatic) return { action: request.action };
      const step = request.plan.steps.find((t) => !t.dependsOn.length)!;
      try {
        if (worktrees && !step.direct) this.dispatch.startStep(projectId, first, false);
        else this.launchStep(projectId, first, resolveRole(config, step.role), false);
      } catch {
        return {
          action: request.action,
          warning: "计划已写入，首项启动失败。请在任务看板中手动分配。",
        };
      }
      return { action: request.action };
    }
    const { objectiveId, updatedAt } = request;
    const o = this.registry.objective(projectId, objectiveId);
    if (
      o.archived ||
      o.updatedAt !== updatedAt ||
      (o.status !== "active" && !(request.action === "create" && o.status === "done"))
    )
      throw new Error("目标已更新，请核对最新状态后重试。");
    if (request.action === "create") {
      if (request.asStep) this.plans.append(projectId, project.root, o, request.text);
      else this.objectives.addItems(projectId, objectiveId, [request.text], []);
      return { action: request.action };
    }
    const task = o.tasks.find((t) => t.id === request.taskId);
    if (!task || !(task.state === "todo" || task.state === "doing"))
      throw new Error("任务已更新，无法执行此操作。");
    const update = (state: "todo" | "doing", session?: string) => {
      this.objectives.saveObjective(projectId, {
        ...o,
        sessions: session ? [...new Set([...o.sessions, session])] : o.sessions,
        tasks: o.tasks.map((t) => (t === task ? { ...t, state, session } : t)),
      });
    };
    if (request.action === "pause") {
      if (task.state !== "doing" || !task.session) throw new Error("该任务没有正在执行的 Worker。");
      const w = this.sessions.managed(projectId, task.session);
      const busy = this.registry
        .objectivesOf(projectId, w.id)
        .some(
          (other) =>
            !other.archived &&
            other.tasks.some(
              (t) =>
                t.session === w.id &&
                t.state === "doing" &&
                (other.id !== o.id || t.id !== task.id),
            ),
        );
      if (busy) throw new Error("此会话正在处理多项任务，请进入会话协调暂停。");
      if (!w.isArchived && !w.isQuiet) {
        if (
          w.agents.size !== 1 ||
          w.messages.some((m) => m.status === "queued" && !m.from) ||
          (!w.isIdle &&
            !w.messages.some((m) => m.status === "queued" && m.from) &&
            !w.lastTurns().some((t) => t.input.from))
        )
          throw new Error("会话中还有其他操作，请先在会话中停止。");
        this.api.stopSession(projectId, w.id);
      }
      if (team?.runs[o.area]?.state === "cancelled" && task.id === "t1")
        this.objectives.saveObjective(projectId, endCancelledStep(o));
      else update("todo", task.session);
      return { action: request.action };
    }
    this.dispatch.checkAssignment(projectId, o, task.id);
    const blockers = dependencies(this.registry.objectives(projectId)).get(o.id);
    if (blockers?.blockedBy.length) throw new Error("请先完成依赖目标再派发任务。");
    if (task.state === "doing" && task.session) throw new Error("请先暂停原任务，再重新分配。");
    const w = this.sessions.managed(projectId, request.sessionId);
    this.checkTree(projectId, o, task.id, w.cwd);
    if (w.isArchived || !w.agents.size || !this.host.restoreWorkspace(w))
      throw new Error("Worker 会话不可用。");
    if (
      !w.isIdle ||
      [...w.agents.values()].some((a) => a.retryPending || w.agentInfo(a).state !== "idle")
    )
      throw new Error("Worker 正忙，请选择空闲的会话。");
    if (w.projectLink?.isolated && hasAssignment(this.registry.objectives(projectId), w.id))
      throw new Error("隔离 Worker 已有执行中的任务，请先完成或暂停它。");
    const verb = task.session === w.id ? "继续任务" : "分配任务";
    const message = `${verb} · ${o.id} / ${task.id}\n${o.title} · ${o.goal}\n\n${task.text}\n\n完成后请调用 finish_task 提交审查。用 delivery 逐项填报验收标准与已知问题，界面变更请附截图和可用预览地址。`;
    const run = team?.runs[o.area];
    const roleName = task.id === "t1" && run?.roles[o.id];
    const profile = roleName && run ? resolveRole({ roles: run.profiles }, roleName) : undefined;
    const instructions = [
      message,
      profile && "你的角色：" + profile.name,
      profile?.prompt,
      this.deliveryInstructions(projectId, o, task.id),
      !w.projectLink?.isolated && this.collaboration.context(projectId),
      !w.projectLink?.isolated && `objective_id=${o.id}, task_id=${task.id}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    this.objectives.onDelivery(projectId, o, () => {
      update("doing", w.id);
      try {
        this.scheduler.spaceStart(w);
        const [from, prompt] = this.sessions.fromLead(projectId, instructions);
        this.sessions.deliver(w, message, { ...from, name: BOARD_ASSIGNMENT }, prompt);
      } catch (error) {
        this.objectives.saveObjective(projectId, o);
        throw error;
      }
    });
    if (run?.held[o.id] && task.id === "t1") {
      this.teams.update(projectId, (s) => {
        delete s.runs[o.area].held[o.id];
      });
      this.registry.changed(projectId);
    }
    return { action: request.action };
  }

  private reviewTarget(
    { projectId, objectiveId, taskId, updatedAt }: Locator,
    recordingReport = false,
    continuing = false,
  ): ReviewTarget {
    const project = this.require(projectId);
    const objective = this.registry.objective(projectId, objectiveId);
    const task = objective.tasks.find((t) => t.id === taskId);
    if (
      project.archivedAt != null ||
      objective.archived ||
      (objective.status !== "active" && !(recordingReport && objective.status === "later")) ||
      (!continuing && objective.updatedAt !== updatedAt) ||
      task?.state !== "review"
    )
      throw new Error("任务已变化或不在待审查列表，请重新打开目标。");
    const key = objectiveId + "/" + taskId;
    const tree = this.teams.get(projectId)?.trees?.[key];
    const candidate = task.session ? this.host.workspace(task.session) : undefined;
    const link = candidate?.projectLink;
    const worker =
      link?.projectId === projectId && link.role === "worker" && !link.unreported
        ? candidate
        : undefined;
    return {
      projectId,
      objectiveId,
      taskId,
      updatedAt: objective.updatedAt,
      text: task.text,
      root: project.root,
      session: worker?.id,
      cwd: tree?.cwd ?? worker?.cwd,
      managed: !!tree,
      pendingMerge: tree?.phase === "pending",
      base: tree?.base ?? this.activity.baseline(projectId, key, worker?.cwd),
      identity: JSON.stringify([project.createdAt, task.session, worker?.createdAt]),
      attempt: this.reviews.attempt(projectId, objective, task),
    };
  }

  get(id: string): Project | undefined {
    return this.store.get(id);
  }

  // Where its board's paths lead: the repository and the notes.
  paths(id: string): { root: string; notesDir: string } | undefined {
    const p = this.store.get(id);
    return p && { root: p.root, notesDir: this.store.notesDir(id) };
  }

  close(): void {
    this.leadership.close();
    this.coordination.close();
    this.dispatch.close();
    this.automation.close();
    this.quality.close();
    this.reviews.close();
    this.scheduler.close();
    this.registry.close();
  }

  list(): ProjectInfo[] {
    return this.registry.list();
  }

  issueSets(): Record<string, ModuleEntry[]> {
    return this.registry.issueSets();
  }

  workerIdle(w: Workspace): void {
    if (w.isDisposed) return;
    this.scheduler.workerIdle(w);
    if (w.projectLink?.role !== "worker") return;
    if (this.coordination.idle(w)) return;
    const pid = w.projectLink.projectId;
    const team = this.teams.get(pid);
    if (!team) return;
    // A shared session's failed turn cannot be attributed to an automatic step.
    if (
      !w.projectLink.unreported &&
      w.isQuiet &&
      w.lastTurns().some((t) => t.replies.at(-1)?.status === "error") &&
      this.registry.board(pid).assignment(w.id) !== "shared"
    ) {
      this.objectives.rewrite(
        pid,
        (o) =>
          (team.runs[o.area]?.automatic || team.runs[o.area]?.state === "cancelled") &&
          o.tasks.some((t) => t.id === "t1" && t.session === w.id && t.state === "doing"),
        (o) => {
          if (team.runs[o.area].state === "cancelled") return endCancelledStep(o);
          this.teams.update(pid, (s) => {
            s.runs[o.area].held[o.id] = "执行失败，请查看会话后继续或改派。";
          });
          return { ...o, tasks: o.tasks.map((t) => (t.id === "t1" ? { ...t, state: "todo" } : t)) };
        },
      );
    }
    this.dispatch.schedule(pid);
  }

  awaitsUser(w: Workspace): boolean {
    return this.scheduler.awaitsUser(w);
  }

  showAwaiting(w: Workspace): void {
    this.scheduler.showAwaiting(w);
  }

  showAllAwaiting(): void {
    this.scheduler.showAllAwaiting();
  }

  takeStartSlot(earliest = 0): number {
    return this.scheduler.takeStartSlot(earliest);
  }

  recheckWorkers(): void {
    this.coordination.scan(true);
    this.scheduler.recheckWorkers();
    for (const p of this.store.list()) {
      this.automation.recover(p.id);
      this.dispatch.schedule(p.id);
    }
  }

  private enabledModels(): string[] {
    return panelModels(this.host.projectDefaults?.()?.disabled_backends);
  }

  // The model leads, and workers started without one, run on: the
  // configured one where enabled, else LEAD_MODEL if enabled, else the
  // first enabled model; its effort where it has it.
  private defaultModel(): { model: string; effort?: string } {
    const { model, effort } = this.host.projectDefaults?.() ?? {};
    const allowed = this.enabledModels();
    if (model && allowed.includes(model)) {
      return { model, ...(effort && effortLevelsForModel(model).includes(effort) && { effort }) };
    }
    return { model: allowed.includes(LEAD_MODEL) ? LEAD_MODEL : allowed[0] };
  }

  create(name: string, root: string, model?: string): Project {
    const defaults = this.defaultModel();
    model ??= defaults.model;
    if (!this.enabledModels().includes(model)) {
      throw new Error(`Unknown model for a lead: ${model}`);
    }
    const taken = this.store.list().find((p) => p.root === root);
    if (taken) throw new Error(`${root} is already the project "${taken.name}"`);
    const project = this.store.create(name, root);
    let lead: Workspace | undefined;
    try {
      lead = this.host.createWorkspace(`${name} · lead`, root, {
        projectId: project.id,
        role: "lead",
      });
      project.leadWorkspaceId = lead.id;
      this.store.save(project);
      this.registry.issues(project.id);
      const preset = AGENT_PRESETS[0];
      const effort = model === defaults.model ? defaults.effort : undefined;
      this.host.addAgent(lead, "Lead", model, preset.avatar, preset.color, effort);
      this.registry.changed(project.id);
    } catch (e) {
      try {
        if (lead) this.host.removeWorkspace(lead.id);
      } finally {
        this.removeProject(project.id);
      }
      throw e;
    }
    return project;
  }

  // Every folder is part of a project, the one of its repository (a git
  // worktree's is the checkout it was added to); the first workspace there
  // brings the project and its lead into being, named `name` or after the
  // folder. The lead runs nothing until it is written to.
  ensureFor(cwd: string, name?: string): Project {
    const root = repositoryRoot(cwd);
    const project =
      this.store.list().find((p) => p.root === root) ??
      this.create(name?.trim() || path.basename(root) || root, root);
    // Work there again brings an archived project back.
    if (project.archivedAt) this.setArchived(project.id, false);
    return project;
  }

  // Every workspace is a session of its folder's project: those from before
  // projects join theirs (made for them if need be) as archived or live
  // sessions, as they are. A project made only for archived ones starts
  // archived itself.
  adoptAll(): void {
    const byRoot = new Map<string, Workspace[]>();
    const roots = new Map<string, string>();
    for (const w of this.host.workspaces()) {
      const link = w.projectLink;
      if (link) {
        const deleted = this.store.isDeleted(link.projectId);
        if (deleted || (link.role === "worker" && link.unreported)) {
          this.reconcileRestored(w, deleted);
        }
        continue;
      }
      let root = roots.get(w.cwd);
      if (root === undefined) roots.set(w.cwd, (root = repositoryRoot(w.cwd)));
      byRoot.set(root, [...(byRoot.get(root) ?? []), w]);
    }
    for (const [root, list] of byRoot) {
      let project = this.store.list().find((p) => p.root === root);
      if (!project) {
        project = this.create(path.basename(root) || root, root);
        if (list.every((w) => w.isArchived)) this.setArchived(project.id, true);
      }
      for (const w of list) {
        w.projectLink = { projectId: project.id, role: "worker", unreported: true };
        const tools = this.toolsFor(w);
        for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
        this.host.saveWorkspaceNow(w);
      }
      this.registry.changed(project.id);
    }
  }

  private reconcileRestored(w: Workspace, deleted: boolean): void {
    if (!w.messagesLoaded) {
      // The retry timer or a later unarchive can be the first caller to read
      // a repaired or lazily loaded history.
      onHistoryRecovery(this.baseDir, w.id, (messages) => {
        for (const message of messages) delete message.steering;
        w.setMessages(messages);
        this.reconcileRestored(w, deleted);
        messages.splice(0, messages.length, ...w.messages);
        if (deleted) this.host.workspaceChanged(w);
        if (!w.isArchived) this.scheduler.scheduleQueued(w);
      });
      return;
    }
    if (deleted) w.projectLink = undefined;
    if (!this.reports.dropLeadWork(w) && !deleted) return;
    try {
      this.host.saveWorkspaceNow(w);
    } catch (e) {
      console.error(`[projects] ${w.id}: could not save reconciled workspace`, e);
    }
  }

  // A project is archived with its sessions, none of which may be busy, and
  // comes back with its lead; its workers stay archived until opened.
  setArchived(id: string, archived: boolean): void {
    const project = this.require(id);
    const live = this.sessions.members(id).filter((w) => !w.isArchived);
    const busy = live.filter((w) => !w.isIdle);
    if (archived && busy.length) {
      throw new Error(`Still busy: ${busy.map((w) => `"${w.name}"`).join(", ")}; stop them first`);
    }
    const previous = project.archivedAt;
    project.archivedAt = archived ? Date.now() : null;
    try {
      this.store.save(project);
    } catch (error) {
      project.archivedAt = previous;
      throw error;
    }
    const lead = this.sessions.leadOf(id);
    try {
      if (archived) {
        if (!this.host.archiveWorkspaces(...live))
          throw new Error("A project session is still busy");
      } else if (lead?.isArchived && !this.host.restoreWorkspace(lead)) {
        throw new Error(`Cannot restore the lead of "${project.name}"`);
      }
    } catch (error) {
      project.archivedAt = previous;
      this.store.save(project);
      throw error;
    }
    this.registry.changed(id);
    for (const w of this.sessions.members(id)) this.showAwaiting(w);
  }

  // At startup: an archived project keeps none of its idle sessions live.
  archiveShelved(): void {
    for (const project of this.store.list()) {
      if (!project.archivedAt) continue;
      for (const w of this.sessions.members(project.id)) {
        if (!w.isArchived) this.host.archiveWorkspaces(w);
      }
    }
  }

  // An unarchived session: one of an archived project brings the project
  // back; a workspace from before projects joins its folder's.
  restored(w: Workspace): void {
    if (w.projectLink) {
      const id = w.projectLink.projectId;
      if (this.store.get(id)?.archivedAt) this.setArchived(id, false);
      return;
    }
    const project = this.ensureFor(w.cwd);
    w.projectLink = { projectId: project.id, role: "worker", unreported: true };
    const tools = this.toolsFor(w);
    for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
    this.host.saveWorkspaceNow(w);
    this.host.workspaceChanged(w);
  }

  rename(id: string, name: string): void {
    const project = this.require(id);
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A project needs a name");
    project.name = trimmed;
    this.store.save(project);
    const lead = this.sessions.leadOf(id);
    if (lead) {
      lead.name = `${trimmed} · lead`;
      this.host.saveWorkspaceNow(lead);
      this.host.workspaceChanged(lead);
    }
    // The tools' instructions carry the name.
    for (const w of this.sessions.members(id)) {
      const tools = this.toolsFor(w);
      for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
    }
    this.registry.changed(id);
  }

  // Deletes the project with its lead and its memory (objectives, notes).
  // Its worker sessions stay, as plain workspaces.
  delete(id: string): void {
    const project = this.require(id);
    checkWorkspaceMembership(this.baseDir, (wid) => this.host.workspace(wid));
    const members = this.sessions.members(id);
    const leads = members.filter((w) => w.projectLink?.role === "lead");
    if (leads.length !== 1 || leads[0].id !== project.leadWorkspaceId) {
      throw new Error(`Cannot determine the lead of project ${id}`);
    }
    const lead = leads[0];
    const workers = members.filter((w) => w.projectLink?.role === "worker");
    for (const w of workers) {
      this.requireWorkerHistory(w);
    }
    for (const w of workers) {
      const prevLink = w.projectLink;
      w.projectLink = undefined;
      for (const a of w.agents.values()) a.session.setPanelTools?.(null);
      try {
        this.reports.dropLeadWork(w);
        this.host.saveWorkspaceNow(w);
      } catch (e) {
        w.projectLink = prevLink;
        const tools = this.toolsFor(w);
        for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
        throw e;
      }
      this.host.workspaceChanged(w);
    }
    this.host.removeWorkspace(lead.id);
    this.removeProject(id);
    this.host.broadcast({ type: "project_deleted", projectId: id });
  }

  private requireWorkerHistory(w: Workspace): void {
    if (!w.messagesLoaded && !this.host.loadWorkspace(w)) {
      throw new Error(`"${w.name}" cannot be loaded`);
    }
  }

  private removeProject(id: string): void {
    this.registry.dispose(id);
    this.store.remove(id);
  }

  // A worker session is being deleted: the objectives stop pointing at it,
  // and what it was doing goes back to todo. Never fails the delete itself.
  forget(workspace: Workspace): void {
    const id = workspace.projectLink?.projectId;
    if (!id || !this.store.get(id)) return;
    if (this.teams.get(id)) {
      const affected = this.registry.objectivesOf(id, workspace.id);
      this.teams.update(id, (s) => {
        delete s.workers[workspace.id];
        for (const obj of affected) {
          const run = s.runs[obj.area];
          if (
            run?.automatic &&
            run.state !== "cancelled" &&
            obj.tasks.some((t) => t.id === "t1" && t.session === workspace.id && t.state !== "done")
          )
            run.held[obj.id] = "原会话已移除，请重新派发。";
        }
      });
    }
    this.objectives.rewrite(
      id,
      (o) => o.sessions.includes(workspace.id) || o.tasks.some((t) => t.session === workspace.id),
      (o) => {
        if (
          this.teams.get(id)?.runs[o.area]?.state === "cancelled" &&
          o.tasks.some((t) => t.id === "t1" && t.session === workspace.id && t.state === "doing")
        )
          o = endCancelledStep(o);
        return {
          ...o,
          sessions: o.sessions.filter((s) => s !== workspace.id),
          tasks: o.tasks.map((t) =>
            t.session === workspace.id
              ? {
                  ...t,
                  session: undefined,
                  state: t.state === "doing" ? ("todo" as const) : t.state,
                }
              : t,
          ),
        };
      },
    );
  }

  // When a text is written, and the commit of its writer's folder: a
  // worker's, or the repository for the lead.
  private async stamp(projectId: string, sessionId?: string): Promise<Stamp> {
    const root = this.require(projectId).root;
    const commit = await gitHead((sessionId && this.host.workspace(sessionId)?.cwd) || root);
    return { at: Date.now(), ...(commit && { commit }) };
  }

  // What a lead may start workers on, its default first.
  private workerModels(): string[] {
    const first = this.defaultModel().model;
    return [first, ...this.enabledModels().filter((m) => m !== first)];
  }

  // The tools a project workspace's agents get: the lead's or a worker's.
  toolsFor(workspace: Workspace): PanelToolset | null {
    const link = workspace.projectLink;
    const project = link && this.store.get(link.projectId);
    // On restore the server schedules retries after attaching tools, before adoptAll.
    if (link && (link.unreported || (!project && this.store.isDeleted(link.projectId)))) {
      workspace.dropLeadRetries();
    }
    if (!link || !project) return null;
    if (link.role === "lead")
      return this.discussions.tools(
        workspace,
        this.leadership.tools(
          workspace,
          this.collaboration.tools(
            workspace,
            leadToolset(this.api, project, this.store.notesDir(project.id), this.workerModels()),
          ),
        ),
      );
    return this.discussions.tools(
      workspace,
      this.coordination.tools(
        workspace,
        this.collaboration.tools(
          workspace,
          applyRole(
            workerToolset(
              this.api,
              workspace.id,
              project,
              this.store.notesDir(project.id),
              link.isolated === true,
              link.unreported === true,
            ),
            link.unreported ? undefined : this.teams.get(project.id)?.workers[workspace.id],
          ),
        ),
      ),
    );
  }

  // The user switches whether a worker session reports to the lead. One
  // that stops loses what the lead had queued for it.
  setReporting(workspaceId: string, reports: boolean): void {
    const w = this.host.workspace(workspaceId);
    const link = w?.projectLink;
    if (!w || link?.role !== "worker")
      throw new Error("Only a project's sessions report to its lead");
    if (!reports === (link.unreported === true)) return;
    if (!reports) {
      this.requireWorkerHistory(w);
      if (w.projectLink !== link) return;
    }
    const { unreported: _, ...rest } = link;
    w.projectLink = reports ? rest : { ...rest, unreported: true };
    // What a running turn already took stays: the switch stops nothing.
    // The board no longer says it works on the lead's tasks.
    if (!reports) {
      this.reports.dropLeadWork(w, false);
      this.forget(w);
    }
    const tools = this.toolsFor(w);
    for (const a of w.agents.values()) a.session.setPanelTools?.(tools);
    this.host.saveWorkspaceNow(w);
    this.host.workspaceChanged(w);
    this.registry.changed(link.projectId);
  }

  private require(id: string): Project {
    return requireProject(this.store, id);
  }

  private startReviewer(t: ReviewTarget, r: WorkerRole, prompt: string) {
    return this.startConsultant(
      t.projectId,
      t.cwd!,
      REVIEW_PROMPT,
      t.text,
      r,
      prompt,
      t.objectiveId,
      t.taskId,
    );
  }
  private stopConsultant(w: Workspace) {
    this.reports.dropQueuedFromLead(w);
    w.abortAll();
    this.host.persistWorkspace(w);
  }
  private startConsultant(
    projectId: string,
    cwd: string,
    kind: string,
    title: string,
    r: WorkerRole,
    prompt: string,
    objectiveId: string,
    taskId: string,
  ) {
    const defaults = this.defaultModel();
    const model = r.model || defaults.model;
    if (!this.workerModels().includes(model)) throw Error("审查模型不可用。");
    const effort = r.effort || (model === defaults.model ? defaults.effort : undefined);
    const preset = AGENT_PRESETS[0];
    const w = this.host.createWorkspace(
      (kind === REVIEW_PROMPT ? "AI 审查" : kind) + " · " + title.slice(0, 42),
      cwd,
      {
        projectId,
        role: "worker",
        unreported: true,
        isolated: true,
      },
    );
    try {
      this.host.addAgent(w, r.name, model, preset.avatar, preset.color, effort);
      this.scheduler.spaceStart(w);
      this.resources.consult(w, { objectiveId, taskId, role: r.name });
      this.sessions.deliver(
        w,
        kind + " · " + title,
        { role: "panel", workspaceId: w.id, name: kind },
        prompt,
      );
      return {
        reviewer: w,
        abort: () => this.stopConsultant(w),
      };
    } catch (err) {
      this.host.removeWorkspace(w.id);
      throw err;
    }
  }
  private checkTree(pid: string, o: Objective, taskId: string, cwd: string) {
    const team = this.teams.get(pid);
    const tree = team?.trees?.[o.id + "/" + taskId];
    if (taskId === "t1" && team?.runs[o.area]?.code?.includes(o.id)) {
      if (!tree || tree.phase !== "active" || path.relative(tree.cwd, cwd) !== "")
        throw Error("代码任务必须使用自己的独立工作树。");
      checkPrerequisites(
        tree,
        o.dependsOn.flatMap((d) => team.trees?.[d + "/t1"]?.head ?? []),
      );
    } else if (
      taskId === "t1" &&
      team?.runs[o.area]?.code &&
      path.relative(this.require(pid).root, cwd) !== ""
    ) {
      throw Error("直接交付任务请使用项目目录中的 Worker。");
    } else if (Object.values(team?.trees ?? {}).some((t) => path.relative(t.cwd, cwd) === ""))
      throw Error("此工作树已专用于其他代码任务。");
  }
  private deliveryInstructions(pid: string, o: Objective, taskId: string) {
    const team = this.teams.get(pid);
    if (taskId !== "t1" || !team?.runs[o.area]?.code) return;
    const checkout = team.trees?.[o.id + "/t1"];
    return checkout
      ? "当前独立分支 " +
          checkout.branch +
          "，基准 " +
          checkout.base +
          "。完成验证后将本任务的改动提交到该分支，工作树保持干净。不要自行合并、推送或删除工作树。"
      : "直接交付任务，请在汇报中给出成果，不修改仓库文件。";
  }
  private launchStep(
    pid: string,
    o: Objective,
    r: WorkerRole,
    reuse: boolean,
    handoff?: string,
    cwd?: string,
  ) {
    const task = o.tasks.find((t) => t.id === "t1")!;
    const team = this.teams.get(pid);
    const defaults = this.defaultModel();
    const model = r.model || defaults.model;
    const effort = r.effort || (model === defaults.model ? defaults.effort : undefined);
    const profile = { ...r, model, effort: effort ?? "" };
    if (reuse) {
      const workers = team?.workers;
      const root = team?.runs[o.area]?.code && this.require(pid).root;
      const idle = this.sessions.workers(pid).find((w) => {
        const member = workers?.[w.id];
        if (
          !member ||
          (root && path.relative(w.cwd, root) !== "") ||
          Object.values(team?.trees ?? {}).some((t) => path.relative(w.cwd, t.cwd) === "") ||
          w.isArchived ||
          w.projectLink?.unreported ||
          w.agents.size !== 1 ||
          !w.isQuiet ||
          this.awaitsUser(w)
        )
          return false;
        if (
          member.name !== profile.name ||
          member.model !== model ||
          member.effort !== profile.effort ||
          member.tools !== r.tools ||
          member.prompt !== r.prompt
        )
          return false;
        const agent = w.resolveAgent();
        if (
          !agent ||
          agent.info.model !== model ||
          (w.agentInfo(agent).effort ?? "") !== profile.effort
        )
          return false;
        return !this.registry
          .objectivesOf(pid, w.id)
          .some(
            (obj) =>
              !obj.archived &&
              obj.tasks.some(
                (t) => t.session === w.id && t.state !== "done" && t.state !== "dropped",
              ),
          );
      });
      if (idle) {
        this.changeTask({
          projectId: pid,
          objectiveId: o.id,
          taskId: task.id,
          action: "assign",
          sessionId: idle.id,
          updatedAt: o.updatedAt,
        });
        return;
      }
    }
    const prompt = [
      o.title,
      "需求：" + o.goal,
      "你的角色：" + r.name,
      r.prompt,
      "仅执行当前任务：" + task.text,
      handoff,
      r.tools !== "isolated" && this.collaboration.context(pid),
      this.deliveryInstructions(pid, o, task.id),
      "完成后调用 finish_task 提交审查。用 delivery 逐项填报验收标准与已知问题，界面变更请附截图和可用预览地址。" +
        (r.tools === "isolated" ? "" : `objective_id=${o.id}，task_id=${task.id}。`),
    ]
      .filter(Boolean)
      .join("\n\n");
    this.startSession(
      pid,
      {
        title: o.title,
        cwd: cwd ?? team?.trees?.[o.id + "/t1"]?.cwd ?? ".",
        task: prompt,
        objectiveId: o.id,
        taskId: task.id,
        model,
        effort,
        isolated: r.tools === "isolated",
      },
      profile,
    );
  }

  private startSession(projectId: string, a: StartSessionArgs, profile?: WorkerRole): string {
    const project = this.require(projectId);
    const input =
      a.cwd === "~" || a.cwd.startsWith("~/") ? path.join(os.homedir(), a.cwd.slice(1)) : a.cwd;
    const cwd = resolveWorkspacePath(path.resolve(project.root, input));
    if (!cwd) {
      throw new Error(
        `Not a directory: ${a.cwd}. Create it first (a worktree: git -C ${project.root} worktree add <path> -b <branch>).`,
      );
    }
    const models = this.workerModels();
    if (a.model && !models.includes(a.model)) {
      throw new Error(`Unknown model ${a.model}; one of: ${models.join(", ")}`);
    }
    const defaults = this.defaultModel();
    const model = a.model ?? defaults.model;
    const levels = effortLevelsForModel(model);
    if (a.effort && !levels.includes(a.effort)) {
      throw new Error(
        levels.length
          ? `${model} has no effort ${a.effort}; one of: ${levels.join(", ")}`
          : `${model} takes no effort level`,
      );
    }
    const objective = a.objectiveId ? this.registry.objective(projectId, a.objectiveId) : undefined;
    if (objective?.archived) throw new Error(`${objective.id} is in the archive: read-only`);
    if (objective?.status === "dropped") {
      throw new Error(`${objective.id} is dropped: make it active first`);
    }
    if (a.taskId && objective?.tasks.some((t) => t.id === a.taskId && t.state === "review"))
      throw new Error("Only the developer can resolve a task in review");
    if (a.taskId && !objective) throw new Error("task_id needs objective_id");
    if (objective && a.taskId) {
      this.checkTree(projectId, objective, a.taskId, cwd);
      this.dispatch.checkAssignment(projectId, objective, a.taskId);
    }
    if (a.taskId && !objective!.tasks.some((t) => t.id === a.taskId)) {
      throw new Error(`No task ${a.taskId} in ${objective!.id}`);
    }

    const effort = a.effort ?? (model === defaults.model ? defaults.effort : undefined);
    const preset = AGENT_PRESETS[this.sessions.workers(projectId).length % AGENT_PRESETS.length];
    const w = this.host.createWorkspace(a.title, cwd, {
      projectId,
      role: "worker",
      ...(a.isolated && { isolated: true }),
    });
    let delay = 0;
    const deliver = () => {
      delay = this.scheduler.spaceStart(w);
      this.sessions.deliver(w, a.task, ...this.sessions.fromLead(projectId, a.task));
    };
    try {
      if (profile)
        this.teams.update(projectId, (s) => {
          s.workers[w.id] = profile;
        });
      this.host.addAgent(w, preset.name, model, preset.avatar, preset.color, effort);
      if (objective) {
        this.objectives.onDelivery(projectId, objective, () => {
          this.objectives.saveObjective(projectId, {
            ...objective,
            sessions: [...objective.sessions, w.id],
            tasks: objective.tasks.map((t) =>
              t.id === a.taskId
                ? { ...t, session: w.id, state: t.state === "todo" ? ("doing" as const) : t.state }
                : t,
            ),
          });

          try {
            deliver();
          } catch (error) {
            this.objectives.saveObjective(projectId, objective);
            throw error;
          }
        });
      } else deliver();
    } catch (error) {
      this.host.removeWorkspace(w.id);
      if (profile)
        this.teams.update(projectId, (s) => {
          delete s.workers[w.id];
        });
      throw error;
    }
    const started = `Started session ${w.id} ("${a.title}") in ${cwd} on ${model}.`;
    return delay === 0
      ? started
      : `${started} Its task goes out in ${Math.ceil(delay / 1000)} s: starts are spaced out.`;
  }

  private listProjects(projectId: string): string {
    const others = this.store.list().filter((p) => p.id !== projectId);
    if (others.length === 0) return "(no other projects)";
    return others
      .map((p) => {
        const lead = this.sessions.leadOf(p.id);
        return `- ${p.id} "${p.name}" — ${p.root} — lead ${lead ? sessionState(lead) : "missing"}${p.archivedAt ? " — archived" : ""}`;
      })
      .join("\n");
  }

  private messageProject(projectId: string, targetId: string, text: string): string {
    if (targetId === projectId) throw new Error("That is this project; use message_session");
    const self = this.require(projectId);
    const other = this.require(targetId);
    const lead = this.sessions.leadOf(targetId);
    if (!lead) throw new Error(`Project "${other.name}" has no lead`);
    const pair = [projectId, targetId].sort().join(" ");
    const now = Date.now();
    const recent = (this.peerLog.get(pair) ?? []).filter((t) => now - t < PEER_WINDOW_MS);
    if (recent.length >= PEER_LIMIT) {
      throw new Error(
        `${recent.length} messages with "${other.name}" in the last ${PEER_WINDOW_MS / 60_000} minutes; stop here and tell the user`,
      );
    }
    this.sessions.deliver(
      lead,
      text,
      {
        workspaceId: this.sessions.leadOf(projectId)?.id ?? "",
        name: self.name,
        role: "peer",
        projectId,
      },
      `[From the lead of project "${self.name}" (${projectId}). If they ask for something, answer with message_project; otherwise no reply is needed.]\n\n${text}`,
    );
    this.peerLog.set(pair, [...recent, now]);
    return `Sent to the lead of "${other.name}". An answer, if any, arrives later as a message from that project.`;
  }

  private api: PanelApi = {
    projectStatus: (pid) => this.format.status(pid),
    startSession: (pid, a) => this.startSession(pid, a),
    readSession: (pid, sid, count, around, tools, start) =>
      this.history.readSession(pid, sid, count, around, tools, start),
    searchHistory: (pid, a) => this.history.searchHistory(pid, a),
    readEntry: (pid, entry, from, count, fromChar) =>
      this.history.readEntry(pid, entry, from, count, fromChar),
    queryHistory: (pid, query, project) => this.history.queryHistory(pid, query, project),
    messageSession: (pid, sid, text) => {
      const w = this.sessions.managed(pid, sid);
      const delay = this.scheduler.spaceStart(w);
      const outcome = this.sessions.deliver(w, text, ...this.sessions.fromLead(pid, text));
      if (delay > 0) {
        return `Sent to "${w.name}"; it goes out in ${Math.ceil(delay / 1000)} s: starts are spaced out.`;
      }
      const note =
        outcome === "queued"
          ? " (queued: it is busy)"
          : outcome === "steered"
            ? " (it is working: the message goes into its running turn)"
            : "";
      return `Sent to "${w.name}"${note}.`;
    },
    stopSession: (pid, sid) => {
      const w = this.sessions.managed(pid, sid);
      this.reports.dropQueuedFromLead(w);
      this.reports.markAnswered(w);
      w.abortAll();
      this.host.persistWorkspace(w);
      return `Stopped "${w.name}".`;
    },
    archiveSession: (pid, sid) => {
      const w = this.sessions.managed(pid, sid);
      if (w.isArchived) return `"${w.name}" is already archived.`;
      if (!this.host.archiveWorkspaces(w)) {
        throw new Error(`"${w.name}" is still working or has queued messages; stop it first`);
      }
      return `Archived "${w.name}".`;
    },
    listObjectives: (pid, filter) => {
      this.require(pid);
      return this.format.listObjectives(pid, filter);
    },
    readObjective: (pid, id) => {
      this.require(pid);
      return this.format.readObjective(pid, id);
    },
    currentTask: (wid, oid) => this.format.currentTask(wid, oid),
    writeObjective: (pid, patch, sid) => {
      this.require(pid);
      return this.objectives.writeObjective(
        pid,
        patch,
        sid === undefined ? undefined : this.sessions.managed(pid, sid),
      );
    },
    addItems: (pid, oid, tasks, decisions) => {
      this.require(pid);
      return this.objectives.addItems(pid, oid, tasks, decisions);
    },
    updateItem: (pid, oid, itemId, patch, sid) => {
      this.require(pid);
      if (itemId === "t1" && (patch.state || patch.remove)) {
        const o = this.registry.objective(pid, oid);
        const run = this.teams.get(pid)?.runs[o.area];
        if (
          run?.code?.includes(oid) &&
          (patch.remove || patch.state !== o.tasks.find((t) => t.id === itemId)?.state)
        )
          throw Error("独立工作树任务请从看板派发、提交审查并合并交付。");
        if (sid && patch.state === "doing")
          this.checkTree(pid, o, itemId, this.sessions.managed(pid, sid).cwd);
      }
      if (patch.state === "doing")
        this.dispatch.checkAssignment(pid, this.registry.objective(pid, oid), itemId);
      return this.objectives.updateItem(pid, oid, itemId, patch, sid);
    },
    deleteObjective: (pid, id) => {
      this.require(pid);
      const said = this.format.describeObjective(pid, id, () => "", false);
      return this.objectives.deleteObjective(pid, id, said);
    },
    listIssues: (pid, filter) => this.registry.issueBoard(pid).list(filter),
    readIssue: async (pid, t) => {
      // The commits of the issues the read shows, counted first.
      const modules = this.registry
        .issues(pid)
        .list()
        .filter((m): m is IssueModule => !("error" in m));
      const shown = t.id
        ? [locate(modules).byId.get(t.id)?.issue]
        : modules
            .filter((m) => m.id === t.module)
            .flatMap((m) =>
              t.group === undefined
                ? [...m.issues, ...m.groups.flatMap((g) => g.issues)]
                : (m.groups.find((g) => g.id === t.group)?.issues ?? []),
            );
      const age = await this.format.ages(
        pid,
        shown.map((x) => x?.commit),
      );
      return this.registry
        .issueBoard(pid)
        .read(t.id, t.module, t.group, (x) => age(x.written, x.commit));
    },
    writeIssues: async (pid, patches, sid) => {
      this.require(pid);
      const worker = sid === undefined ? undefined : this.sessions.managed(pid, sid);
      const stamp = await this.stamp(pid, sid);
      if (worker) this.sessions.checkReporting(worker, pid);
      return this.registry.changingIssues(pid, (b) => b.write(patches, stamp));
    },
    writeIssueGroup: (pid, patch) => this.registry.changingIssues(pid, (b) => b.writeGroup(patch)),
    closeIssues: (pid, ids, fixedBy) =>
      this.registry.changingIssues(pid, (b) => b.close(ids, fixedBy)),
    listProjects: (pid) => {
      this.require(pid);
      return this.listProjects(pid);
    },
    messageProject: (pid, target, text) => this.messageProject(pid, target, text),
    workerReport: (wsId, text, final, finish) =>
      this.reports.workerReport(wsId, text, final, finish),
    checkReporting: (wsId) => this.sessions.checkReporting(this.host.workspace(wsId)),
  };
}

// Match the UI model picker's backend order so leads see active backends first.
const BACKEND_ORDER: readonly Backend[] = ["agy", "codex", "claude", "cursor"];

// The models a project's lead and the workers it starts may run on: every
// backend's session takes the panel's tools. Ordered agy → codex → claude →
// cursor, with any configured disabled_backends omitted (unless all would be
// excluded).
function panelModels(disabledBackends?: readonly string[]): string[] {
  const disabled = new Set((disabledBackends ?? []).map((b) => b.toLowerCase()));
  const ordered = [...MODEL_OPTIONS].sort(
    (a, b) => BACKEND_ORDER.indexOf(a.backend) - BACKEND_ORDER.indexOf(b.backend),
  );
  const allowed = ordered.filter((m) => !disabled.has(m.backend));
  return (allowed.length > 0 ? allowed : ordered).map((m) => m.id);
}
