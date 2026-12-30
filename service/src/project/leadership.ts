import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  modes,
  type Management,
  type PlanProposal,
  type Inspection,
} from "../../../shared/management";
import { livePlan, nextStep, type LivePlan } from "../../../shared/live-plan";
import { planLimits } from "../../../shared/execution-plan";
import type { CollaborationResult } from "../../../shared/collaboration";
import type { Workspace } from "../workspace/workspace";
import { save, type Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import type { Collaboration } from "./collaboration";
import type { ProjectStore } from "./store";
import type { TeamStore } from "./teams";
import type { PlanManagement } from "./plan-management";
import type { ProjectSessions } from "./project-sessions";
import type { PanelToolset } from "./tools";
import { requireProject } from "./project-host";
import { awaitsUser } from "./worker-scheduler";

const id = z.string().min(1);
export const managementOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("management") }),
  z.object({
    op: z.literal("managePolicy"),
    mode: z.enum(modes),
    minutes: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)]),
  }),
  z.object({ op: z.literal("inspectProject") }),
  z.object({ op: z.literal("resolveProposal"), id, apply: z.boolean() }),
]);
const suggestion = z.object({
  objective_id: id,
  kind: z.enum(["append", "changeRole"]),
  role: z.string().trim().min(1).max(planLimits.role),
  text: z
    .string()
    .trim()
    .min(1)
    .max(planLimits.text)
    .regex(/^[^\n\r]+$/),
  reason: z.string().trim().min(1).max(500),
});
type State = Omit<Management, "decisions"> & { notified?: string };
const qa = (role: string) => /测试|\bqa\b|test(er|ing)?\b/i.test(role);

export class Leadership {
  private scanning = new Set<string>();
  private stopped = false;
  private timer = setInterval(() => this.tick(), 30000).unref();
  constructor(
    private store: ProjectStore,
    private teams: TeamStore,
    private registry: BoardRegistry,
    private sessions: ProjectSessions,
    private activity: Activity,
    private plans: PlanManagement,
    private collaboration: Collaboration,
  ) {}
  close() {
    this.stopped = true;
    clearInterval(this.timer);
  }
  private read(pid: string): State {
    const file = this.activity.file(pid, "leadership");
    return fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, "utf8")) as State)
      : { mode: "manual", minutes: 15, reports: [], proposals: [] };
  }
  private write(pid: string, data: State) {
    data.reports = data.reports.slice(0, 30);
    data.proposals = [
      ...data.proposals.filter((p) => p.state === "pending"),
      ...data.proposals.filter((p) => p.state !== "pending").slice(0, 80),
    ];
    save(this.activity.file(pid, "leadership"), data);
  }
  private current(pid: string, data = this.read(pid)): Management {
    const decisions = this.registry
      .objectives(pid)
      .filter((o) => !o.archived && o.status === "active")
      .flatMap((o) =>
        o.decisions
          .filter((d) => !d.outcome)
          .map((d) => ({ objectiveId: o.id, decisionId: d.id, question: d.question })),
      );
    const { mode, minutes, reports, proposals } = data;
    return { mode, minutes, reports, proposals, decisions };
  }
  private tick() {
    for (const project of this.store.list()) {
      const pid = project.id;
      if (project.archivedAt != null || this.scanning.has(pid)) continue;
      try {
        const data = this.read(pid);
        if (
          data.mode === "manual" ||
          Date.now() - (data.reports[0]?.at ?? 0) < data.minutes * 60000 ||
          this.teams.get(pid)?.paused
        )
          continue;
        if (!this.registry.objectives(pid).some((o) => o.status === "active" && !o.archived))
          continue;
        void this.inspect(pid, true).catch((e) => console.warn("Lead inspection failed", e));
      } catch (e) {
        console.warn("Cannot schedule Lead inspection", e);
      }
    }
  }
  private snapshot(pid: string, area: string) {
    const team = this.teams.get(pid);
    const run = team?.runs[area];
    if (!team || !run || run.state || team.paused) throw Error("计划已暂停或不可用。");
    const live = livePlan(area, team, this.registry.objectives(pid));
    return { live, run };
  }
  private add(
    data: State,
    live: LivePlan,
    input: Pick<PlanProposal, "kind" | "author" | "role" | "text" | "reason" | "dependsOn">,
  ) {
    const duplicate = data.proposals.find(
      (p) =>
        (p.state === "pending" || input.kind === "verify") &&
        p.area === live.area &&
        p.basis === live.basis &&
        p.kind === input.kind &&
        p.text === input.text &&
        p.role === input.role &&
        p.dependsOn.join() === input.dependsOn.join(),
    );
    if (duplicate) return duplicate;
    const proposal: PlanProposal = {
      ...input,
      id: randomUUID(),
      area: live.area,
      basis: live.basis,
      createdAt: Date.now(),
      state: "pending",
    };
    data.proposals.unshift(proposal);
    return proposal;
  }
  private apply(pid: string, p: PlanProposal) {
    const project = requireProject(this.store, pid);
    const { live } = this.snapshot(pid, p.area);
    if (live.basis !== p.basis) throw Error("计划已变化，请重新巡检。");
    const steps = live.plan.steps;
    if (p.kind === "changeRole") {
      const step = steps.find((s) => s.id === p.dependsOn[0]);
      if (!step || live.locked[step.id]) throw Error("已开始的任务不能变更角色。");
      step.role = p.role;
    } else {
      if (steps.length >= planLimits.steps) throw Error("计划已满，请先调整执行计划。");
      steps.push({
        id: nextStep(live, live.plan),
        text: p.text,
        role: p.role,
        dependsOn: p.dependsOn,
        direct: p.kind === "verify",
      });
    }
    this.plans.change(project.root, {
      action: "revisePlan",
      area: p.area,
      projectId: pid,
      basis: p.basis,
      plan: live.plan,
      requirement: live.requirement,
    });
    p.state = "applied";
    p.result = p.area + "/" + (p.kind === "changeRole" ? p.dependsOn[0] : steps.at(-1)!.id);
  }
  propose(pid: string, author: string, input: z.infer<typeof suggestion>) {
    const a = suggestion.parse(input);
    const project = requireProject(this.store, pid);
    if (project.archivedAt != null) throw Error("项目已归档。");
    const o = this.registry.objective(pid, a.objective_id);
    const { live, run } = this.snapshot(pid, o.area);
    const step = live.plan.steps.find((s) => o.id === o.area + "/" + s.id);
    if (!step || o.archived || o.status !== "active") throw Error("请选择进行中的计划任务。");
    if (!run.profiles.some((r) => r.name === a.role)) throw Error("请选择计划中已有的团队角色。");
    if (a.kind === "changeRole" && (live.locked[step.id] || a.role === step.role))
      throw Error("请选择未开工任务和不同的角色。");
    const data = this.read(pid);
    const proposal = this.add(data, live, {
      kind: a.kind,
      role: a.role,
      author,
      text: a.kind === "append" ? a.text : step.text,
      reason: a.reason,
      dependsOn: [step.id],
    });
    this.write(pid, data);
    return proposal;
  }
  async handle(pid: string, op: z.infer<typeof managementOp>): Promise<CollaborationResult> {
    let message: string | undefined;
    if (op.op === "inspectProject") await this.inspect(pid, false);
    else if (op.op !== "management") {
      const data = this.read(pid);
      if (op.op === "managePolicy") {
        data.mode = op.mode;
        data.minutes = op.minutes;
        message = "巡检策略已保存";
      } else {
        const p = data.proposals.find((p) => p.id === op.id && p.state === "pending");
        if (!p) throw Error("建议已处理，请刷新。");
        if (op.apply) this.apply(pid, p);
        else p.state = "dismissed";
        message = op.apply ? "计划已调整" : "已忽略建议";
      }
      this.write(pid, data);
    }
    return { management: this.current(pid), message };
  }
  private async inspect(pid: string, scheduled: boolean) {
    if (this.scanning.has(pid)) throw Error("巡检进行中，请稍后刷新。");
    this.scanning.add(pid);
    try {
      const status = await this.collaboration.handle(pid, { op: "git" });
      if (this.stopped || requireProject(this.store, pid).archivedAt != null) return;
      const team = this.teams.get(pid);
      const data = this.read(pid);
      if (scheduled && (data.mode === "manual" || team?.paused)) return;
      const all = this.registry.objectives(pid);
      const active = all.filter((o) => o.status === "active" && !o.archived);
      const tasks = active.flatMap((o) => o.tasks);
      const { decisions } = this.current(pid, data);
      const overlaps = status.overlaps ?? [];
      const findings = overlaps.map((f) => "多个工作树正在修改 " + f);
      const blocked = status.trees?.some((t) => t.error);
      if (blocked) findings.push("部分工作树无法读取，请核对 Git 协作。");
      for (const o of active) {
        if (!o.tasks.some((t) => t.state !== "dropped")) findings.push(o.title + " 缺少执行任务");
        const reason = team?.runs[o.area]?.held[o.id];
        if (reason) findings.push(o.title + " 暂停派发 · " + reason);
      }
      for (const p of data.proposals) {
        if (p.state !== "pending") continue;
        if (!team?.runs[p.area] || livePlan(p.area, team, all).basis !== p.basis) p.state = "stale";
      }
      if (team && !team.paused)
        for (const [area, run] of Object.entries(team.runs)) {
          if (run.state || !active.some((o) => o.area === area && run.roles[o.id])) continue;
          const live = livePlan(area, team, all);
          const steps = live.plan.steps;
          if (
            !steps.length ||
            steps.some((t) => qa(t.role) || /回归测试|验收测试|补测/.test(t.text))
          )
            continue;
          const tester = run.profiles.find((r) => qa(r.name));
          const reason = live.plan.title + " 缺少独立测试步骤";
          if (!tester || steps.length >= planLimits.steps) {
            findings.push(reason + (tester ? "，计划已满" : "，请配置测试角色"));
            continue;
          }
          const proposal = this.add(data, live, {
            author: "巡检",
            kind: "verify",
            role: tester.name,
            text: "回归测试 · " + live.plan.title + "，逐项核对需求并汇报复现步骤和验证结果",
            dependsOn: steps.map((t) => t.id),
            reason,
          });
          if (proposal.state !== "pending") continue;
          if (
            data.mode === "autonomous" &&
            run.automatic &&
            !decisions.length &&
            !overlaps.length &&
            !blocked &&
            !Object.keys(run.held).length
          ) {
            try {
              this.apply(pid, proposal);
              findings.push("已补充 " + proposal.text);
            } catch (e) {
              findings.push(reason + " · " + (e instanceof Error ? e.message : "调整失败"));
            }
          } else findings.push(reason);
        }
      const summary = [
        active.length + " 个进行中目标",
        tasks.filter((t) => t.state === "doing").length + " 项执行中",
        tasks.filter((t) => t.state === "review").length + " 项待验收",
        all
          .filter((o) => !o.archived)
          .flatMap((o) => o.tasks)
          .filter((t) => t.state === "done").length + " 项已完成",
        decisions.length + " 项待决策",
      ].join(" · ");
      const report: Inspection = { at: Date.now(), summary, findings, lead: "手动巡检" };
      if (data.mode !== "manual" && !team?.paused && active.length) {
        const signature = JSON.stringify([
          active.map((o) => [o.id, o.updatedAt, team?.runs[o.area]?.held[o.id]]),
          overlaps,
          decisions,
        ]);
        const lead = this.sessions.leadOf(pid);
        if (data.notified === signature) report.lead = "进展未变化，已跳过重复通知";
        else if (!lead || lead.isArchived || !lead.isQuiet || awaitsUser(lead))
          report.lead = "Lead 暂不可用，等待下次巡检";
        else {
          const body = [
            "项目巡检",
            summary,
            ...findings,
            ...decisions.map((d) => "等待用户决策 · " + d.question),
          ].join("\n");
          try {
            this.sessions.deliver(
              lead,
              body,
              { role: "panel", workspaceId: lead.id, name: "项目巡检" },
              body +
                "\n调用 read_project_management 对照需求、依赖和分工检查遗漏与冲突。只通过 propose_plan_change 建议补充任务或调整未开工角色。向用户汇总关键决策，不要代替用户决定。",
            );
            data.notified = signature;
            report.lead = "已交给 Lead 复核";
          } catch (e) {
            report.lead = e instanceof Error ? e.message : "无法通知 Lead";
          }
        }
      }
      data.reports.unshift(report);
      this.write(pid, data);
    } finally {
      this.scanning.delete(pid);
    }
  }
  tools(w: Workspace, base: PanelToolset): PanelToolset {
    const pid = w.projectLink!.projectId;
    const check = () => {
      if (w.isArchived || this.sessions.leadOf(pid) !== w) throw Error("当前 Lead 已变化。");
    };
    return {
      ...base,
      tools: [
        ...base.tools,
        {
          name: "read_project_management",
          description:
            "Read project inspections, unresolved decisions, active plans and role names.",
          shape: {},
          handler: () =>
            Promise.resolve().then(() => {
              check();
              const team = this.teams.get(pid);
              const all = this.registry.objectives(pid);
              const data = this.current(pid);
              return JSON.stringify({
                ...data,
                reports: data.reports.slice(0, 2),
                proposals: data.proposals.filter((p) => p.state === "pending"),
                plans:
                  team &&
                  Object.entries(team.runs)
                    .filter(([, run]) => !run.state)
                    .map(([area, run]) => ({
                      area,
                      roles: run.profiles.map((r) => r.name),
                      requirement: run.requirement,
                      steps: livePlan(area, team, all).plan.steps.map((s) => ({
                        ...s,
                        objective_id: area + "/" + s.id,
                      })),
                    })),
              });
            }),
        },
        {
          name: "propose_plan_change",
          description:
            "Propose a dependent subtask (append), or changeRole on an unstarted step. Requires user approval.",
          shape: suggestion.shape,
          handler: (args) =>
            Promise.resolve().then(() => {
              check();
              return JSON.stringify(this.propose(pid, "Lead", suggestion.parse(args)));
            }),
        },
      ],
    };
  }
}
