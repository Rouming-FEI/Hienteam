import { z } from "zod";

const id = z.string().min(1).regex(/\S/);
const workspaceId = id.max(256);
const agentId = id;
const projectId = id;
const messageId = id;
const clientMessageId = id.max(128);
const image = z.object({
  name: z.string(),
  url: z.string().regex(/^\/?uploads\/(?!\.)[^/\\:\p{Cc}]+$/u),
});
const quote = z.object({ messageId, agentId: agentId.nullable(), content: z.string() });

export const receiptKey = z.object({
  type: z.enum(["send_message", "lookup_message"]),
  workspaceId,
  clientMessageId,
});

export const clientMessage = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("ping") }),
    z.object({
      type: z.literal("view_workspace"),
      workspaceId: workspaceId.nullable(),
      refresh: z.boolean().optional(),
    }),
    z.object({
      type: z.literal("load_messages"),
      workspaceId,
      before: z.number().optional(),
      limit: z.number().int().positive().optional(),
    }),
    z.object({ type: z.literal("load_message_details"), workspaceId, messageId }),
    z.object({ type: z.literal("load_subagent_events"), workspaceId, messageId, taskId: id }),
    z.object({
      type: z.literal("create_workspace"),
      name: z.string(),
      path: z.string(),
      hostId: id.optional(),
      projectName: z.string().optional(),
    }),
    z.object({
      type: z.literal("create_project"),
      name: z.string(),
      path: z.string(),
      model: z.string().optional(),
    }),
    z.object({ type: z.literal("rename_project"), projectId, name: z.string() }),
    z.object({ type: z.literal("delete_project"), projectId }),
    z.object({ type: z.literal("list_dirs"), prefix: z.string() }),
    z.object({
      type: z.literal("search"),
      query: z.string(),
      requestId: z.number().int().positive().optional(),
      filters: z
        .object({
          projectId: projectId.optional(),
          workspaceId: workspaceId.optional(),
          since: z.number().int().optional(),
          until: z.number().int().optional(),
          kind: z.enum(["user", "agent"]).optional(),
        })
        .optional(),
    }),
    z.object({ type: z.literal("delete_workspace"), workspaceId }),
    z.object({
      type: z.literal("add_agent"),
      workspaceId,
      name: id,
      model: id,
      avatar: z.string(),
      color: z.string(),
      permissionMode: id.optional(),
      account: z.string().optional(),
      effort: z.string().optional(),
    }),
    z.object({ type: z.literal("remove_agent"), workspaceId, agentId }),
    z.object({
      type: z.literal("send_message"),
      workspaceId,
      clientMessageId: clientMessageId.optional(),
      content: z.string(),
      target: id.max(256).optional(),
      images: z.array(image).max(64).optional(),
      quote: quote.optional(),
    }),
    z.object({ type: z.literal("lookup_message"), workspaceId, clientMessageId }),
    z.object({ type: z.literal("abort"), workspaceId, agentId: agentId.optional() }),
    z.object({ type: z.literal("interrupt"), workspaceId, agentId: agentId.optional() }),
    z.object({ type: z.literal("cancel_wakeup"), workspaceId, agentId }),
    z.object({ type: z.literal("mark_seen"), workspaceId }),
    z.object({ type: z.literal("set_default_account"), account: id.nullable() }),
    z.object({ type: z.literal("archive_workspace"), workspaceId }),
    z.object({ type: z.literal("unarchive_workspace"), workspaceId }),
    z
      .object({ type: z.literal("purge_archived"), projectId: projectId.nullable().optional() })
      .strict(),
    z.object({ type: z.literal("archive_project"), projectId, archived: z.boolean().optional() }),
    z.object({ type: z.literal("set_reporting"), workspaceId, reports: z.boolean() }),
    z.object({ type: z.literal("cancel_queued"), workspaceId, messageId }),
    z.object({
      type: z.literal("debug_rate_limit"),
      workspaceId,
      agentId,
      rateLimitType: id.optional(),
      resetsAt: z.number().optional(),
    }),
    z.object({ type: z.literal("cancel_subagent"), workspaceId, agentId, taskId: id }),
    z.object({ type: z.literal("clear_context"), workspaceId, agentId }),
    z.object({ type: z.literal("forward_message"), workspaceId, messageId, targetAgentId: id }),
    z.object({ type: z.literal("restart_server") }),
  ])
  .refine((msg) => msg.type !== "send_message" || !!msg.content.trim() || !!msg.images?.length, {
    message: "A message needs text or an attachment",
  });

export type ClientMessage = z.infer<typeof clientMessage>;
export type SendMessage = Extract<ClientMessage, { type: "send_message" }>;
export type SearchFilters = NonNullable<Extract<ClientMessage, { type: "search" }>["filters"]>;
