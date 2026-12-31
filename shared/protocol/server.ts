import type { RuntimeHealth } from "../health";
import type { ContextUsage, Message, SearchHit, StreamEvent } from "./messages";
import type { IssueModules, Project } from "./projects";
import type {
  AgentPreset,
  CommandInfo,
  HostConfig,
  HostInfo,
  ModelOption,
  SystemStatus,
} from "./system";
import type { AgentInfo, GitInfo, PrInfo, RunState, Workspace } from "./workspaces";

export type Admission =
  { status: "accepted"; messageId: string } | { status: "rejected"; reason: string };

export type MessageReceipt = {
  type: "message_receipt";
  workspaceId: string;
  clientMessageId: string;
} & Admission;

export type InitMessage = {
  type: "init";
  capabilities?: { messageReceipts?: boolean; viewWorkspace?: boolean };
  buildId?: string;
  health?: RuntimeHealth;
  workspaces: Workspace[];
  projects?: Project[];
  issues?: Record<string, IssueModules>;
  config: {
    presets: AgentPreset[];
    models: ModelOption[];
    commands: CommandInfo[];
    hosts: Record<string, HostConfig>;
    accounts?: string[];
    defaultAccount?: string | null;
    archiveAfterDays?: number;
    voiceEnabled?: boolean;
  };
  hosts?: HostInfo[];
};

export type SystemStatusMessage = { type: "system_status" } & SystemStatus;

export type ProjectMessage =
  | { type: "project_deleted"; projectId: string }
  | { type: "project_issues"; projectId: string; modules: IssueModules }
  | { type: "project_updated"; project: Project };

export type WorkspaceUpdate = { workspaceId: string } & (
  | { type: "workspace_seen" }
  | { type: "workspace_archived"; archivedAt: number }
  | { type: "workspace_unarchived" }
  | { type: "workspace_git_update"; git: GitInfo | null; pr: PrInfo | null }
  | {
      type: "workspace_messages";
      messages: Message[];
      hasMore: boolean;
      before?: number | null;
      resetOlder?: boolean;
    }
  | { type: "agent_added"; agent: AgentInfo }
  | { type: "agent_updated"; agent: AgentInfo }
  | { type: "agent_removed"; agentId: string }
  | { type: "agent_busy"; agentId: string }
  | { type: "agent_idle"; agentId: string }
  | { type: "agent_activity"; agentId: string; activity: string | null }
  | { type: "agent_state"; agentId: string; state: RunState }
  | { type: "agent_context"; agentId: string; context: ContextUsage; messageId?: string }
  | { type: "new_message"; message: Message }
  | { type: "message_removed"; messageId: string }
  | { type: "message_details"; messageId: string; events: StreamEvent[] }
  | { type: "subagent_events"; messageId: string; taskId: string; events: StreamEvent[] }
  | ({ type: "message_done"; messageId: string } & Pick<
      Message,
      "status" | "content" | "events" | "context" | "effort" | "thinking"
    >)
);

export type WorkspaceMessage =
  | WorkspaceUpdate
  | { type: "workspace_created"; workspace: Workspace }
  | { type: "workspace_updated"; workspace: Workspace }
  | { type: "workspace_deleted"; workspaceId: string };

export type ServerMessage =
  | InitMessage
  | SystemStatusMessage
  | ProjectMessage
  | WorkspaceMessage
  | MessageReceipt
  | { type: "stream_event"; workspaceId: string; messageId: string; event: StreamEvent }
  | { type: "hosts_update"; hosts: HostInfo[] }
  | { type: "commands_update"; commands: CommandInfo[] }
  | {
      type: "config_update";
      accounts: string[];
      defaultAccount: string | null;
      voiceEnabled?: boolean;
    }
  | { type: "default_account"; account: string | null }
  | { type: "dirs"; prefix: string; dirs: string[] }
  | { type: "search_results"; query: string; requestId?: number; hits: SearchHit[] }
  | { type: "error"; message: string }
  | { type: "pong" };
