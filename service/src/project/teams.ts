import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import {
  builtInTeams,
  type ProjectTeam,
  type TeamConfig,
  type WorkerRole,
} from "../../../shared/teams";
import { effortLevelsForModel, MODEL_OPTIONS } from "../config/presets";
import type { PanelToolset } from "./tools";
import { budgetPolicy } from "./budget-schema";

const name = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\n\r]+$/);
const profile = z.object({
  name,
  model: z.string().max(160),
  effort: z.string().max(32),
  prompt: z.string().trim().max(1000),
  tools: z.enum(["standard", "read", "isolated"]),
});
const policy = z.object({
  enabled: z.boolean(),
  reviewer: z.string().trim().max(40),
  maxReworks: z.number().int().min(0).max(3),
});
const quality = z.object({
  version: z.number().int().nonnegative(),
  mode: z.enum(["manual", "supervised", "autonomous"]),
  checks: z
    .array(
      z
        .object({
          name: z.string().trim().min(1).max(80),
          source: z.string().min(1).max(180),
          automatic: z.boolean(),
          timeout: z.number().int().min(1).max(1800),
        })
        .strict(),
    )
    .max(32),
  critical: z.array(z.string().min(1).max(300)).max(150),
});
const config = z
  .object({
    name,
    worktrees: z.boolean().optional(),
    review: policy.optional(),
    coordination: z
      .object({
        enabled: z.boolean(),
        retries: z.number().int().min(0).max(3),
        reassign: z.boolean(),
        fallbackModel: z.string().max(160),
        stallMinutes: z.number().int().min(1).max(1440),
      })
      .optional(),
    concurrency: z.number().int().min(1).max(4),
    roles: z.array(profile).min(1).max(12),
  })
  .refine((c) => new Set(c.roles.map((r) => r.name)).size === c.roles.length);
export { config as teamConfig };
const run = z.object({
  reworkOf: z.string().optional(),
  introduced: z.record(z.string(), z.number()).optional(),
  title: z.string().optional(),
  requirement: z.string().optional(),
  state: z.enum(["paused", "cancelled"]).optional(),
  revision: z.number().optional(),
  next: z.number().optional(),
  code: z.array(z.string()).optional(),
  target: z.string().optional(),
  automatic: z.boolean(),
  roles: z.record(z.string(), name),
  profiles: z.array(profile),
  held: z.record(z.string(), z.string()),
  starts: z
    .record(z.string(), z.object({ at: z.number(), count: z.number(), updatedAt: z.number() }))
    .optional(),
});
export const verdictSchema = z.object({
  verdict: z.enum(["pass", "changes"]),
  summary: z.string().trim().min(1).max(1500),
  issues: z.array(z.string().trim().min(1).max(500)).max(8),
});
const progress = z.object({
  attempt: z.string(),
  phase: z.enum(["queued", "testing", "reviewing", "waiting", "ready", "manual", "returned"]),
  message: z.string(),
  maxReworks: z.number(),
  history: z.array(z.object({ at: z.number(), feedback: z.string() })),
  ai: verdictSchema.extend({ reviewer: z.string() }).optional(),
  fingerprint: z.string().optional(),
});
const teamSchema = z.object({
  budgets: z.record(z.string(), budgetPolicy).optional(),
  quality: quality.optional(),
  recovery: z
    .record(
      z.string(),
      z.object({
        session: z.string(),
        previous: z.string().optional(),
        retries: z.number(),
        message: z.string(),
        handoff: z.string().optional(),
        requested: z.string().optional(),
        requestTurn: z.string().optional(),
        warnedAt: z.number().optional(),
        at: z.number(),
      }),
    )
    .optional(),
  assistance: z
    .record(
      z.string(),
      z.object({
        session: z.string(),
        helper: z.string(),
        role: z.string(),
        question: z.string(),
        state: z.enum(["working", "answered", "failed"]),
        answer: z.string().optional(),
        at: z.number(),
      }),
    )
    .optional(),
  trees: z
    .record(
      z.string(),
      z.object({
        cwd: z.string(),
        branch: z.string(),
        base: z.string(),
        target: z.string(),
        phase: z.enum(["active", "pending", "merged", "recycled"]),
        head: z.string().optional(),
      }),
    )
    .optional(),
  reviews: z.record(z.string(), progress).optional(),
  config,
  paused: z.boolean(),
  runs: z.record(z.string(), run),
  workers: z.record(z.string(), profile),
});
const project = z.object({ projectId: z.string().min(1) });
export const teamActions = [
  project.extend({ action: z.literal("qualityCatalog") }).strict(),
  project
    .extend({ action: z.literal("configureQuality"), ...quality.shape, review: policy })
    .strict(),
  project
    .extend({
      action: z.literal("tryCheck"),
      source: z.string().min(1).max(180),
      version: z.number().int(),
    })
    .strict(),
  project.extend({ action: z.literal("stopTrial"), id: z.string().min(1) }).strict(),
  project
    .extend({
      action: z.literal("deliveryPreview"),
      objectiveId: z.string().min(1),
      taskId: z.string().min(1),
    })
    .strict(),
  project.extend({ action: z.literal("teamCatalog") }).strict(),
  project
    .extend({
      action: z.literal("configureTeam"),
      config,
      qualityVersion: z.number().int().nonnegative().optional(),
    })
    .strict(),
  project
    .extend({ action: z.literal("saveTemplate"), config, replace: z.boolean().optional() })
    .strict(),
  project.extend({ action: z.literal("deleteTemplate"), name }).strict(),
  project.extend({ action: z.literal("pauseDispatch"), paused: z.boolean() }).strict(),
  project
    .extend({
      action: z.literal("planDispatch"),
      area: z.string().regex(/^plan-[a-z0-9]{8,32}$/),
      automatic: z.boolean(),
    })
    .strict(),
  project.extend({ action: z.literal("launchStep"), objectiveId: z.string().min(1) }).strict(),
  project.extend({ action: z.literal("retryDispatch"), objectiveId: z.string().min(1) }).strict(),
] as const;

function save(file: string, data: unknown) {
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class TeamStore {
  private state = new Map<string, ProjectTeam | null>();
  private dir: string;
  constructor(
    base: string,
    private onSaved?: (pid: string, before: ProjectTeam | undefined, next: ProjectTeam) => void,
  ) {
    this.dir = path.join(base, ".agent-team");
  }

  private file(pid: string) {
    return path.join(this.dir, "projects", pid, "team.json");
  }
  get(pid: string): ProjectTeam | undefined {
    if (!this.state.has(pid)) {
      const file = this.file(pid);
      this.state.set(
        pid,
        fs.existsSync(file) ? teamSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))) : null,
      );
    }
    return this.state.get(pid) ?? undefined;
  }
  update(pid: string, change: (team: ProjectTeam) => void) {
    const team: ProjectTeam = structuredClone(
      this.get(pid) ?? { config: builtInTeams[0], paused: false, runs: {}, workers: {} },
    );
    change(team);
    const before = this.get(pid);
    for (const [area, run] of Object.entries(team.runs)) {
      const previous = before?.runs[area];
      if (!previous || previous.revision === run.revision) continue;
      for (const id of Object.keys(run.roles))
        if (!previous.roles[id]) (run.introduced ??= {})[id] = Date.now();
      const policy = team.budgets?.[area];
      if (policy?.grant) {
        delete policy.grant;
        policy.version++;
      }
    }
    save(this.file(pid), team);
    this.state.set(pid, team);
    this.onSaved?.(pid, before, team);
  }

  catalog() {
    const file = path.join(this.dir, "team-templates.json");
    return fs.existsSync(file)
      ? z.array(config).parse(JSON.parse(fs.readFileSync(file, "utf8")))
      : [];
  }
  template(title: string, value?: TeamConfig, replace = false) {
    const all = this.catalog();
    const found = all.some((t) => t.name === title);
    if (value && found && !replace) throw new Error("同名模板已存在，请确认覆盖或修改名称。");
    const rest = all.filter((t) => t.name !== title);
    if (value) rest.push(value);
    save(path.join(this.dir, "team-templates.json"), rest);
    return rest;
  }
}

export function teamModels(ids: string[]) {
  return ids.map((id) => ({
    id,
    label: MODEL_OPTIONS.find((m) => m.id === id)?.label ?? id,
    effortLevels: effortLevelsForModel(id),
  }));
}
export function validateRoles(team: TeamConfig, models: string[]) {
  if (
    team.review?.enabled &&
    team.review.reviewer &&
    !team.roles.some((r) => r.name === team.review!.reviewer)
  )
    throw new Error("请选择有效的 AI 审查角色。");
  if (
    team.coordination?.enabled &&
    team.coordination.reassign &&
    team.coordination.fallbackModel &&
    !models.includes(team.coordination.fallbackModel)
  )
    throw Error("请选择可用的备用模型。");
  for (const r of team.roles) {
    if (r.model && !models.includes(r.model))
      throw new Error(r.name + " 的模型不可用，请重新选择。");
    if (r.effort && (!r.model || !effortLevelsForModel(r.model).includes(r.effort)))
      throw new Error(r.name + " 的思考强度不适用于当前模型。");
  }
}

const writes = new Set([
  "write_objective",
  "add_items",
  "update_item",
  "write_issues",
  "write_issue_group",
  "close_issues",
]);
export function applyRole(tools: PanelToolset, r?: WorkerRole): PanelToolset {
  if (!r) return tools;
  return {
    ...tools,
    instructions: [
      tools.instructions,
      "执行角色：" + r.name,
      r.prompt,
      r.tools === "read" ? "项目看板只读。通过 report_progress 和 finish_task 汇报工作。" : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    tools:
      r.tools === "read"
        ? tools.tools
            .filter((t) => !writes.has(t.name))
            .map((t) => {
              if (t.name !== "finish_task") return t;
              const shape = { ...t.shape };
              delete shape.context;
              return { ...t, shape, handler: (args) => t.handler({ ...args, context: undefined }) };
            })
        : tools.tools,
  };
}
