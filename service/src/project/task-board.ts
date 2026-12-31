import { z } from "zod";
import { generatePlan, readPlan, startPlan, revisePlan, controlPlan } from "./plans";
import { collaborationRequest } from "./collaboration";
import { teamActions } from "./teams";
import { LIMITS } from "./objectives";
import { budgetActions, budgetRules } from "./budget-schema";
import { intakeRequest, intakeLaunch } from "./intake";
import { handoffHistory } from "./handoff";
import { operatorRequest } from "./operator";

const objective = z.object({
  projectId: z.string().min(1),
  objectiveId: z.string().min(1),
  updatedAt: z.number(),
});
const task = objective.extend({ taskId: z.string().min(1) });

export const taskRequest = z.discriminatedUnion("action", [
  ...teamActions,
  ...budgetActions,
  intakeRequest,
  handoffHistory,
  operatorRequest,
  revisePlan,
  controlPlan,
  generatePlan,
  readPlan,
  startPlan.extend({
    intake: intakeLaunch.optional(),
    budget: budgetRules.optional(),
    rework: z
      .object({ area: z.string().regex(/^plan-[a-z0-9]{8,32}$/), version: z.string().min(1) })
      .strict()
      .optional(),
  }),
  z
    .object({
      action: z.literal("batchTasks"),
      projectId: objective.shape.projectId,
      operation: z.enum(["pause", "assign"]),
      targets: z
        .array(
          task
            .omit({ projectId: true })
            .extend({ sessionId: z.string().min(1).optional() })
            .strict(),
        )
        .min(1)
        .max(50),
    })
    .strict(),
  objective
    .extend({
      action: z.literal("create"),
      asStep: z.boolean().optional(),
      text: z.string().trim().min(1).max(LIMITS.task),
    })
    .strict(),
  task.extend({ action: z.literal("assign"), sessionId: z.string().min(1) }).strict(),
  task.extend({ action: z.literal("pause") }).strict(),
]);
export type TaskRequest = z.infer<typeof taskRequest>;
export const panelRequest = z.union([taskRequest, collaborationRequest]);
export type PanelRequest = z.infer<typeof panelRequest>;
