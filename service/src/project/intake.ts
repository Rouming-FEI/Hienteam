import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { planLimits, type ExecutionPlan } from "../../../shared/execution-plan";
import {
  intakeLimits,
  sourceKey,
  type Demand,
  type IntakeLaunch,
  type IntakeRef,
  type IntakeSnapshot,
  type IntakeIssue,
  type IssueOrigin,
  type SavedWorkflow,
} from "../../../shared/intake";
import { save, type Activity } from "./activity";
import { teamConfig } from "./teams";
import type { Objective } from "./objectives";
import { startPlan } from "./plans";
import type { BoardRegistry } from "./board-registry";
import { EVIDENCE, ISSUE_STATES, ISSUE_TEXT_LIMIT, locate, type ModuleEntry } from "./issues";
import { digest } from "./release-state";

const key = z.string().trim().min(1).max(256);
const item = z.object({ id: key, version: key }).strict();
const area = z.string().regex(/^plan-[a-z0-9]{8,32}$/);
const issueSource = z.object({ kind: z.literal("issue"), moduleId: key, issueId: key });
const source = z.discriminatedUnion("kind", [
  issueSource,
  z.object({ kind: z.literal("message"), workspaceId: key, messageId: key }),
]);
const priority = z.enum(["high", "normal", "low"]);
const text = z.string().trim().min(1).max(intakeLimits.text);
const texts = z.array(text).min(1).max(intakeLimits.batch);
const scope = z.enum(["project", "personal"]);
const scopes = z
  .record(
    z.string(),
    z
      .object({
        paths: z.string().trim().max(intakeLimits.paths).optional(),
        owner: z.string().trim().max(intakeLimits.owner).optional(),
        criteria: z.string().trim().max(intakeLimits.criteria).optional(),
        parallel: z.boolean().optional(),
      })
      .strict(),
  )
  .refine((s) => {
    const keys = Object.keys(s);
    return keys.length <= planLimits.steps && keys.every((id) => /^t[1-9]\d{0,5}$/.test(id));
  });
const items = z.array(item).max(intakeLimits.batch);
export const intakeLaunch = z
  .object({ items: items.optional(), scopes: scopes.optional() })
  .strict();
const workflow = z
  .object({
    team: teamConfig.optional(),
    name: z.string().trim().min(1).max(planLimits.title),
    plan: startPlan.shape.plan,
    requirement: startPlan.shape.requirement,
    worktrees: z.boolean(),
    automatic: z.boolean(),
    scopes: scopes.optional(),
  })
  .strict();
export const intakeRequest = z
  .object({
    action: z.literal("intake"),
    projectId: key,
    request: z.discriminatedUnion("op", [
      z.object({ op: z.literal("read") }),
      z
        .object({
          op: z.literal("reopenIssue"),
          item,
          source: issueSource,
          mode: z.enum(["reopen", "restore"]),
          version: key,
        })
        .strict(),
      z.object({ op: z.literal("add"), source: source.optional(), texts, priority }),
      z.object({ op: z.literal("edit"), item, text, priority }),
      z.object({
        op: z.literal("state"),
        item,
        state: z.enum(["parked", "open", "closed", "accepted"]),
      }),
      z.object({ op: z.literal("link"), item, area }),
      z.object({ op: z.literal("split"), item, texts: texts.min(2) }),
      z.object({ op: z.literal("merge"), items: items.min(2), text, priority }),
      z.object({ op: z.literal("save"), scope, item: item.optional(), value: workflow }),
      z.object({ op: z.literal("delete"), scope, item }),
    ]),
  })
  .strict();

const templates = z.array(workflow.extend({ id: key, version: key, scope }));
const capture = z.object({
  source: issueSource,
  moduleTitle: z.string(),
  group: z.string().optional(),
  groupTitle: z.string().optional(),
  issue: z.object({
    id: key,
    text: z.string().min(1),
    state: z.enum(ISSUE_STATES),
    evidence: z.enum(EVIDENCE).optional(),
    tags: z.array(z.string()),
    objectives: z.array(z.string()),
    written: z.number().optional(),
    commit: z.string().optional(),
  }),
});
const pool = z
  .object({
    format: z.literal(1),
    templates,
    captures: z.record(z.string(), capture).optional(),
    items: z.array(
      item.extend({
        text,
        priority,
        state: z.enum(["open", "parked", "planned", "closed", "accepted"]),
        updatedAt: z.number(),
        parents: z.array(key),
        areas: z.array(area),
        sources: z.array(source),
      }),
    ),
    scopes: z.record(z.string(), scopes),
  })
  .strict();

function captureIssue(data: z.infer<typeof pool>, source: IssueOrigin, entries: ModuleEntry[]) {
  const { byId, twice } = locate(entries);
  const at = byId.get(source.issueId);
  if (entries.some((m) => "error" in m) || twice.has(source.issueId))
    throw Error("存在无法读取的问题模块或重复编号，请修复后重试。");
  if (!at || at.module.id !== source.moduleId) throw Error("来源问题不存在或已移动。");
  const id = sourceKey(source);
  const previous = data.captures?.[id];
  if (previous && issueActions(entries, { [id]: previous })[id].mode === "blocked")
    throw Error("来源问题已变化，无法确认编号是否被复用。");
  data.captures ??= {};
  data.captures[id] = {
    source,
    moduleTitle: at.module.title,
    group: at.group?.id,
    groupTitle: at.group?.title,
    issue: at.issue,
  };
}

function issueActions(entries: ModuleEntry[], originals: Record<string, z.infer<typeof capture>>) {
  const result: Record<string, IntakeIssue> = {};
  const { byId, twice } = locate(entries);
  const modules = new Map(entries.map((m) => [m.id, m]));
  const broken = entries.some((m) => "error" in m);
  const versions = new Map<string, string>();
  for (const [id, original] of Object.entries(originals)) {
    const { source, issue, group, moduleTitle, groupTitle } = original;
    const module = modules.get(source.moduleId);
    const live = byId.get(source.issueId);
    let reason = "";
    if (broken) reason = "有问题模块无法读取";
    else if (!module || "error" in module || module.title !== moduleTitle)
      reason = "原模块不存在或已更名";
    else if (group && !module.groups.some((g) => g.id === group && g.title === groupTitle))
      reason = "原分组不存在或已更名";
    else if (id !== sourceKey(source) || issue.id !== source.issueId || twice.has(issue.id))
      reason = "问题编号不一致或重复";
    else if (
      live &&
      (live.module.id !== source.moduleId ||
        live.group?.id !== group ||
        issue.text !== live.issue.text ||
        issue.commit !== live.issue.commit ||
        (issue.written !== undefined && issue.written !== live.issue.written))
    )
      reason = "问题已变更，无法排除编号复用";
    else if (!live && issue.text.length > ISSUE_TEXT_LIMIT) reason = "原文超长，请手动恢复";
    if (reason) {
      result[id] = { mode: "blocked", reason };
    } else if (live?.issue.state === "open") {
      result[id] = { mode: "open" };
    } else {
      let revision = versions.get(source.moduleId);
      if (!revision) {
        revision = digest(module);
        versions.set(source.moduleId, revision);
      }
      const version = digest([
        revision,
        id,
        issue.text,
        issue.evidence,
        issue.tags,
        issue.objectives,
        issue.written,
        issue.commit,
      ]);
      result[id] = { mode: live ? "reopen" : "restore", version, text: issue.text };
    }
  }
  return result;
}

function load(file: string): z.infer<typeof pool> {
  return fs.existsSync(file)
    ? pool.parse(JSON.parse(fs.readFileSync(file, "utf8")))
    : { format: 1, items: [], scopes: {}, templates: [] };
}

function current<T extends IntakeRef>(list: T[], ref: IntakeRef) {
  const found = list.find((entry) => entry.id === ref.id);
  if (!found || found.version !== ref.version) throw Error("内容已变化，请刷新后重试。");
  return found;
}

function selected(list: Demand[], refs: IntakeRef[]) {
  if (new Set(refs.map((r) => r.id)).size !== refs.length) throw Error("请勿重复选择需求。");
  return refs.map((r) => {
    const entry = current(list, r);
    if (entry.state === "closed" || entry.state === "accepted" || entry.state === "parked")
      throw Error("请先重新打开需求。");
    return entry;
  });
}

function update(entry: Demand, patch: Partial<Demand>) {
  Object.assign(entry, patch, { version: randomUUID(), updatedAt: Date.now() });
}

function link(entry: Demand, area: string) {
  if (entry.areas.includes(area)) throw Error("此需求已关联该计划。");
  update(entry, { state: "planned", areas: [...entry.areas, area] });
}

function validateScopes(plan: ExecutionPlan, metadata: IntakeLaunch) {
  if (Object.keys(metadata.scopes ?? {}).some((id) => !plan.steps.some((s) => s.id === id)))
    throw Error("任务范围已失效，请核对草稿。");
}

type Operation = z.infer<typeof intakeRequest>["request"];
function changeTemplate(list: SavedWorkflow[], op: Extract<Operation, { op: "save" | "delete" }>) {
  const previous = op.item && current(list, op.item);
  if (op.op === "delete") {
    list.splice(list.indexOf(previous!), 1);
    return;
  }
  validateScopes(op.value.plan, op.value);
  if (list.some((t) => t !== previous && t.name === op.value.name))
    throw Error("同名模板已存在，请改名或选择更新。");
  const value = {
    ...op.value,
    scope: op.scope,
    id: previous?.id ?? randomUUID(),
    version: randomUUID(),
  };
  if (previous) list[list.indexOf(previous)] = value;
  else list.push(value);
}

function changeDemands(
  list: Demand[],
  op: Exclude<Operation, { op: "read" | "save" | "delete" | "reopenIssue" }>,
  objectives: Objective[],
) {
  if (op.op === "state") {
    const entry = current(list, op.item);
    if (entry.state === op.state) throw Error("需求已是该状态。");
    const inactive = entry.state === "closed" || entry.state === "parked";
    if ((inactive || (entry.state === "accepted" && op.state !== "closed")) && op.state !== "open")
      throw Error("请先重新打开需求。");
    update(entry, { state: op.state });
    return;
  }
  if (op.op === "edit" || op.op === "link") {
    const [entry] = selected(list, [op.item]);
    if (op.op === "edit") update(entry, { text: op.text, priority: op.priority });
    else {
      if (!objectives.some((o) => o.area === op.area && o.status !== "dropped"))
        throw Error("未找到可关联的执行计划。");
      link(entry, op.area);
    }
    return;
  }
  const parents = op.op === "add" ? [] : selected(list, op.op === "split" ? [op.item] : op.items);
  const sources =
    op.op === "add" && op.source
      ? [op.source]
      : [
          ...new Map(
            parents.flatMap((p) => p.sources.map((s) => [sourceKey(s), s] as const)),
          ).values(),
        ];
  const areas = [...new Set(parents.flatMap((p) => p.areas))];
  for (const parent of parents) update(parent, { state: "closed" });
  for (const text of op.op === "merge" ? [op.text] : op.texts) {
    list.push({
      id: randomUUID(),
      version: randomUUID(),
      state: areas.length ? "planned" : "open",
      priority: op.op === "split" ? parents[0].priority : op.priority,
      text,
      updatedAt: Date.now(),
      areas,
      sources,
      parents: parents.map((p) => p.id),
    });
  }
}

export function handleIntake(
  activity: Activity,
  projectId: string,
  { request }: z.infer<typeof intakeRequest>,
  objectives: Objective[],
  registry: Pick<BoardRegistry, "issues" | "changingIssues">,
): IntakeSnapshot & { action: "intake" } {
  const file = activity.file(projectId, "intake");
  const personalFile = path.resolve(path.dirname(file), "../..", "workflow-templates.json");
  const data = load(file);
  const personal = fs.existsSync(personalFile)
    ? templates.parse(JSON.parse(fs.readFileSync(personalFile, "utf8")))
    : [];
  const accepted = activity.accepted(projectId, objectives);
  if (request.op === "reopenIssue") {
    const demand = current(data.items, request.item);
    const id = sourceKey(request.source);
    const original = data.captures?.[id];
    if (!original || !demand.sources.some((s) => sourceKey(s) === id))
      throw Error("未找到关联问题的原始记录。");
    registry.changingIssues(projectId, (board) => {
      const current = issueActions(registry.issues(projectId).list(), { [id]: original })[id];
      if (current.mode !== request.mode || current.version !== request.version)
        throw Error("问题已变化，请刷新后确认。");
      const { issue, group, source } = original;
      if (request.mode === "reopen") return board.write([{ id: issue.id, state: "open" }]);
      return board.write(
        [
          {
            id: issue.id,
            state: "open",
            module: source.moduleId,
            group,
            text: issue.text,
            tags: issue.tags,
            evidence: issue.evidence,
            objectives: issue.objectives,
          },
        ],
        { at: issue.written ?? Date.now(), commit: issue.commit },
      );
    });
  } else if (request.op === "save" || request.op === "delete") {
    const global = request.scope === "personal";
    changeTemplate(global ? personal : data.templates, request);
    if (global) save(personalFile, personal);
    else save(file, data);
  } else if (request.op !== "read") {
    if (request.op === "add" && request.source?.kind === "issue")
      captureIssue(data, request.source, registry.issues(projectId).list());
    changeDemands(data.items, request, objectives);
    save(file, data);
  }
  return {
    action: "intake",
    items: data.items,
    scopes: data.scopes,
    templates: data.templates.concat(personal),
    accepted,
    issues: data.captures && issueActions(registry.issues(projectId).list(), data.captures),
  };
}

// Validate before the first board write, commit only once registration succeeds.
// The caller keeps these two steps synchronous with the intervening writes.
export function prepareIntakeLaunch(
  activity: Activity,
  projectId: string,
  request: { planId: string; plan: ExecutionPlan; intake?: IntakeLaunch },
) {
  const { intake, plan, planId } = request;
  const file = activity.file(projectId, "intake");
  let data: z.infer<typeof pool> | undefined;
  if (intake && (intake.items?.length || Object.keys(intake.scopes ?? {}).length)) {
    validateScopes(plan, intake);
    data = load(file);
    const area = "plan-" + planId;
    for (const demand of selected(data.items, intake.items ?? [])) link(demand, area);
    if (intake.scopes) data.scopes[area] = intake.scopes;
  }
  return () => {
    if (data) save(file, data);
  };
}

export function intakeInstructions(activity: Activity, pid: string, area: string, stepId: string) {
  if (!area.startsWith("plan-")) return "";
  const scope = load(activity.file(pid, "intake")).scopes[area]?.[stepId];
  if (!scope) return "";
  return [
    scope.paths && "预计文件范围：" + scope.paths,
    scope.owner && "范围负责人：" + scope.owner,
    scope.parallel && "保留并行，修改重叠文件前请协调。",
    scope.criteria && "验收标准：" + scope.criteria,
  ]
    .filter(Boolean)
    .join("\n");
}
