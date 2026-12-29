import { livePlan, nextStep, retained, type LivePlan } from "../../../shared/live-plan";
import { planLimits, type ExecutionPlan, type PlanStep } from "../../../shared/execution-plan";
import type { PlanRun } from "../../../shared/teams";
import type { BoardRegistry } from "./board-registry";
import type { TeamStore } from "./teams";
import type { PlanDispatcher } from "./dispatch";
import type { TaskRequest } from "./task-board";
import { cycleThrough, type Objective } from "./objectives";
import { planTarget } from "../repo/task-trees";

type Change = Extract<TaskRequest, { action: "revisePlan" | "controlPlan" }>;
type Edit = { before?: Objective; after: Objective };

function changed(a: PlanStep, b: PlanStep) {
  return (
    a.text !== b.text ||
    a.role !== b.role ||
    !!a.direct !== !!b.direct ||
    a.dependsOn.join() !== b.dependsOn.join()
  );
}

export class PlanManagement {
  constructor(
    private registry: BoardRegistry,
    private teams: TeamStore,
    private dispatch: PlanDispatcher,
  ) {}

  private snapshot(pid: string, area: string, basis?: string) {
    const team = this.teams.get(pid);
    const run = team?.runs[area];
    if (!team || !run) throw Error("请先为此计划启用计划调度。");
    if (run.state === "cancelled") throw Error("计划已取消。");
    const all = this.registry.objectives(pid);
    const live = livePlan(area, team, all);
    if (basis !== undefined && live.basis !== basis)
      throw Error("计划已变化，请载入最新计划后重试。");
    return { live, run, all };
  }

  context(pid: string, ref: { area: string; basis: string; reason: string }) {
    const { live } = this.snapshot(pid, ref.area, ref.basis);
    const remaining = planLimits.steps - live.plan.steps.filter((t) => retained(live, t.id)).length;
    if (!remaining) throw Error("当前计划已满，请新建计划。");
    return [
      "重新规划剩余工作。以下保留任务不可重复安排，只输出替代未开工任务的新步骤。新编号从 t1 开始，依赖仅引用本次输出的编号。最多 " +
        remaining +
        " 项。",
      "原需求：" + live.requirement,
      "失败或调整原因：" + ref.reason,
      ...live.plan.steps.map((t) =>
        [
          t.id,
          t.role,
          t.text,
          "依赖 " + (t.dependsOn.join("、") || "无"),
          retained(live, t.id) ? "保留 · " + live.locked[t.id] : "待调整",
          live.held[t.id] ?? "",
        ].join(" · "),
      ),
    ].join("\n");
  }

  append(pid: string, root: string, parent: Objective, text: string) {
    const { live } = this.snapshot(pid, parent.area);
    const prior = live.plan.steps.find((t) => parent.id === parent.area + "/" + t.id);
    if (!prior || live.plan.steps.length >= planLimits.steps || /[\r\n]/.test(text))
      throw Error("请在管理计划中核对任务数量和内容。");
    const extra = { id: nextStep(live, live.plan), text, role: prior.role, dependsOn: [prior.id] };
    this.change(root, {
      action: "revisePlan",
      area: parent.area,
      projectId: pid,
      basis: live.basis,
      plan: { ...live.plan, steps: [...live.plan.steps, extra] },
      requirement: live.requirement,
    });
  }

  change(root: string, request: Change) {
    const { area, projectId: pid } = request;
    const { live, run, all } = this.snapshot(pid, area, request.basis);
    const control = request.action === "controlPlan" ? request.operation : null;
    if (control === "pause" || control === "resume") {
      this.teams.update(pid, (t) => {
        const r = t.runs[area];
        r.state = control === "pause" ? "paused" : undefined;
        r.revision = (r.revision ?? 0) + 1;
      });
      this.registry.changed(pid);
      return;
    }
    if (this.dispatch.isPreparing(pid, area)) throw Error("正在创建工作树，请待派发完成后重试。");
    const edits: Edit[] = [];
    const updated = structuredClone(run);
    updated.revision = (run.revision ?? 0) + 1;
    if (request.action === "controlPlan") {
      const unfinished = new Set(
        all
          .filter((o) => o.area === area && run.roles[o.id] && o.status === "active")
          .map((o) => o.id),
      );
      const consumer = all.find(
        (o) =>
          o.area !== area &&
          o.status !== "dropped" &&
          o.status !== "done" &&
          o.dependsOn.some((d) => unfinished.has(d)),
      );
      if (consumer) throw Error("「" + consumer.title + "」仍依赖此计划，请先调整依赖再取消。");
      updated.title ??= live.plan.title;
      updated.state = "cancelled";
      updated.held = {};
      for (const o of all) {
        if (o.area !== area || !run.roles[o.id] || o.status !== "active" || o.archived) continue;
        if (o.tasks.length === 1 && o.tasks[0].state === "todo" && !o.decisions.length)
          edits.push({ before: o, after: { ...o, status: "dropped", reason: "计划已取消" } });
      }
    } else {
      this.edit(live, updated, all, request.plan, request.requirement, edits);
      const team = this.teams.get(pid)!;
      if (
        team.quality?.mode === "autonomous" &&
        (request.requirement !== live.requirement ||
          edits.some((e) => e.after.status === "dropped"))
      ) {
        // A plan cannot finish by editing away its last opportunity for sign-off.
        const outstanding = request.plan.steps.some((step) => {
          const id = area + "/" + step.id;
          const prior = all.find((o) => o.id === id);
          return (
            !prior ||
            prior.tasks.some(
              (t) =>
                t.state !== "done" &&
                t.state !== "dropped" &&
                team.trees?.[id + "/" + t.id]?.phase !== "pending",
            )
          );
        });
        if (!outstanding) throw Error("自主模式需要整体验收，请保留或新增一个待验收步骤。");
      }
      if (updated.code?.length) updated.target ??= planTarget(root);
    }
    const board = this.registry.board(pid);
    const written: Edit[] = [];
    try {
      for (const edit of edits) {
        edit.after.updatedAt = Math.max(Date.now(), (edit.before?.updatedAt ?? 0) + 1);
        board.write(edit.after);
        written.push(edit);
      }
      this.teams.update(pid, (t) => {
        t.runs[area] = updated;
      });
    } catch {
      for (const edit of written.reverse()) {
        if (edit.before) board.write(edit.before);
        else board.remove(edit.after.id);
      }
      throw Error("计划未保存，请检查项目目录并重试。");
    } finally {
      this.registry.changed(pid);
    }
  }

  private edit(
    live: LivePlan,
    run: PlanRun,
    all: Objective[],
    plan: ExecutionPlan,
    requirement: string,
    edits: Edit[],
  ) {
    const key = (id: string) => live.area + "/" + id;
    const existing = new Map(all.map((o) => [o.id, o]));
    const old = new Map(live.plan.steps.map((t) => [t.id, t]));
    const newIds = new Set(plan.steps.map((t) => key(t.id)));
    const removed = new Set<string>();
    for (const t of live.plan.steps) {
      const next = plan.steps.find((s) => s.id === t.id);
      if (
        next &&
        live.suspended.includes(t.id) &&
        t.dependsOn.every((d) => next.dependsOn.includes(d)) &&
        !changed(t, { ...next, dependsOn: t.dependsOn })
      ) {
        if (changed(t, next)) {
          const before = existing.get(key(t.id))!;
          edits.push({
            before,
            after: {
              ...before,
              dependsOn: [...new Set([...before.dependsOn, ...next.dependsOn.map(key)])],
            },
          });
        }
        continue;
      }
      if (live.locked[t.id] && (next ? changed(t, next) : retained(live, t.id)))
        throw Error("请保留已开始或已交付任务，追加新任务处理变更。");
      if (next) continue;
      const before = existing.get(key(t.id))!;
      removed.add(before.id);
      edits.push({ before, after: { ...before, status: "dropped", reason: "已从执行计划移除" } });
    }

    const held: PlanRun["held"] = {};
    for (const [index, t] of plan.steps.entries()) {
      const id = key(t.id),
        prev = old.get(t.id);
      const before = existing.get(id);
      if (!prev && (before || Number(t.id.slice(1)) < live.next))
        throw Error("任务编号已使用，请载入最新计划。");
      if (
        run.held[id] &&
        prev &&
        (live.locked[t.id] || (!changed(t, prev) && requirement === live.requirement))
      )
        held[id] = run.held[id];
      if (live.locked[t.id]) continue;
      const extra =
        before?.dependsOn.filter(
          (d) => !old.has(d.slice(live.area.length + 1)) || !d.startsWith(live.area + "/"),
        ) ?? [];
      const after: Objective = {
        priority: "normal",
        status: "active",
        sessions: [],
        decisions: [],
        updatedAt: 0,
        ...before,
        id,
        area: live.area,
        title: plan.title + " · " + (index + 1) + " " + t.role,
        goal: requirement,
        tasks: [{ id: "t1", state: "todo", text: t.text }],
        dependsOn: [...new Set([...extra, ...t.dependsOn.map(key)])],
      };
      if (
        before &&
        prev &&
        !changed(t, prev) &&
        before.title === after.title &&
        before.goal === requirement
      )
        continue;
      edits.push({ before, after });
    }
    for (const { after } of edits) existing.set(after.id, after);
    const result = [...existing.values()];
    if (result.some((o) => o.status !== "dropped" && o.dependsOn.some((d) => removed.has(d))))
      throw Error("其他目标仍依赖待删除任务，请先调整依赖。");
    if ([...newIds].some((id) => cycleThrough(result, id))) throw Error("计划中存在循环依赖。");
    run.roles = Object.fromEntries(plan.steps.map((t) => [key(t.id), t.role]));
    if (run.code) run.code = plan.steps.filter((t) => !t.direct).map((t) => key(t.id));
    run.held = held;
    run.title = plan.title;
    run.requirement = requirement;
    run.next = Number(nextStep(live, plan).slice(1));
  }
}
