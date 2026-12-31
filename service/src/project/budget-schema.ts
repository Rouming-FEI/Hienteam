import { z } from "zod";

const count = z.number().int().min(1);
export const budgetRules = z
  .object({
    mode: z.enum(["observe", "alert", "block"]),
    tokens: count.optional(),
    minutes: count.max(525600).optional(),
    failures: count.max(10000).optional(),
    rework: count.max(100).optional(),
    concurrency: count.max(1000).optional(),
    models: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
    roles: z.array(z.string().trim().min(1).max(40)).max(100).optional(),
  })
  .strict();
const version = z.number().int().nonnegative();
export const budgetPolicy = z.object({
  version,
  rules: budgetRules,
  grant: z.array(z.enum(["tokens", "minutes", "failures", "rework"])).optional(),
});
const scope = z.object({
  projectId: z.string().min(1),
  area: z
    .string()
    .regex(/^plan-[a-z0-9]{8,32}$/)
    .optional(),
  version,
  revision: version.optional(),
});
export const budgetActions = [
  scope.extend({ action: z.literal("configureBudget"), rules: budgetRules }).strict(),
  scope.extend({ action: z.literal("authorizeBudget") }).strict(),
] as const;
export type BudgetCommand = z.infer<(typeof budgetActions)[number]>;
