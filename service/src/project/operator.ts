import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { save, type Activity } from "./activity";

const identity = { id: z.string().min(1), version: z.string().min(1) };
const fields = {
  title: z.string().trim().min(1).max(60),
  body: z.string().trim().min(1).max(8000),
};
const state = z
  .object({
    prompts: z.array(z.object({ ...identity, ...fields })).max(100),
    confirmed: z.number().int().nonnegative(),
  })
  .strict();
export const operatorRequest = z
  .object({
    projectId: z.string().min(1),
    action: z.literal("operator"),
    request: z.discriminatedUnion("op", [
      z.object({ op: z.literal("read") }).strict(),
      z.object({ op: z.literal("confirm"), through: z.number().int().positive() }).strict(),
      z
        .object({
          op: z.literal("save"),
          ...fields,
          id: identity.id.optional(),
          version: identity.version.optional(),
        })
        .strict(),
      z.object({ op: z.literal("delete"), ...identity }).strict(),
    ]),
  })
  .strict();
function load(file: string) {
  return fs.existsSync(file)
    ? state.parse(JSON.parse(fs.readFileSync(file, "utf8")))
    : { prompts: [], confirmed: 0 };
}
export function confirmation(activity: Activity, pid: string) {
  return load(activity.file(pid, "operator")).confirmed;
}
export function handleOperator(
  activity: Activity,
  pid: string,
  op: z.infer<typeof operatorRequest>["request"],
) {
  const file = activity.file(pid, "operator");
  const data: z.infer<typeof state> = load(file);
  if (op.op === "confirm") {
    if (!activity.timeline.read(pid).some((e) => e.id === op.through))
      throw Error("该项目动态已过期或不存在，请重新加载摘要。");
    data.confirmed = Math.max(data.confirmed, op.through);
  } else if (op.op !== "read") {
    const i = data.prompts.findIndex((p) => p.id === op.id);
    if ((op.id || op.version) && (i === -1 || data.prompts[i].version !== op.version))
      throw Error("指令已更新或移除，请刷新后重试。");
    if (op.op === "delete") data.prompts.splice(i, 1);
    else {
      if (i < 0 && data.prompts.length >= 100) throw Error("项目最多可保存 100 条常用指令。");
      const item = {
        title: op.title,
        body: op.body,
        version: randomUUID(),
        id: op.id ?? randomUUID(),
      };
      if (i < 0) data.prompts.unshift(item);
      else data.prompts[i] = item;
    }
  }
  if (op.op !== "read") save(file, data);
  return { action: "operator" as const, ...data };
}
