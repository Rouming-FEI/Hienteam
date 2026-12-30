import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { topics, type Discussion, type DiscussionPost } from "../../../shared/discussions";
import type { CollaborationResult } from "../../../shared/collaboration";
import { planLimits } from "../../../shared/execution-plan";
import { save, type Activity } from "./activity";
import type { ProjectStore } from "./store";
import { requireProject } from "./project-host";
import type { BoardRegistry } from "./board-registry";
import type { ProjectSessions } from "./project-sessions";
import type { TeamStore } from "./teams";
import type { Leadership } from "./leadership";
import type { Coordination } from "./coordination";
import type { Collaboration } from "./collaboration";
import type { Workspace } from "../workspace/workspace";
import type { PanelToolset } from "./tools";

const key = z.string().min(1);
const body = z.string().trim().min(1).max(1500);
const role = z.string().trim().min(1).max(planLimits.role);
const open = z.object({ objectiveId: key, taskId: key, topic: z.enum(topics), body });
const reply = z.object({ id: key, body });
const review = z.object({ id: key, roles: z.array(role).min(1).max(5) });
const delegate = z.object({ id: key, role, text: z.string().trim().min(1).max(planLimits.text) });
const command = z.discriminatedUnion("action", [
  open.extend({ action: z.literal("open") }),
  reply.extend({ action: z.literal("reply") }),
  review.extend({ action: z.literal("review") }),
  delegate.extend({ action: z.literal("delegate") }),
  reply.extend({ action: z.literal("conclude"), last: key }),
  z.object({ action: z.literal("invite"), id: key, sessionId: key }),
]);
export const discussionOp = z.object({ op: z.literal("discussions"), command: command.optional() });
type Author = Pick<DiscussionPost, "author" | "sessionId">;
export class Discussions {
  private jobs = new Map<string, string>();
  constructor(
    private store: ProjectStore,
    private teams: TeamStore,
    private registry: BoardRegistry,
    private sessions: ProjectSessions,
    private activity: Activity,
    private leadership: Leadership,
    private coordination: Coordination,
    private collaboration: Collaboration,
  ) {}
  list(pid: string) {
    const file = this.activity.file(pid, "discussions");
    const list = fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, "utf8")) as Discussion[])
      : [];
    return list.map((t) => ({ ...t, reviewing: this.jobs.get(t.id) }));
  }
  private storeThread(pid: string, thread: Discussion) {
    const others = this.list(pid).filter((t) => t.id !== thread.id);
    save(
      this.activity.file(pid, "discussions"),
      [thread, ...others].map((t) => ({ ...t, reviewing: undefined })),
    );
  }
  private find(pid: string, id: string) {
    const thread = this.list(pid).find((t) => t.id === id);
    if (!thread) throw Error("讨论不存在。");
    if (thread.conclusion) throw Error("讨论已有结论，如需更改请新建讨论。");
    return thread;
  }
  private author(pid: string, w?: Workspace): Author {
    if (requireProject(this.store, pid).archivedAt != null) throw Error("项目已归档。");
    if (!w) return { author: "用户" };
    if (w.isArchived || w.projectLink?.isolated || w.projectLink?.unreported)
      throw Error("此会话不能参与讨论。");
    if (w === this.sessions.leadOf(pid)) return { author: "Lead", sessionId: w.id };
    this.sessions.checkReporting(w, pid);
    return { author: this.teams.get(pid)?.workers[w.id]?.name || w.name, sessionId: w.id };
  }
  private post(pid: string, thread: Discussion, author: Author, text: string) {
    thread.posts.push({ ...author, id: randomUUID(), at: Date.now(), body: text });
    this.storeThread(pid, thread);
  }
  private async consult(pid: string, id: string, roles: string[]) {
    try {
      for (const name of roles) {
        const thread = this.find(pid, id);
        this.jobs.set(id, name);
        const request = [
          thread.topic + " · " + thread.title,
          ...thread.posts.slice(-6).map((p) => p.author + " · " + p.body),
        ].join("\n");
        const prompt =
          request.slice(-1260) +
          (/测试|qa/i.test(name)
            ? "\n请列出遗漏的场景和可执行的测试步骤。"
            : "\n请给出独立意见、冲突点和推荐方案。");
        let text: string;
        try {
          text = await this.coordination.review(pid, thread.objectiveId, name, prompt);
        } catch (e) {
          if (this.store.get(pid)?.archivedAt == null && this.store.get(pid))
            this.post(
              pid,
              this.find(pid, id),
              { author: "系统" },
              name + " 未能完成评审 · " + (e instanceof Error ? e.message : "请重试"),
            );
          continue;
        }
        this.post(pid, this.find(pid, id), { author: name }, text);
      }
    } finally {
      this.jobs.delete(id);
    }
  }
  private run(pid: string, c: z.infer<typeof command>, w?: Workspace) {
    const author = this.author(pid, w);
    if (c.action === "open") {
      const o = this.registry.objective(pid, c.objectiveId);
      const task = o.tasks.find((t) => t.id === c.taskId && t.state !== "dropped");
      if (!task || o.archived) throw Error("任务已移除。");
      const thread: Discussion = {
        id: randomUUID(),
        objectiveId: o.id,
        taskId: task.id,
        title: task.text,
        topic: c.topic,
        posts: [],
      };
      this.post(pid, thread, author, c.body);
      return thread;
    }
    const t = this.find(pid, c.id);
    switch (c.action) {
      case "reply":
        this.post(pid, t, author, c.body);
        break;
      case "review": {
        if (this.jobs.has(t.id)) throw Error("正在评审，请稍后再试。");
        const team = this.teams.get(pid);
        const o = this.registry.objective(pid, t.objectiveId);
        const owner = o.tasks.find(
          (task) => task.id === t.taskId && task.state === "doing",
        )?.session;
        if (
          !team?.config.coordination?.enabled ||
          !owner ||
          t.taskId !== "t1" ||
          !team.runs[o.area]?.automatic ||
          team.paused ||
          team.runs[o.area].state
        )
          throw Error("仅开启自主协调且正在执行的自动计划可发起评审。");
        if (w?.projectLink?.role === "worker" && w.id !== owner)
          throw Error("请由任务负责人发起评审。");
        const roles = [...new Set(c.roles)];
        if (
          !roles.every(
            (name) =>
              team.config.roles.some((r) => r.name === name && r.tools !== "isolated") &&
              name !== team.workers[owner]?.name,
          )
        )
          throw Error("请选择其他可协作角色。");
        void this.consult(pid, t.id, roles).catch((e) =>
          console.warn("Cannot record team review", e),
        );
        t.reviewing = this.jobs.get(t.id);
        break;
      }
      case "delegate": {
        const proposal = this.leadership.propose(pid, author.author, {
          objective_id: t.objectiveId,
          kind: "append",
          role: c.role,
          text: c.text,
          reason: t.topic + " · " + t.posts.at(-1)!.body.slice(0, 450),
        });
        if (!t.proposals?.includes(proposal.id)) {
          (t.proposals ??= []).push(proposal.id);
          this.post(
            pid,
            t,
            author,
            "建议由 " + c.role + " 执行子任务 · " + c.text + "（见 Lead 巡检）",
          );
        }
        break;
      }
      case "invite":
        this.collaboration.notify(
          pid,
          c.sessionId,
          "请调用 read_team_discussions 查阅讨论 " +
            t.id +
            "，并用 reply_task_discussion 回复。\n" +
            t.title +
            " · " +
            t.posts.at(-1)!.body,
          w?.projectLink?.role === "worker" ? w : undefined,
        );
        break;
      case "conclude": {
        if (this.jobs.has(t.id)) throw Error("请等待评审结束后再确认。");
        if (t.posts.at(-1)?.id !== c.last) throw Error("讨论已变化，请刷新后再确认。");
        const category = t.topic === "接口约定" ? "接口" : t.topic === "技术规范" ? "架构" : "方案";
        this.collaboration.changeMemory(pid, {
          op: "saveMemory",
          category,
          title: (t.topic + " · " + t.title).slice(0, 80),
          body: c.body,
          pinned: true,
        });
        t.conclusion = c.body;
        this.storeThread(pid, t);
        return t;
      }
    }
    return t;
  }
  handle(pid: string, op: z.infer<typeof discussionOp>): CollaborationResult {
    if (op.command) this.run(pid, op.command);
    return {
      threads: this.list(pid),
      message:
        op.command?.action === "delegate"
          ? "已提交建议，请到「项目设置 → Lead 巡检」确认。"
          : op.command?.action === "invite"
            ? "邀请已送达"
            : undefined,
    };
  }
  tools(w: Workspace, base: PanelToolset): PanelToolset {
    const link = w.projectLink!;
    if (link.isolated || link.unreported) return base;
    const pid = link.projectId;
    const execute = (c: z.infer<typeof command>) =>
      Promise.resolve().then(() => JSON.stringify(this.run(pid, c, w)));
    const invite = z.object({ id: key, sessionId: key });
    return {
      ...base,
      instructions:
        base.instructions +
        "\n使用 open_task_discussion 讨论任务、接口和技术规范，invite_to_discussion 邀请同事，reply_task_discussion 回复。需要拆分或补测时用 propose_subtask 提交建议。",
      tools: [
        ...base.tools,
        {
          name: "read_team_discussions",
          description:
            "Read discussion threads and task IDs for this project, optionally by discussion id.",
          shape: { id: key.optional() },
          handler: (a) =>
            Promise.resolve().then(() => {
              this.author(pid, w);
              const list = this.list(pid);
              return JSON.stringify(
                a.id
                  ? (list.find((t) => t.id === a.id) ?? null)
                  : list.slice(0, 20).map((t) => ({ ...t, posts: t.posts.slice(-3) })),
              );
            }),
        },
        {
          name: "open_task_discussion",
          description: "Open a discussion for an objective and task.",
          shape: open.shape,
          handler: (a) => execute({ action: "open", ...open.parse(a) }),
        },
        {
          name: "reply_task_discussion",
          description: "Add a reply to an open discussion.",
          shape: reply.shape,
          handler: (a) => execute({ action: "reply", ...reply.parse(a) }),
        },
        {
          name: "invite_to_discussion",
          description: "Invite an idle worker by sessionId from read_project_memory.",
          shape: invite.shape,
          handler: (a) => execute({ action: "invite", ...invite.parse(a) }),
        },
        {
          name: "request_team_review",
          description:
            "Ask other team roles to review this discussion sequentially. Read replies with read_team_discussions.",
          shape: review.shape,
          handler: (a) => execute({ action: "review", ...review.parse(a) }),
        },
        {
          name: "propose_subtask",
          description:
            "Propose a dependent step or missing test from an existing discussion. Requires approval.",
          shape: delegate.shape,
          handler: (a) => execute({ action: "delegate", ...delegate.parse(a) }),
        },
      ],
    };
  }
}
