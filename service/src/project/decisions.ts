import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { z } from "zod";
import type { DecisionReceipt, DecisionRecipient } from "../../../shared/review";
import type { Workspace } from "../workspace/workspace";
import { save, type Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import { LIMITS, type Objective } from "./objectives";
import type { ObjectiveService } from "./objective-service";
import { requireProject, type ProjectHost, type ProjectInfo } from "./project-host";
import type { ProjectSessions } from "./project-sessions";
import type { Project, ProjectStore } from "./store";
import type { WorkerScheduler } from "./worker-scheduler";

const target = z.object({
  projectId: z.string().min(1),
  objectiveId: z.string().min(1),
  decisionId: z.string().min(1),
});
export const decisionRequests = [
  target
    .extend({
      action: z.literal("decide"),
      updatedAt: z.number(),
      outcome: z.string().trim().min(1).max(LIMITS.decision),
    })
    .strict(),
  target.extend({ action: z.literal("decisionReceipt") }).strict(),
  target.extend({ action: z.literal("retryDecision"), retryToken: z.string().uuid() }).strict(),
] as const;
type Request = z.infer<(typeof decisionRequests)[number]>;
type Recipient = DecisionRecipient & { createdAt?: number };
type RecordData = { identity: string; recipients: Recipient[] };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const conflict = () => Error("问题已处理或目标已更新，请核对最新内容。");

const missedRecipient = (r: Recipient) => r.state === "failed" || r.state === "unknown";

export class DecisionService {
  private missed = new WeakMap<Project, Map<string, boolean>>();

  constructor(
    private store: ProjectStore,
    private registry: BoardRegistry,
    private objectives: ObjectiveService,
    private sessions: ProjectSessions,
    private host: ProjectHost,
    private scheduler: WorkerScheduler,
    private activity: Activity,
  ) {}

  private file(pid: string, oid: string, did: string) {
    return this.activity.file(pid, "decision-" + hash([oid, did]));
  }

  alerts(pid: string, objectives: ProjectInfo["objectives"]) {
    const project = requireProject(this.store, pid);
    const cache = this.missed.get(project) ?? new Map<string, boolean>();
    const alerts: NonNullable<ProjectInfo["missedDecisions"]> = [];
    for (const o of objectives) {
      if ("error" in o || o.archived || (o.status !== "active" && o.status !== "done")) continue;
      for (const d of o.decisions) {
        if (!d.outcome) continue;
        const identity = hash([project.createdAt, o.id, d.id, d.question, d.outcome]);
        if (!cache.has(identity)) {
          const file = this.file(pid, o.id, d.id);
          try {
            const data =
              fs.existsSync(file) && (JSON.parse(fs.readFileSync(file, "utf8")) as RecordData);
            cache.set(
              identity,
              !!data && data.identity === identity && data.recipients.some(missedRecipient),
            );
          } catch {
            cache.set(identity, true);
          }
        }
        if (cache.get(identity)) alerts.push({ objectiveId: o.id, decisionId: d.id });
      }
    }
    this.missed.set(project, cache);
    return alerts.length ? alerts : undefined;
  }

  track(pid: string, before: Objective | undefined, next: Objective) {
    for (const d of before?.decisions ?? []) {
      if (!d.outcome) continue;
      const current = next.decisions.find((item) => item.id === d.id);
      if (current && current.outcome === d.outcome && current.question === d.question) continue;
      try {
        fs.rmSync(this.file(pid, next.id, d.id), { force: true });
      } catch {
        console.error("[decisions] Could not remove obsolete receipt", next.id, d.id);
      }
    }
  }

  private recipients(project: Project, objective: Objective) {
    const lead = this.sessions.leadOf(project.id);
    const recipients: Recipient[] = [
      {
        role: "lead",
        name: "项目 Lead",
        sessionId: project.leadWorkspaceId ?? undefined,
        createdAt: lead?.createdAt,
        state: "failed",
      },
    ];
    const assigned = new Map<string, string[]>();
    for (const t of objective.tasks) {
      if (t.state !== "doing" || !t.session) continue;
      const tasks = assigned.get(t.session);
      if (tasks) tasks.push(t.id);
      else assigned.set(t.session, [t.id]);
    }
    for (const [id, tasks] of assigned) {
      const w = this.host.workspace(id);
      const link = w?.projectLink;
      if (
        !w ||
        w.isArchived ||
        link?.projectId !== project.id ||
        link.role !== "worker" ||
        link.isolated ||
        link.unreported
      )
        continue;
      recipients.push({
        role: "worker",
        name: w.name,
        sessionId: id,
        createdAt: w.createdAt,
        tasks,
        state: "failed",
      });
    }
    return recipients;
  }

  private resolve(project: Project, objective: Objective, r: Recipient) {
    const w = r.sessionId && this.host.workspace(r.sessionId);
    if (
      !w ||
      w.createdAt !== r.createdAt ||
      w.projectLink?.projectId !== project.id ||
      w.projectLink.role !== r.role ||
      (r.role === "lead" && project.leadWorkspaceId !== w.id)
    )
      return { reason: "原会话已不可用。" };
    if (w.isArchived) return { w, reason: "会话已归档。" };
    if (w.projectLink.isolated || w.projectLink.unreported)
      return { w, reason: "当前会话不接收项目通知。" };
    if (
      r.role === "worker" &&
      (objective.status !== "active" ||
        !objective.tasks.some(
          (t) => t.state === "doing" && t.session === w.id && r.tasks?.includes(t.id),
        ))
    )
      return { w, reason: "该会话已不再执行原任务。" };
    return { w };
  }

  private deliver(w: Workspace, r: Recipient, text: string) {
    const from = { role: "panel" as const, name: "项目决策", workspaceId: w.id };
    r.name = w.name;
    try {
      if (r.role === "worker" && w.isIdle) this.scheduler.spaceStart(w);
      const result = this.sessions.deliver(
        w,
        text,
        from,
        `[From the panel] The developer settled this question on the board. Apply it to your current work if relevant.\n\n${text}`,
      );
      r.state = result === "sent" ? "sent" : "queued";
    } catch {
      // The workspace may already have accepted the message before persistence failed.
      if (w.messages.some((m) => m.from === from)) r.state = "unknown";
      else {
        r.state = "failed";
        r.retryToken = randomUUID();
      }
    }
  }

  handle(request: Request): DecisionReceipt {
    const { projectId, objectiveId, decisionId, action } = request;
    const project = requireProject(this.store, projectId);
    const objective = this.registry.objective(projectId, objectiveId);
    const d = objective.decisions.find((item) => item.id === decisionId);
    if (project.archivedAt != null || objective.archived || !d) throw conflict();
    const file = this.file(projectId, objectiveId, decisionId);
    const outcome = request.action === "decide" ? request.outcome : d.outcome;
    if (!outcome) throw conflict();
    const identity = hash([project.createdAt, objectiveId, decisionId, d.question, outcome]);
    const text = `项目决策 · ${objectiveId} / ${decisionId}\n${d.question}\n\n${outcome}`;
    let record: RecordData;
    let changed = false;
    let warning: string | undefined;
    if (request.action === "decide") {
      if (objective.status !== "active" || objective.updatedAt !== request.updatedAt || d.outcome)
        throw conflict();
      this.objectives.updateItem(projectId, objectiveId, decisionId, { outcome });
      record = { identity, recipients: this.recipients(project, objective) };
      for (const r of record.recipients) {
        const { w, reason } = this.resolve(project, objective, r);
        if (w && !reason) this.deliver(w, r, text);
      }
      changed = true;
    } else {
      if (objective.status !== "active" && objective.status !== "done") throw conflict();
      if (!fs.existsSync(file)) {
        if (request.action === "retryDecision") throw conflict();
        return { action, notified: 0, missed: 0, recipients: [] };
      }
      record = JSON.parse(fs.readFileSync(file, "utf8")) as RecordData;
      if (record.identity !== identity) throw conflict();
      if (request.action === "retryDecision") {
        const r = record.recipients.find(
          (item) => item.state === "failed" && item.retryToken === request.retryToken,
        );
        if (r) {
          const { w, reason } = this.resolve(project, objective, r);
          if (!w || reason) throw Error(reason ?? "原会话已不可用。");
          // Consume before dispatch: another tab or a restart must not replay this attempt.
          delete r.retryToken;
          r.state = "unknown";
          save(file, record);
          this.deliver(w, r, text);
          changed = true;
        } else warning = "通知状态已更新，未重复发送。";
      }
    }
    if (changed) {
      try {
        save(file, record);
      } catch {
        warning = "决策已保存，但通知回执未能保存。请在会话中核对。";
        for (const r of record.recipients) delete r.retryToken;
      }
      const cache = this.missed.get(project) ?? new Map<string, boolean>();
      cache.set(identity, !!warning || record.recipients.some(missedRecipient));
      this.missed.set(project, cache);
      this.registry.publish(projectId);
    }
    let notified = 0;
    const recipients = record.recipients.map((r): DecisionRecipient => {
      const { w, reason } = this.resolve(project, objective, r);
      const result: DecisionRecipient = {
        role: r.role,
        name: w?.name ?? r.name,
        sessionId: w?.id,
        tasks: r.tasks,
        state: r.state,
      };
      if (r.state === "failed") {
        result.reason = reason ?? "会话暂时无法接收通知。";
        if (!reason) result.retryToken = r.retryToken;
      } else if (r.state === "unknown") result.reason = "请在会话中核对，避免重复发送。";
      else notified++;
      return result;
    });
    return { action, notified, missed: recipients.length - notified, recipients, warning };
  }
}
