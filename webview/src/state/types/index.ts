import type * as Wire from "../../../../shared/protocol/messages";
import type { Workspace as WireWorkspace } from "../../../../shared/protocol/workspaces";
export type * from "../../../../shared/protocol/projects";
export type * from "../../../../shared/protocol/system";
export type {
  ContextUsage,
  ForwardRef,
  MessageImage,
  MessageOrigin,
  NoticeLevel,
  SearchHit,
  ThinkingStats,
  ToolInput,
} from "../../../../shared/protocol/messages";
export type {
  AgentInfo,
  BackgroundTask,
  GitInfo,
  PrInfo,
  RunState,
} from "../../../../shared/protocol/workspaces";

export interface SubAgentInfo extends Wire.SubAgentInfo {
  events?: StreamEvent[];
  // Client-only, on a card whose transcript was never loaded: nested tasks
  // whose progress entry it gained live (the next one replaces it).
  liveProgress?: string[];
}

export interface StreamEvent extends Wire.StreamEvent {
  subagent?: SubAgentInfo;
}

export interface Message extends Wire.Message {
  events?: StreamEvent[];
  // A thinking block streaming in right now, and when it started (client
  // clock). Client-only: the finished block arrives as a "thinking" event.
  liveThinking?: string;
  liveThinkingSince?: number;
}

export interface Workspace extends WireWorkspace {
  messages: Message[];
  // Client only: bumped each time a client marks the session seen.
  seenTick?: number;
  latestPageTick?: number;
  hasMore?: boolean;
  messagesLoaded?: boolean;
  // An older page has been requested and not yet arrived.
  loadingOlder?: boolean;
}
