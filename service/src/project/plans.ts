import { z } from "zod";
import { planLayers, planLimits, type ExecutionPlan } from "../../../shared/execution-plan";
import type { Workspace } from "../workspace/workspace";
import type { BoardRegistry } from "./board-registry";
import type { Objective } from "./objectives";

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]+$/);
const stepId = z.string().regex(/^t[1-9]\d{0,5}$/);
const proposal = z
  .object({
    title: line(planLimits.title),
    steps: z
      .array(
        z.object({
          id: stepId,
          direct: z.boolean().optional(),
          text: line(planLimits.text),
          role: line(planLimits.role),
          dependsOn: z.array(stepId).max(planLimits.steps),
        }),
      )
      .min(1)
      .max(planLimits.steps),
  })
  .refine((p) => planLayers(p.steps) !== null, "任务依赖必须指向现有任务，并且不能循环。");

const ref = z.object({
  projectId: z.string().min(1),
  planId: z.string().regex(/^[a-z0-9]{8,32}$/),
});
const input = ref.extend({ requirement: z.string().trim().min(1).max(planLimits.requirement) });
const managed = z.object({
  area: z.string().regex(/^plan-[a-z0-9]{8,32}$/),
  basis: z.string().min(1),
});
export const generatePlan = input
  .extend({
    action: z.literal("generatePlan"),
    replan: managed.extend({ reason: z.string().trim().max(1000) }).optional(),
  })
  .strict();
export const revisePlan = managed
  .extend({
    action: z.literal("revisePlan"),
    projectId: ref.shape.projectId,
    requirement: input.shape.requirement,
    plan: proposal,
  })
  .strict();
export const controlPlan = managed
  .extend({
    action: z.literal("controlPlan"),
    projectId: ref.shape.projectId,
    operation: z.enum(["pause", "resume", "cancel"]),
  })
  .strict();
export const readPlan = ref.extend({ action: z.literal("readPlan") }).strict();
export const startPlan = input
  .extend({
    action: z.literal("startPlan"),
    plan: proposal,
    worktrees: z.boolean().optional(),
    automatic: z.boolean().optional(),
  })
  .strict();

export const PLAN_PROMPT = "工作台 · 仅生成执行计划";
export function planPrompt(requirement: string, roles: string[] = [], context?: string) {
  return [
    PLAN_PROMPT,
    "基于当前项目拆解以下需求。当前仅供用户审阅，不执行需求、不写文件、不修改看板、不创建会话、不调用工具。",
    "只返回一个 JSON 对象，无 Markdown。title 是简短计划名。steps 每项包含唯一顺序编号 id（t1、t2…）、单行可验收任务 text、建议角色 role 和前置任务 id 数组 dependsOn。独立任务可并行，不能循环。仅方案讨论等不改仓库文件的任务标记 direct:true，改动代码或文档文件的任务不要标记。",
    `最多 ${planLimits.steps} 项。计划名、任务、角色长度分别不超过 ${planLimits.title}、${planLimits.text}、${planLimits.role} 字。`,
    '{"title":"计划名称","steps":[{"id":"t1","text":"交付内容","role":"开发","dependsOn":[]}]}',
    ...(roles.length
      ? ["优先使用团队中现有角色，role 必须匹配以下名称之一：" + roles.join("、")]
      : []),
    ...(context ? [context] : []),
    "需求：",
    requirement,
  ].join("\n");
}

export function readProposal(
  lead: Workspace,
  id: string,
): { pending: true } | { plan: ExecutionPlan } {
  const matches = (m: { from?: { role: string; name: string } }) =>
    m.from?.role === "panel" && m.from.name === "执行计划 " + id;
  const turn = lead.lastDelivered().find((t) => matches(t.input));
  let replies = turn?.replies;
  if (!replies) {
    // Another worker can replace lastDelivered between a completed draft and the next poll.
    const messages = lead.getMessages();
    const index = messages.findIndex(matches);
    if (index < 0) throw new Error("未找到此次规划的回复，请查看 Lead 会话或重新生成。");
    if (messages[index].status === "queued") return { pending: true };
    replies = [];
    for (let i = index + 1; i < messages.length && messages[i].kind !== "user"; i++) {
      if (messages[i].kind === "agent") replies.push(messages[i]);
    }
  }
  if (turn?.stopped || replies.some((r) => r.status === "error"))
    throw new Error("Lead 未完成规划，请检查会话后重试。");
  if (replies.some((r) => r.status === "streaming") || (!replies.length && !lead.isIdle))
    return { pending: true };
  const text = replies
    .map((r) => r.content)
    .join("")
    .trim();
  const start = text.indexOf("{"),
    end = text.lastIndexOf("}");
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    value = null;
  }
  const result = proposal.safeParse(value);
  if (!result.success) throw new Error("Lead 的回复没有形成有效的执行计划。可重新生成或手动拆解。");
  return { plan: result.data };
}

export function writePlan(registry: BoardRegistry, request: z.infer<typeof startPlan>) {
  const { projectId, planId, requirement, plan } = request;
  const area = "plan-" + planId;
  const board = registry.board(projectId);
  if (board.list().some((o) => o.id.startsWith(area + "/")))
    throw new Error("此计划已写入项目，请在任务看板查看。");
  const id = (step: string) => area + "/" + step;
  const steps = plan.steps.map((t, index): Objective => ({
    id: id(t.id),
    area,
    title: plan.title + " · " + (index + 1) + " " + t.role,
    goal: requirement,
    status: "active",
    priority: "normal",
    dependsOn: [...new Set(t.dependsOn.map(id))],
    tasks: [{ id: "t1", text: t.text, state: "todo" }],
    sessions: [],
    decisions: [],
    updatedAt: Date.now(),
  }));
  const written: string[] = [];
  try {
    for (const step of steps) {
      board.write(step);
      written.push(step.id);
    }
  } catch {
    try {
      for (const key of written) board.remove(key);
    } finally {
      registry.changed(projectId);
    }
    throw new Error("计划写入失败，请检查项目目录后重试。");
  }
  registry.changed(projectId);
  return steps.find((s) => !s.dependsOn.length)!;
}
