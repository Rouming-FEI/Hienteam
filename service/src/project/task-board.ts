import { z } from "zod";
import { generatePlan, readPlan, startPlan } from "./plans";
import { collaborationRequest } from "./collaboration";
import { teamActions } from "./teams";
import { LIMITS } from "./objectives";

const objective = z.object({
  projectId: z.string().min(1),
  objectiveId: z.string().min(1),
  updatedAt: z.number(),
});
const task = objective.extend({ taskId: z.string().min(1) });

export const taskRequest = z.discriminatedUnion("action", [
  ...teamActions,
  generatePlan,
  readPlan,
  startPlan,
  objective
    .extend({ action: z.literal("create"), text: z.string().trim().min(1).max(LIMITS.task) })
    .strict(),
  task.extend({ action: z.literal("assign"), sessionId: z.string().min(1) }).strict(),
  task.extend({ action: z.literal("pause") }).strict(),
]);
export type TaskRequest = z.infer<typeof taskRequest>;
export const panelRequest = z.union([taskRequest, collaborationRequest]);
export type PanelRequest = z.infer<typeof panelRequest>;
