import {
  SessionConfig,
  StreamEvent,
  SessionState,
  CommandInfo,
  ContextUsage,
  RunState,
  BackgroundTask,
  ThinkingStats,
} from "../session/claude";
import type { GitInfo, PrInfo } from "../../../shared/protocol/workspaces";
import { HostSessionHandle, HostRegistry } from "../session/host";
import type { RateLimitSnapshot } from "../session/codex-rpc";
import { effortLevelsForModel } from "../config/presets";
import { SlashCommands } from "./commands";
import { historyPage, insertByTime } from "./history-page";
import { agentState, hasWork, held, restoreTurn, SessionLifecycle } from "./lifecycle";
import { recipientMention, withoutMention } from "../../../shared/mention";

export type MessageStatus = "streaming" | "done" | "error" | "queued";
export type MessageKind = "user" | "agent" | "system";

export interface MessageImage {
  name: string;
  url: string;
}

export interface ForwardRef {
  messageId: string;
  fromAgent: string;
  fromAvatar: string;
  preview: string;
}

export interface Message {
  id: string;
  clientMessageId?: string;
  kind: MessageKind;
  agentId: string | null;
  content: string;
  timestamp: number;
  status: MessageStatus;
  events?: StreamEvent[];
  turnId?: string;
  images?: MessageImage[];
  forwardRef?: ForwardRef;
  // Sent by another session rather than typed by the user.
  from?: MessageOrigin;
  // Queued-message bookkeeping: which agent will run it and the fully built
  // prompt to dispatch (kept on the message so queues survive restarts).
  queuedFor?: string;
  queuedPrompt?: string;
  // Handed to the running turn (Codex steer) and not yet read by the model:
  // the queue leaves it alone and it cannot be cancelled. A turn that ends
  // without reading it, or a restart, gives it back to the queue.
  steering?: boolean;
  // Agent replies: reasoning effort the turn ran with, whether it ran in
  // fast mode, and the context occupancy reported when it finished.
  effort?: string;
  fast?: boolean;
  // Agent replies: the model the turn ran on (an agent's model can change).
  model?: string;
  context?: ContextUsage;
  // Thinking tokens and time of the turn (Claude; from the API usage).
  thinking?: ThinkingStats;
  // "summary" when the events carry only chips/counts (history pages); the
  // full events arrive via load_message_details.
  detail?: "summary";
}

export interface AgentInfo {
  id: string;
  name: string;
  model: string;
  avatar: string;
  color: string;
  isDefault: boolean;
  // Named account from config [accounts.*]; undefined = local login.
  account?: string;
}

// Wire form of an agent: info plus transient runtime state.
export interface AgentRuntimeInfo extends AgentInfo {
  busy: boolean;
  state: RunState;
  activity: string | null;
  effort: string | null;
  // The levels /effort takes for its model.
  effortLevels: string[];
  fast: boolean;
  // Codex goal objective in force, if one was set with /goal.
  goal: string | null;
  // Background work the agent is waiting on (see RunState "waiting").
  backgroundTasks: BackgroundTask[];
  // Context occupancy at the end of its last turn, when known.
  context: ContextUsage | null;
  // A scheduled wake-up it is sleeping until.
  wake: { at: number; reason: string } | null;
}

export interface AgentState extends AgentInfo {
  session: SessionState;
  // AgentEntry.delivered, and whether the agent got another message since.
  delivered?: TurnInput & { since?: boolean };
  // A rate-limit pause still to be retried, with the prompt the retry sends.
  pausedUntil?: number;
  lastPrompt?: string;
}

// A workspace in a project: its lead agent's, or a worker session the lead
// started (see project/manager.ts).
export type ProjectRole = "lead" | "worker";

export interface ProjectLink {
  projectId: string;
  role: ProjectRole;
  // A worker kept to its own task: its panel tools reach nothing else of
  // the project.
  isolated?: boolean;
  // A worker that does not report to the lead (one the user made, or one
  // the user switched off): it reads the project, the lead neither hears
  // from it nor sends it work.
  unreported?: boolean;
  // A completed handoff settles this turn only. A later question may still need the user.
  handedOffTurn?: string;
}

// Who sent a message the user did not type: the project's lead, one of its
// worker sessions, another project's lead, or the panel about a worker (its
// workspace and name).
export interface MessageOrigin {
  workspaceId: string;
  name: string;
  role: "lead" | "worker" | "peer" | "panel";
  // The sender's project, for a peer.
  projectId?: string;
}

// How the panel names a message's sender (the client's label matches).
export function originLabel(from: MessageOrigin): string {
  if (from.role === "lead") return "Lead";
  if (from.role === "panel") return `Panel · ${from.name}`;
  return from.role === "peer" ? `${from.name} · lead` : from.name;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  project: string;
  hostId: string;
  cwd: string;
  git: GitInfo | null;
  pr: PrInfo | null;
  agents: AgentRuntimeInfo[];
  messages: Message[];
  createdAt: number;
  lastMessageAt?: number;
  // Set while the workspace is archived (idle past the configured window or
  // archived by hand). Archived workspaces keep their history on disk only.
  archivedAt: number | null;
  projectLink?: ProjectLink;
  // A worker stopped on the user (project/manager.ts awaitsUser); the server
  // adds it to the list it sends.
  awaitsUser?: boolean;
  pendingQuestion?: { text: string; at: number };
  // Messages since any client last showed the session: one count for every
  // device, so a reply read on the phone is read on the desktop too.
  unread: number;
}

export interface WorkspaceState {
  id: string;
  name: string;
  project: string;
  hostId: string;
  cwd: string;
  agents: AgentState[];
  // Absent when the workspace's history is not loaded in memory; the
  // persistence layer then keeps whatever is already on disk.
  messages?: Message[];
  createdAt: number;
  lastActivityAt?: number;
  archivedAt?: number | null;
  projectLink?: ProjectLink;
  unread?: number;
}

interface InputReceipt {
  clientMessageId: string;
  accepted: (messageId: string) => void;
}

export interface AgentEntry {
  info: AgentInfo;
  session: HostSessionHandle;
  handler: (event: StreamEvent) => void;
  currentMsg: Message | null;
  // Last prompt dispatched to the session — the retry unit for rate limits.
  lastPrompt?: string;
  // While set (epoch ms), the queue holds and dequeueNext is a no-op.
  pausedUntil?: number;
  // The pause ends in a retry of lastPrompt (a rate limit), not just in the
  // queue moving on (spaced starts); with no lastPrompt, in a carry-on.
  retryPending?: boolean;
  // Transient "doing X right now" label from the session (see setActivity).
  activity?: string | null;
  runState?: RunState;
  // Context at the end of the last turn (or latest live step); undefined until looked up.
  lastContext?: ContextUsage | null;
  // Live context emitted before the turn's first visible chunk created currentMsg.
  turnContext?: ContextUsage;
  // The message the agent got last, and the last one from another session
  // (the same record while nothing came after it).
  input?: TurnInput;
  delivered?: TurnInput;
  advanceTimer?: NodeJS.Timeout;
  taskChecks?: Map<string, TaskWatchState>;
  taskCheckTimer?: NodeJS.Timeout;
  checkingTaskIds?: Set<string>;
  // Exact task IDs of the last health-check prompt, so rate-limit retry only
  // rechecks those tasks and restart teardown drops the retry cleanly.
  retryTaskIds?: Set<string>;
}

interface TaskWatchState {
  checks: number;
  firstSeenAt: number;
  lastCheckAt: number;
}

// A message an agent got and the turns it drove: their replies (a wake-up's
// included, not a local command's), what cut the latest short, and whether
// its sender has heard what came of it.
export interface TurnInput {
  id: string;
  replies: string[];
  stopped?: "user" | "restart";
  answered?: boolean;
  // Background work or a wake-up was still to come: a crash cuts it off.
  waiting?: boolean;
}

export interface WorkspaceCallbacks {
  restoreForInput?: (workspace: Workspace) => boolean;
  onNewMessage: (wsId: string, msg: Message) => void;
  onStreamEvent: (wsId: string, msg: Message, event: StreamEvent) => void;
  onRetry?: (msg: Message) => void;
  onMessageDone: (
    wsId: string,
    msgId: string,
    status: MessageStatus,
    content: string,
    events?: StreamEvent[],
    patch?: Partial<Pick<Message, "context" | "effort" | "thinking">>,
  ) => void;
  onAgentBusy?: (wsId: string, agentId: string) => void;
  onAgentIdle?: (wsId: string, agentId: string) => void;
  onCommandsChanged?: (wsId: string, commands: CommandInfo[]) => void;
  onRateLimit?: (
    wsId: string,
    agentId: string,
    info: { rateLimitType?: string; resetsAt?: number },
  ) => void;
  onAgentActivity?: (wsId: string, agentId: string, activity: string | null) => void;
  onAgentContext?: (
    wsId: string,
    agentId: string,
    context: ContextUsage,
    messageId?: string,
  ) => void;
  onAgentState?: (wsId: string, agentId: string, state: RunState) => void;
  // Agent attributes changed: persistent ones (effort level...) or, when
  // `transient`, runtime-only ones (background tasks) that need no save.
  onAgentUpdated?: (wsId: string, agent: AgentRuntimeInfo, transient?: boolean) => void;
  // A Codex session's account limits changed (its rate-limit update).
  onCodexQuota?: (limits: RateLimitSnapshot) => void;
  // A message left the list (an empty reply a steered message replaced).
  onMessageRemoved?: (wsId: string, msgId: string) => void;
  // An SDK message the session did not know how to render; logged so a
  // missing rendering is diagnosable instead of silent.
  onUnhandled?: (wsId: string, agentId: string, msg: unknown) => void;
  // Credentials and provider settings a model runs with for an account (a
  // DeepSeek model talks to another endpoint than a Claude one).
  sessionEnv?: (model: string, account?: string) => Record<string, string> | undefined;
  // Backoff schedule (ms) for periodic health checks on background shell/monitor
  // tasks; [] disables. Accepts a getter so config hot-reload takes effect live.
  taskCheckIntervalsMs?: number[] | (() => number[]);
}

// Persisted events from older versions may lack fields the renderer
// indexes (content), and running tasks cannot survive a restart — at any
// nesting depth.
export function normalizeEvents(events: StreamEvent[]): void {
  for (const ev of events) {
    if (typeof ev.content !== "string") ev.content = "";
    const sa = ev.subagent;
    if (!sa) continue;
    if (ev.kind === "subagent_start" && (sa.status === "running" || sa.status == null)) {
      sa.status = "stopped";
    } else if (sa.status === "running") {
      sa.status = "stopped";
    }
    if (sa.events) normalizeEvents(sa.events);
  }
}

// Apply an inner event to a subagent's transcript. Carriers nest: a
// grandchild's event arrives as progress(child, _innerEvent: progress(grand,
// _innerEvent: ev)), so recurse into the nested start's own transcript.
function applyInnerEvent(saEvents: StreamEvent[], innerEvent: StreamEvent): void {
  if (innerEvent.kind === "tool_result" && innerEvent.toolUseId) {
    const i = saEvents.findIndex(
      (e) => e.kind === "tool_use" && e.toolUseId === innerEvent.toolUseId,
    );
    if (i >= 0) {
      saEvents[i].toolResult = innerEvent.content;
      if (innerEvent.isMarkdown) saEvents[i].toolResultIsMarkdown = true;
      if (innerEvent.isError) saEvents[i].toolResultIsError = true;
      if (innerEvent.durationMs != null) saEvents[i].durationMs = innerEvent.durationMs;
      return;
    }
  }
  if (innerEvent.kind === "subagent_progress" && innerEvent.subagent?.taskId) {
    const nid = innerEvent.subagent.taskId;
    const nested = innerEvent.subagent._innerEvent;
    if (nested) {
      const si = saEvents.findIndex(
        (e) => e.kind === "subagent_start" && e.subagent?.taskId === nid,
      );
      if (si >= 0) applyInnerEvent((saEvents[si].subagent!.events ??= []), nested);
      // No start here: the carrier has nowhere to go; drop it.
      return;
    }
    const i = saEvents.findIndex(
      (e) => e.kind === "subagent_progress" && e.subagent?.taskId === nid,
    );
    if (i >= 0) {
      saEvents[i] = innerEvent;
      return;
    }
  }
  if (innerEvent.kind === "subagent_done" && innerEvent.subagent?.taskId) {
    const nid = innerEvent.subagent.taskId;
    const pi = saEvents.findIndex(
      (e) => e.kind === "subagent_progress" && e.subagent?.taskId === nid,
    );
    if (pi >= 0) saEvents.splice(pi, 1);
    const si = saEvents.findIndex((e) => e.kind === "subagent_start" && e.subagent?.taskId === nid);
    if (si >= 0) {
      saEvents[si].subagent!.status = innerEvent.subagent.status;
      saEvents[si].subagent!.summary = innerEvent.subagent.summary;
      saEvents[si].subagent!.usage = innerEvent.subagent.usage;
      saEvents[si].subagent!.durationMs = innerEvent.subagent.durationMs;
    }
  }
  saEvents.push(innerEvent);
}

export class Workspace {
  id: string;
  name: string;
  project: string;
  hostId: string;
  cwd: string;
  agents = new Map<string, AgentEntry>();
  messages: Message[] = [];
  createdAt: number;
  // Timestamp of the newest message; maintained so it survives unloading.
  lastActivityAt: number;
  archivedAt: number | null = null;
  projectLink?: ProjectLink;
  // Messages since a client last showed it (WorkspaceInfo.unread).
  unseen = 0;
  // False once the history has been unloaded (archived workspace). Every
  // path that touches `messages` must call ensureLoaded via the server first.
  messagesLoaded = true;
  // Filled by the server's background git scanner; getInfo must never run
  // git itself (a synchronous call here used to block the whole event loop).
  git: GitInfo | null = null;
  pr: PrInfo | null = null;

  private cb?: WorkspaceCallbacks;
  private hostRegistry: HostRegistry;
  private shutdown?: "restart" | "disposed";
  private readonly commands: SlashCommands;
  private readonly lifecycle: SessionLifecycle;
  private readonly inputs = new Map<string, string>();
  // Share the transcript until the clock jumps back, then index it lazily.
  private timeline: Message[] | undefined = this.messages;
  // Messages changed since the history was last saved; new and dropped
  // ones are found without it (HistoryDb.save).
  private changed = new Set<string>();

  constructor(
    id: string,
    name: string,
    project: string,
    hostId: string,
    cwd: string,
    hostRegistry: HostRegistry,
    cb?: WorkspaceCallbacks,
  ) {
    this.id = id;
    this.name = name;
    this.project = project;
    this.hostId = hostId;
    this.cwd = cwd;
    this.hostRegistry = hostRegistry;
    this.createdAt = Date.now();
    this.lastActivityAt = this.createdAt;
    this.cb = cb;
    this.commands = new SlashCommands(
      (agent) => cb?.onAgentUpdated?.(this.id, this.agentInfo(agent)),
      cb,
    );
    this.lifecycle = new SessionLifecycle(this, (agent, input) => this.openReply(agent, input), cb);
  }

  get isArchived(): boolean {
    return this.archivedAt !== null;
  }

  get isDisposed(): boolean {
    return this.shutdown !== undefined;
  }

  get isIdle(): boolean {
    for (const a of this.agents.values()) {
      if (a.session.isRunning) return false;
      if (agentState(a) === "waiting") return false;
    }
    return !this.messages.some((m) => m.status === "queued" || m.status === "streaming");
  }

  // Nothing will run here until a message arrives: no turn, queued message,
  // background task, scheduled wake-up or rate-limit pause.
  get isQuiet(): boolean {
    if (!this.isIdle) return false;
    const now = Date.now();
    for (const a of this.agents.values()) {
      if (agentState(a) !== "idle" || held(a, now)) return false;
    }
    return true;
  }

  // Per agent, the last message another session sent it and what came of
  // it: the replies of the turns it drove, whether the latest was stopped,
  // and whether the user has written to the agent since.
  lastDelivered(): Array<{
    agentId: string;
    input: Message;
    replies: Message[];
    stopped?: "user" | "restart";
    answered: boolean;
    since: boolean;
  }> {
    const out = [];
    for (const [agentId, a] of this.agents) {
      const d = a.delivered;
      const input = d && this.messages.find((m) => m.id === d.id);
      if (!input) continue;
      const replies = this.messages.filter((m) => d.replies.includes(m.id));
      out.push({
        agentId,
        input,
        replies,
        stopped: d.stopped,
        answered: !!d.answered,
        since: a.input !== d,
      });
    }
    return out;
  }

  // Per agent, the last message it got, the replies of the turns it drove
  // and what cut the latest short. A restart keeps that record only for a
  // message from another session; for the user's the messages stand in: the
  // last one not a slash command (the panel may have answered it itself)
  // and the replies up to the next.
  lastTurns(): Array<{
    agentId: string;
    input: Message;
    replies: Message[];
    stopped?: "user" | "restart";
  }> {
    const out = [];
    for (const [agentId, a] of this.agents) {
      const t = a.input;
      if (t) {
        const input = this.messages.find((m) => m.id === t.id);
        if (!input) continue;
        const replies = this.messages.filter((m) => t.replies.includes(m.id));
        out.push({ agentId, input, replies, stopped: t.stopped });
        continue;
      }
      const typed = (m: Message) =>
        m.kind === "user" && m.status !== "queued" && !m.content.trimStart().startsWith("/");
      let i = this.messages.length - 1;
      while (i >= 0 && !typed(this.messages[i])) i--;
      if (i < 0) continue;
      let next = i + 1;
      while (next < this.messages.length && this.messages[next].kind !== "user") next++;
      const replies = this.messages.slice(i + 1, next).filter((m) => m.agentId === agentId);
      out.push({ agentId, input: this.messages[i], replies });
    }
    return out;
  }

  // Archived: no retry is left to run, and nobody waits on a word from it.
  settleForArchive(): void {
    for (const a of this.agents.values()) {
      this.lifecycle.dropRetry(a);
      if (a.delivered) a.delivered.answered = true;
    }
  }

  // The session no longer reports to the lead: a rate-limit retry of what
  // the lead sent is not run.
  dropLeadRetries(): void {
    for (const a of this.agents.values()) {
      const from = this.messages.find((m) => m.id === a.input?.id)?.from?.role;
      if (from !== "lead" && from !== "panel") continue;
      this.lifecycle.dropRetry(a);
      this.lifecycle.forgetPrompt(a);
    }
  }

  // Its sender has heard what came of a delivered message.
  markAnswered(messageId: string): void {
    for (const a of this.agents.values()) {
      if (a.delivered?.id === messageId) a.delivered.answered = true;
    }
  }

  takeChanged(): Set<string> {
    const changed = this.changed;
    this.changed = new Set();
    return changed;
  }

  hasChanges(): boolean {
    return this.changed.size > 0;
  }

  touch(ids: Iterable<string>): void {
    for (const id of ids) this.changed.add(id);
  }

  // Every change a client is told about is one to save.
  private streamed(msg: Message, event: StreamEvent): void {
    this.changed.add(msg.id);
    if (event.kind === "retry") this.cb?.onRetry?.(msg);
    this.cb?.onStreamEvent(this.id, msg, event);
  }

  private finished(
    id: string,
    status: MessageStatus,
    content: string,
    events?: StreamEvent[],
    patch?: Partial<Pick<Message, "context" | "effort" | "thinking">>,
  ): void {
    this.changed.add(id);
    this.cb?.onMessageDone(this.id, id, status, content, events, patch);
  }

  findInput(clientMessageId: string): string | undefined {
    return this.inputs.get(clientMessageId);
  }

  historyPage(before: number, limit: number) {
    this.timeline ??= this.messages.slice().sort((a, b) => a.timestamp - b.timestamp);
    const page = historyPage(this.timeline, before, limit);
    // After a clock rollback the newest page can overlap a client's cache
    // even though unseen messages were inserted before that page.
    return before === Infinity && page.hasMore && this.timeline !== this.messages
      ? { ...page, resetOlder: true }
      : page;
  }

  private indexMessage(msg: Message, messages: Message[], index: number): void {
    if (this.timeline && this.timeline !== messages) {
      insertByTime(this.timeline, msg);
    } else if (this.timeline && index && messages[index - 1].timestamp > msg.timestamp) {
      this.timeline = undefined;
    }
    if (msg.kind === "user" && !msg.from && msg.clientMessageId !== undefined) {
      this.inputs.set(msg.clientMessageId, msg.id);
    }
  }

  private removeMessage(index: number): void {
    const [msg] = this.messages.splice(index, 1);
    if (msg.clientMessageId !== undefined) this.inputs.delete(msg.clientMessageId);
    if (this.timeline && this.timeline !== this.messages) {
      this.timeline.splice(this.timeline.indexOf(msg), 1);
    }
  }

  private pushMessage(msg: Message, receipt?: InputReceipt): void {
    if (receipt) msg.clientMessageId = receipt.clientMessageId;
    this.indexMessage(msg, this.messages, this.messages.length);
    this.messages.push(msg);
    if (msg.timestamp > this.lastActivityAt) this.lastActivityAt = msg.timestamp;
    this.unseen++;
    this.cb?.onNewMessage(this.id, msg);
    receipt?.accepted(msg.id);
  }

  // Drop the history from memory (it stays on disk). Only meaningful for an
  // idle workspace; the server persists before calling this.
  unloadMessages(): void {
    this.messages = [];
    this.inputs.clear();
    this.timeline = this.messages;
    this.messagesLoaded = false;
    for (const entry of this.agents.values()) entry.currentMsg = null;
  }

  setMessages(messages: Message[]): void {
    this.inputs.clear();
    this.timeline = messages;
    let kept = 0;
    for (const m of messages) {
      if (!this.messagesLoaded) {
        if (m.status === "queued" && m.queuedFor && !this.agents.has(m.queuedFor)) {
          this.changed.add(m.id);
          continue;
        }
        m.kind ??= m.agentId === null ? "user" : "agent";
        if (m.steering) {
          delete m.steering;
          this.changed.add(m.id);
        }
        if (m.status === "streaming") {
          m.status = "done";
          m.content = withInterrupted(m.content);
          this.changed.add(m.id);
          for (const { delivered } of this.agents.values()) {
            if (delivered && delivered.replies.at(-1) === m.id) delivered.stopped = "restart";
          }
        }
      }
      if (m.events) normalizeEvents(m.events);
      this.indexMessage(m, messages, kept);
      messages[kept++] = m;
    }
    messages.length = kept;
    this.messages = messages;
    this.messagesLoaded = true;
    const last = messages[messages.length - 1];
    if (last && last.timestamp > this.lastActivityAt) this.lastActivityAt = last.timestamp;
  }

  private pushSystemMessage(content: string): void {
    const msg: Message = {
      id: genId("msg"),
      kind: "system",
      agentId: null,
      content,
      timestamp: Date.now(),
      status: "done",
    };
    this.pushMessage(msg);
  }

  private makeAgentMsg(agentId: string): Message {
    const session = this.agents.get(agentId)?.session;
    const config = session?.nextTurnOptions ?? session?.getState().config;
    const effort = config?.effort ?? session?.effectiveEffort ?? undefined;
    const model = config?.model ?? this.agents.get(agentId)?.info.model;
    return {
      id: genId("msg"),
      kind: "agent",
      agentId,
      content: "",
      timestamp: Date.now(),
      status: "streaming",
      events: [],
      turnId: genId("turn"),
      ...(effort && { effort }),
      ...(config?.fast && { fast: true }),
      ...(model && { model }),
    };
  }

  // A reply no result will finish: done as it stands, and clients told.
  private settle(msg: Message): void {
    if (msg.status !== "streaming") return;
    msg.status = "done";
    this.finished(msg.id, "done", msg.content, msg.events);
  }

  // Every reply of the agent left streaming that no running turn will finish.
  private settleStale(entry: AgentEntry): void {
    const live = entry.session.isRunning ? entry.currentMsg : null;
    for (const m of this.messages) if (m.agentId === entry.info.id && m !== live) this.settle(m);
    if (entry.currentMsg && !live) {
      entry.currentMsg = null;
      this.cb?.onAgentIdle?.(this.id, entry.info.id);
    }
  }

  private ensureAgentMsg(entry: AgentEntry): Message {
    if (!entry.currentMsg) {
      this.lifecycle.forgetPrompt(entry);
      entry.currentMsg = this.makeAgentMsg(entry.info.id);
      if (entry.turnContext) {
        entry.currentMsg.context = entry.turnContext;
        entry.turnContext = undefined;
      }
      entry.input?.replies.push(entry.currentMsg.id);
      this.pushMessage(entry.currentMsg);
    }
    return entry.currentMsg;
  }

  // Process subagent progress/done on a specific message (may differ from currentMsg
  // when events arrive after the originating message was finalized by a result event).
  private handleSubagentOnMsg(msg: Message, event: StreamEvent): void {
    if (!msg.events) msg.events = [];
    const taskId = event.subagent?.taskId;

    if (event.kind === "subagent_progress") {
      const innerEvent = event.subagent?._innerEvent;
      const startIdx = msg.events.findIndex(
        (e) => e.kind === "subagent_start" && e.subagent?.taskId === taskId,
      );

      if (innerEvent && startIdx >= 0) {
        const saEvents = (msg.events[startIdx].subagent!.events ??= []);
        applyInnerEvent(saEvents, innerEvent);
        this.streamed(msg, event);
        return;
      }
      if (innerEvent) {
        // A carrier for a task whose start this message does not hold: not
        // renderable on its own, and pushing it made a phantom, permanently
        // running card. Drop it.
        return;
      }

      if (startIdx >= 0) event.contentOffset = msg.events[startIdx].contentOffset;
      const prev = msg.events.findIndex(
        (e) => e.kind === "subagent_progress" && e.subagent?.taskId === taskId,
      );
      if (prev >= 0) msg.events[prev] = event;
      else msg.events.push(event);
    } else if (event.kind === "subagent_done") {
      const startIdx = msg.events.findIndex(
        (e) => e.kind === "subagent_start" && e.subagent?.taskId === taskId,
      );
      if (startIdx >= 0) {
        event.contentOffset = msg.events[startIdx].contentOffset;
        msg.events[startIdx].subagent!.status = event.subagent?.status;
        msg.events[startIdx].subagent!.summary = event.subagent?.summary;
        msg.events[startIdx].subagent!.usage = event.subagent?.usage;
        // As the client merges it: an end without a time keeps the card's.
        if (event.subagent?.durationMs != null) {
          msg.events[startIdx].subagent!.durationMs = event.subagent.durationMs;
        }
      }
      const progIdx = msg.events.findIndex(
        (e) => e.kind === "subagent_progress" && e.subagent?.taskId === taskId,
      );
      if (progIdx >= 0) msg.events.splice(progIdx, 1);
      msg.events.push(event);
    }
    this.streamed(msg, event);
  }

  // Subagent events can arrive after the message containing subagent_start is
  // finalized. Search backwards to find the message that owns this subagent.
  private findToolUseOwner(toolUseId: string): Message | null {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.events?.some((e) => e.kind === "tool_use" && e.toolUseId === toolUseId)) return m;
    }
    return null;
  }

  private findSubagentOwner(taskId: string): Message | null {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.events?.some((e) => e.kind === "subagent_start" && e.subagent?.taskId === taskId)) {
        return m;
      }
    }
    return null;
  }

  private endReply(entry: AgentEntry, outcome: "result" | "error"): void {
    this.lifecycle.ended(entry, outcome);
    entry.currentMsg = null;
    entry.turnContext = undefined;
    this.cb?.onAgentIdle?.(this.id, entry.info.id);
  }

  private createEventHandler(agentId: string): (event: StreamEvent) => void {
    return (event: StreamEvent) => {
      const entry = this.agents.get(agentId);
      if (!entry) return;

      // Route subagent events to the message containing their subagent_start,
      // even if that message was already finalized. This prevents orphaned
      // subagent entries from appearing in a new message bubble.
      if (event.kind === "subagent_progress" || event.kind === "subagent_done") {
        const taskId = event.subagent?.taskId;
        if (taskId) {
          const ownerMsg = this.findSubagentOwner(taskId);
          if (ownerMsg && ownerMsg !== entry.currentMsg) {
            this.handleSubagentOnMsg(ownerMsg, event);
            return;
          }
        }
      }

      // Nothing in flight: a late tool result belongs to the call that
      // made it, and a banner (CLI notice, post-turn compaction, hook
      // failure) is a system line — opening an agent bubble for either left
      // a "streaming" message nothing would ever finish.
      if (!entry.currentMsg && !entry.session.isRunning) {
        if (event.kind === "tool_result" && event.toolUseId) {
          const owner = this.findToolUseOwner(event.toolUseId);
          if (owner) {
            const call = owner.events!.find(
              (e) => e.kind === "tool_use" && e.toolUseId === event.toolUseId,
            )!;
            call.toolResult = event.content;
            if (event.isMarkdown) call.toolResultIsMarkdown = true;
            if (event.isError) call.toolResultIsError = true;
            if (event.durationMs != null) call.durationMs = event.durationMs;
            this.streamed(owner, event);
            this.finished(owner.id, owner.status, owner.content, owner.events);
            return;
          }
          return;
        }
        if (event.kind === "notice" || event.kind === "compact" || event.kind === "retry") {
          this.pushSystemMessage(event.content);
          return;
        }
        // A card update whose card is in no loaded message (see above).
        if (event.kind === "subagent_progress" || event.kind === "subagent_done") return;
        // A task no turn of ours started: its card gets a reply of its own,
        // finished at once; its updates find it like any finished card's.
        if (event.kind === "subagent_start") {
          const msg = this.makeAgentMsg(agentId);
          this.pushMessage(msg);
          event.contentOffset = 0;
          msg.events!.push(event);
          this.streamed(msg, event);
          this.settle(msg);
          return;
        }
      }

      if (
        !entry.currentMsg &&
        event.kind !== "result" &&
        event.kind !== "error" &&
        event.kind !== "compact"
      ) {
        this.cb?.onAgentBusy?.(this.id, agentId);
      }

      if (event.kind === "text_delta") {
        const msg = this.ensureAgentMsg(entry);
        msg.content += event.content;
        this.streamed(msg, event);
      } else if (event.kind === "thinking_delta") {
        // Live only: relayed so the client can show thinking as it streams;
        // the finished block arrives as a "thinking" event and is what stays.
        const msg = this.ensureAgentMsg(entry);
        this.streamed(msg, event);
      } else if (event.kind === "thinking_tokens") {
        const msg = this.ensureAgentMsg(entry);
        const block = lastThinking(msg.events!);
        if (block && block.tokens == null) block.tokens = event.tokens;
        this.streamed(msg, event);
      } else if (event.kind === "text") {
        // text comes via text_delta streaming; finalized text event is redundant
      } else if (event.kind === "result") {
        if (entry.currentMsg) {
          // The retry succeeded; "API retry 2/10 in 5s" is no longer true.
          if (entry.currentMsg.events?.some((e) => e.kind === "retry")) {
            entry.currentMsg.events = entry.currentMsg.events.filter((e) => e.kind !== "retry");
          }
          // Defense in depth: a turn that ends with neither text nor any
          // visible event is a failure (CLI crash, network drop, spawn
          // problem) — render a diagnostic instead of a silent empty bubble.
          if (event.interrupted) {
            if (entry.input) entry.input.stopped = "user";
            entry.currentMsg.content = withInterrupted(entry.currentMsg.content);
          } else if (!entry.currentMsg.content.trim() && !(entry.currentMsg.events ?? []).length) {
            entry.currentMsg.content =
              "*(no output — the session ended without producing anything; check network/credentials or server logs)*";
          }
          entry.currentMsg.status = "done";
          const finalContext = event.context ?? entry.currentMsg.context;
          if (event.context) {
            const changed =
              !entry.lastContext ||
              entry.lastContext.tokens !== event.context.tokens ||
              entry.lastContext.window !== event.context.window;
            entry.currentMsg.context = event.context;
            entry.lastContext = event.context;
            if (changed) this.cb?.onAgentUpdated?.(this.id, this.agentInfo(entry), true);
          }
          if (event.effort) entry.currentMsg.effort = event.effort;
          if (event.thinking) entry.currentMsg.thinking = event.thinking;
          const patch = {
            ...(finalContext && { context: finalContext }),
            ...(event.effort && { effort: event.effort }),
            ...(event.thinking && { thinking: event.thinking }),
          };
          this.finished(
            entry.currentMsg.id,
            "done",
            entry.currentMsg.content,
            entry.currentMsg.events,
            Object.keys(patch).length ? patch : undefined,
          );
        }
        this.endReply(entry, "result");
      } else if (event.kind === "error") {
        // The error is an event (rendered as a red banner where it
        // happened); appending it to the text as well showed it twice.
        const msg = this.ensureAgentMsg(entry);
        msg.status = "error";
        event.contentOffset = msg.content.length;
        msg.events!.push(event);
        this.streamed(msg, event);
        this.finished(
          msg.id,
          "error",
          msg.content,
          msg.events,
          msg.context ? { context: msg.context } : undefined,
        );
        this.endReply(entry, "error");
      } else if (event.kind === "subagent_progress" || event.kind === "subagent_done") {
        const msg = this.ensureAgentMsg(entry);
        this.handleSubagentOnMsg(msg, event);
      } else if (event.kind === "retry") {
        // One retry banner per turn, updated in place.
        const msg = this.ensureAgentMsg(entry);
        const prev = msg.events!.findIndex((e) => e.kind === "retry");
        if (prev >= 0) {
          event.contentOffset = msg.events![prev].contentOffset;
          msg.events![prev] = event;
        } else {
          event.contentOffset = msg.content.length;
          msg.events!.push(event);
        }
        this.streamed(msg, event);
      } else if (event.kind === "tool_result" && event.toolUseId) {
        const msg = this.ensureAgentMsg(entry);
        const matchIdx = msg.events!.findIndex(
          (e) => e.kind === "tool_use" && e.toolUseId === event.toolUseId,
        );
        // A call an earlier reply of the turn made (a steered message
        // started a new one while it ran).
        const owner = matchIdx < 0 ? this.findToolUseOwner(event.toolUseId) : null;
        if (owner && owner !== msg) {
          const call = owner.events!.find(
            (e) => e.kind === "tool_use" && e.toolUseId === event.toolUseId,
          )!;
          call.toolResult = event.content;
          if (event.isMarkdown) call.toolResultIsMarkdown = true;
          if (event.isError) call.toolResultIsError = true;
          if (event.durationMs != null) call.durationMs = event.durationMs;
          this.streamed(owner, event);
          this.finished(owner.id, owner.status, owner.content, owner.events);
          return;
        }
        if (matchIdx >= 0) {
          msg.events![matchIdx].toolResult = event.content;
          if (event.isMarkdown) msg.events![matchIdx].toolResultIsMarkdown = true;
          if (event.isError) msg.events![matchIdx].toolResultIsError = true;
          if (event.durationMs != null) msg.events![matchIdx].durationMs = event.durationMs;
        } else {
          event.contentOffset = msg.content.length;
          msg.events!.push(event);
        }
        this.streamed(msg, event);
      } else {
        const msg = this.ensureAgentMsg(entry);
        event.contentOffset = msg.content.length;
        msg.events!.push(event);
        this.streamed(msg, event);
      }
    };
  }

  addAgent(
    name: string,
    model: string,
    avatar: string,
    color: string,
    config: Partial<SessionConfig>,
    account?: string,
  ): AgentInfo {
    const host = this.hostRegistry.get(this.hostId);
    if (!host) throw new Error(`Host not found: ${this.hostId}`);
    if (!host.connected) throw new Error(`Host not connected: ${this.hostId}`);

    const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const isDefault = this.agents.size === 0;

    const info: AgentInfo = { id, name, model, avatar, color, isDefault, account };
    const session = host.createSession(id, { cwd: this.cwd, model, ...config });
    const handler = this.attachSession(id, session);

    this.agents.set(id, { info, session, handler, currentMsg: null });
    this.pushSystemMessage(`${avatar} **${name}** joined the team`);
    return info;
  }

  private attachSession(agentId: string, session: HostSessionHandle): (e: StreamEvent) => void {
    const handler = this.createEventHandler(agentId);
    session.on("event", handler);
    session.on("commands", (cmds: CommandInfo[]) => {
      this.cb?.onCommandsChanged?.(this.id, cmds);
    });
    session.on("rateLimit", (info: { rateLimitType?: string; resetsAt?: number }) => {
      this.cb?.onRateLimit?.(this.id, agentId, info);
    });
    session.on("steered", (inputId: string) => this.steered(agentId, inputId));
    session.on("unread", (ids: string[]) => this.unread(ids));
    session.on("quota", (limits: RateLimitSnapshot) => this.cb?.onCodexQuota?.(limits));
    const backgroundChanged = () => {
      const entry = this.agents.get(agentId);
      if (!entry) return;
      this.cb?.onAgentUpdated?.(this.id, this.agentInfo(entry), true);
      this.lifecycle.watch(entry);
    };
    session.on("backgroundTasks", backgroundChanged);
    session.on("wake", backgroundChanged);
    session.on("wakeDue", () => this.dequeueNext(agentId));
    session.on("runState", (state: RunState) => {
      const entry = this.agents.get(agentId);
      if (!entry) return;
      this.lifecycle.stateChanged(entry, state);
      this.cb?.onAgentState?.(this.id, agentId, state);
      // The pending wake-up (and its time) comes and goes with the state.
      this.cb?.onAgentUpdated?.(this.id, this.agentInfo(entry), true);
    });
    session.on("activity", (activity: string | null) => {
      const entry = this.agents.get(agentId);
      if (entry) entry.activity = activity;
      this.cb?.onAgentActivity?.(this.id, agentId, activity);
    });
    session.on("context", (context: ContextUsage) => {
      const entry = this.agents.get(agentId);
      if (!entry) return;
      const msg = entry.currentMsg;
      if (!msg && entry.session.isRunning) {
        entry.turnContext = context;
      }
      const prev = entry.lastContext;
      const agentChanged =
        !prev || prev.tokens !== context.tokens || prev.window !== context.window;
      const msgChanged =
        msg != null &&
        (msg.context?.tokens !== context.tokens || msg.context?.window !== context.window);
      if (!agentChanged && !msgChanged) return;
      entry.lastContext = context;
      if (msg) {
        msg.context = context;
        this.changed.add(msg.id);
      }
      this.cb?.onAgentContext?.(this.id, agentId, context, msg?.id);
    });
    session.on("unhandled", (msg: unknown) => {
      this.cb?.onUnhandled?.(this.id, agentId, msg);
    });
    return handler;
  }

  // Returns the ids of the agent's queued messages, which are dropped with
  // it; null if there is no such agent.
  removeAgent(agentId: string): string[] | null {
    const entry = this.agents.get(agentId);
    if (!entry) return null;

    this.releaseSession(agentId, entry);
    this.finalizeAbort(entry);
    this.agents.delete(agentId);

    if (entry.info.isDefault && this.agents.size > 0) {
      const first = this.agents.values().next().value!;
      first.info.isDefault = true;
    }
    // What another session sent waits for the agent that takes over; the
    // sender was told it was queued and expects an answer.
    const heir = this.resolveAgent();
    const dropped: string[] = [];
    let transferred = false;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.status !== "queued" || m.queuedFor !== agentId) continue;
      if (!heir || !m.from) {
        dropped.push(m.id);
        this.removeMessage(i);
      } else {
        m.queuedFor = heir.info.id;
        delete m.steering;
        this.changed.add(m.id);
        transferred = true;
      }
    }
    if (heir && transferred) this.lifecycle.schedule(heir, "queue");

    this.pushSystemMessage(`${entry.info.avatar} **${entry.info.name}** left the team`);
    return dropped.reverse();
  }

  // Stopped first, detached after: stopping closes the agent's open cards
  // through its own events.
  private releaseSession(agentId: string, entry: AgentEntry): void {
    const host = this.hostRegistry.get(this.hostId);
    if (host) host.destroySession(agentId);
    else entry.session.abort();
    entry.session.removeAllListeners();
    this.lifecycle.stop(entry, "release");
  }

  // The workspace is being deleted: stop every session and let the host
  // forget it, without starting anything still queued.
  dispose(): void {
    this.shutdown = "disposed";
    for (const [agentId, entry] of this.agents) this.releaseSession(agentId, entry);
    this.agents.clear();
  }

  resolveAgent(target?: string): AgentEntry | null {
    if (target) {
      for (const entry of this.agents.values()) {
        if (entry.info.id === target || entry.info.name === target) {
          return entry;
        }
      }
      return null;
    }
    for (const entry of this.agents.values()) {
      if (entry.info.isDefault) return entry;
    }
    const first = this.agents.values().next();
    return first.done ? null : first.value;
  }

  private restoreForInput(): void {
    if (this.isArchived && !this.cb?.restoreForInput?.(this)) {
      throw new Error("Workspace history unavailable");
    }
  }

  async sendMessage(
    content: string,
    target?: string,
    images?: Array<{ name: string; url: string; path: string }>,
    quote?: { messageId: string; agentId: string | null; content: string },
    receipt?: InputReceipt,
  ): Promise<void> {
    if (receipt) {
      const previous = this.findInput(receipt.clientMessageId);
      if (previous !== undefined) {
        receipt.accepted(previous);
        return;
      }
    }
    const mention = recipientMention(content, (token) => this.resolveAgent(token));
    const agent = target || !mention ? this.resolveAgent(target) : mention.agent;
    if (!agent) {
      const name = target || mention?.token;
      throw new Error(name ? `Agent not found: ${name}` : "No default agent");
    }
    this.restoreForInput();
    let cleanContent = mention?.agent === agent ? withoutMention(content, mention) : content;

    // Admit prompts synchronously so a following forward cannot overtake this input.
    const outcome = this.commands.handle(cleanContent.trim(), agent);
    if (typeof outcome === "string" || typeof outcome === "function") {
      const userMsg: Message = {
        id: genId("msg"),
        kind: "user",
        agentId: null,
        content,
        timestamp: Date.now(),
        status: "done",
      };
      this.pushMessage(userMsg, receipt);

      const cmdResult = typeof outcome === "string" ? outcome : await outcome();
      const agentMsg = this.makeAgentMsg(agent.info.id);
      agentMsg.content = cmdResult;
      agentMsg.status = "done";
      this.pushMessage(agentMsg);
      this.finished(agentMsg.id, "done", cmdResult);
      return;
    }
    if (outcome) cleanContent = outcome.forward;

    const msgImages = images?.map(({ name, url }) => ({ name, url }));

    let forwardRef: ForwardRef | undefined;
    if (quote) {
      const author = this.authorOf(
        this.messages.find((m) => m.id === quote.messageId) ?? { agentId: quote.agentId },
      );
      const preview = quote.content.slice(0, 120) + (quote.content.length > 120 ? "..." : "");
      forwardRef = {
        messageId: quote.messageId,
        fromAgent: author.name,
        fromAvatar: author.avatar,
        preview,
      };
    }

    let prompt = cleanContent;
    if (quote) {
      const quotedFrom = forwardRef?.fromAgent ?? "Unknown";
      prompt = `[Quoted from ${quotedFrom}]:\n${quote.content}\n\n${prompt}`;
    }
    if (images?.length) {
      const refs = images.map((img) => img.path).join("\n");
      prompt = `[User attached image(s). Use the Read tool to view:\n${refs}]\n\n${prompt || "Please look at the attached image(s)."}`;
    }

    return this.postInput(
      agent,
      prompt,
      { content, images: msgImages?.length ? msgImages : undefined, forwardRef },
      receipt,
    ).pending;
  }

  private postInput(
    agent: AgentEntry,
    prompt: string,
    input: Pick<Message, "content" | "images" | "forwardRef" | "from">,
    receipt?: InputReceipt,
    allowSteer = true,
  ): { status: "sent" | "queued" | "steered"; pending?: Promise<void> } {
    const route = this.lifecycle.admit(agent, !input.from, allowSteer);
    const queued = route !== "send";
    const msg: Message = {
      id: genId("msg"),
      kind: "user",
      agentId: null,
      ...input,
      timestamp: Date.now(),
      status: queued ? "queued" : "done",
      ...(queued && { queuedFor: agent.info.id, queuedPrompt: prompt }),
      ...(route === "steer" && { steering: true }),
    };
    this.pushMessage(msg, receipt);
    if (route === "send") {
      return {
        status: "sent",
        pending: this.lifecycle.start(agent, { kind: "input", prompt, message: msg }),
      };
    }
    if (route === "steer") return { status: "steered", pending: this.steer(agent, msg) };
    if (route === "retry") this.retryLast(agent.info.id);
    else if (route === "resume") this.dequeueNext(agent.info.id);
    else this.lifecycle.watch(agent);
    return { status: "queued" };
  }

  // A message handed to the running turn stays queued until the model reads
  // it (steered); not taken, it waits like any other.
  private async steer(agent: AgentEntry, msg: Message): Promise<void> {
    const taken = await agent.session.steer!(msg.queuedPrompt ?? msg.content, msg.id).catch(
      () => false,
    );
    // Given back meanwhile (unread) when the turn ended under the request.
    if (taken || !msg.steering) return;
    this.unread([msg.id]);
    this.dequeueNext(agent.info.id);
  }

  private promote(msg: Message): void {
    delete msg.steering;
    delete msg.queuedFor;
    delete msg.queuedPrompt;
    msg.status = "done";
    this.finished(msg.id, "done", msg.content);
  }

  // The model read a steered message: what follows answers it, as a reply
  // of its own under it.
  private steered(agentId: string, inputId: string): void {
    const entry = this.agents.get(agentId);
    const msg = this.messages.find((m) => m.id === inputId);
    if (!entry || !msg?.steering || msg.queuedFor !== agentId) return;
    this.promote(msg);
    const current = entry.currentMsg;
    if (current && !current.content.trim() && !current.events?.length) {
      // Read with the prompt, before any output: the empty reply goes.
      this.removeMessage(this.messages.indexOf(current));
      if (entry.input) entry.input.replies = entry.input.replies.filter((id) => id !== current.id);
      this.cb?.onMessageRemoved?.(this.id, current.id);
      entry.currentMsg = null;
    }
    // The model has seen every prompt so far: a usage limit from here on
    // is retried by carrying on, not by sending one of them again.
    this.lifecycle.forgetPrompt(entry);
    this.openReply(entry, msg, true);
  }

  // Steered messages a turn ended without reading: the queue's again, and
  // it runs them next; the lead's, once the session no longer reports to
  // it, are dropped.
  private unread(ids: string[]): void {
    const back = this.messages.filter((m) => m.steering && ids.includes(m.id));
    for (const m of back) {
      delete m.steering;
      if (this.projectLink?.unreported && (m.from?.role === "lead" || m.from?.role === "panel")) {
        this.removeMessage(this.messages.indexOf(m));
        this.cb?.onMessageRemoved?.(this.id, m.id);
      } else {
        this.finished(m.id, "queued", m.content);
      }
    }
  }

  // Who wrote a message, for quotes and forwards.
  private authorOf(msg: Pick<Message, "agentId" | "from">): { name: string; avatar: string } {
    const agent = msg.agentId ? this.agents.get(msg.agentId) : undefined;
    if (agent) return { name: agent.info.name, avatar: agent.info.avatar };
    if (msg.from) return { name: originLabel(msg.from), avatar: "◆" };
    return { name: "User", avatar: "👤" };
  }

  // A message from another session, to the default agent: the panel shows
  // `text` with its sender, the model reads `prompt`. It waits in the queue
  // behind a running turn, earlier queued messages or a rate-limit pause,
  // unless it can be steered into the running turn.
  deliver(text: string, from: MessageOrigin, prompt: string): "sent" | "queued" | "steered" {
    const agent = this.resolveAgent();
    if (!agent) throw new Error(`"${this.name}" has no agent to take the message`);
    return this.postInput(agent, prompt, { content: text, from }).status;
  }

  private openReply(agent: AgentEntry, input?: Message, steered = false): void {
    if (input?.status === "queued") this.promote(input);
    if (input) {
      agent.input = { id: input.id, replies: [] };
      if (input.from) agent.delivered = agent.input;
    }
    if (!steered) this.cb?.onAgentBusy?.(this.id, agent.info.id);

    if (agent.currentMsg) this.settle(agent.currentMsg);
    agent.currentMsg = this.makeAgentMsg(agent.info.id);
    agent.input?.replies.push(agent.currentMsg.id);
    this.pushMessage(agent.currentMsg);
  }

  // Runs whenever an agent becomes idle: promote the oldest queued message
  // for that agent and dispatch its stored prompt.
  dequeueNext(agentId: string): void {
    this.lifecycle.advance(agentId, "queue");
  }

  hasQueuedMessage(agentId: string): boolean {
    return !!this.lifecycle.queued(agentId);
  }

  refreshTaskWatchdogs(): void {
    for (const entry of this.agents.values()) this.lifecycle.watch(entry);
  }

  // Hold an agent's queue until `until`; with `retry`, a rate-limit backoff
  // that only retryLast ends.
  pauseAgent(agentId: string, until: number, retry = false): void {
    this.lifecycle.pause(agentId, until, retry);
  }

  // A spacing pause is over: lift it and move the queue. Its timer can fire
  // a millisecond before Date.now() reaches the end of the pause.
  endPause(agentId: string): void {
    this.lifecycle.endPause(agentId);
  }

  // Rate-limit recovery, if a retry is still pending (a stop or an archive
  // drops it): re-dispatch the last prompt, or tell the agent to carry on
  // when the turn cut was one the CLI started. A turn running now keeps it
  // pending; it goes when that turn ends.
  retryLast(agentId: string): boolean {
    return this.lifecycle.advance(agentId, "retry");
  }

  postSystemMessage(content: string): void {
    this.pushSystemMessage(content);
  }

  // Remove a still-queued message. Returns false if it no longer exists or
  // already started running.
  // A steered one is the running turn's already: only a stop that ends the
  // turn with it (`evenSteered`) takes it back.
  cancelQueued(messageId: string, evenSteered = false): boolean {
    const idx = this.messages.findIndex(
      (m) => m.id === messageId && m.status === "queued" && (evenSteered || !m.steering),
    );
    if (idx < 0) return false;
    const targetAgent = this.messages[idx].queuedFor;
    this.removeMessage(idx);
    const entry = targetAgent && this.agents.get(targetAgent);
    if (entry) this.lifecycle.watch(entry);
    return true;
  }

  async forwardMessage(messageId: string, targetAgentId: string): Promise<void> {
    const original = this.messages.find((m) => m.id === messageId);
    if (!original || !original.content) throw new Error("Message not found");

    const author = this.authorOf(original);

    const agent = this.resolveAgent(targetAgentId);
    if (!agent) throw new Error("Target agent not found");
    this.restoreForInput();

    const preview = original.content.slice(0, 120) + (original.content.length > 120 ? "..." : "");
    const forwardRef: ForwardRef = {
      messageId,
      fromAgent: author.name,
      fromAvatar: author.avatar,
      preview,
    };

    const prompt = `[Forwarded message from ${author.name}]:\n\n${original.content}`;
    const { pending } = this.postInput(
      agent,
      prompt,
      { content: "", forwardRef },
      undefined,
      false,
    );
    if (pending) await pending;
  }

  cancelSubagent(agentId: string, taskId: string): void {
    const entry = this.agents.get(agentId);
    if (!entry) throw new Error(`Agent not found: ${agentId}`);
    if (!entry.session.stopTask) throw new Error("This backend does not support stopping tasks");
    entry.session.stopTask(taskId).catch((err) => {
      console.error("[cancelSubagent]", err);
    });
  }

  abortAgent(agentId: string): void {
    const entry = this.agents.get(agentId);
    if (entry) this.abort(entry, "user");
  }

  abortAll(by: "user" | "restart" = "user"): void {
    // A restart is shutting this instance down: nothing queued may start after.
    if (by === "restart") this.shutdown ??= "restart";
    for (const entry of this.agents.values()) this.abort(entry, by);
  }

  cancelRestart(): void {
    if (this.shutdown === "restart") this.shutdown = undefined;
  }

  private abort(entry: AgentEntry, by: "user" | "restart"): void {
    const busy = hasWork(entry);
    entry.session.abort(by);
    this.lifecycle.stop(entry, by);
    if (busy && entry.input) entry.input.stopped = by;
    this.finalizeAbort(entry);
  }

  // Stop the running turns and nothing else: background tasks and pending
  // wake-ups go on. A Stop the backend cannot take as an interrupt stops by
  // abort: a second one while the first is unanswered (the SDK's request has
  // no timeout), or one while the process is still starting.
  async interruptAgent(agentId: string): Promise<void> {
    const entry = this.agents.get(agentId);
    if (!entry) return;
    const resume = entry.retryPending;
    this.lifecycle.dropRetry(entry);
    const session = entry.session;
    if (!session.interrupt || session.interruptPending) {
      this.abortAgent(agentId);
      return;
    }
    this.settleStale(entry);
    if (session.isRunning) {
      const reply = entry.currentMsg;
      if (!(await session.interrupt()) && entry.currentMsg === reply) this.abortAgent(agentId);
    } else if (resume) {
      this.lifecycle.schedule(entry, "queue");
    }
  }

  async interruptAll(): Promise<void> {
    await Promise.all([...this.agents.keys()].map((id) => this.interruptAgent(id)));
  }

  // Drops an agent's pending wake-up; null once dropped, else why not.
  cancelWake(agentId: string): string | null {
    const entry = this.agents.get(agentId);
    if (!entry?.session.cancelWake) return "No wake-up to cancel";
    const refused = entry.session.cancelWake();
    if (refused) return refused;
    if (entry.input) entry.input.stopped = "user";
    this.cb?.onAgentUpdated?.(this.id, this.agentInfo(entry), true);
    return null;
  }

  private finalizeAbort(entry: AgentEntry): void {
    if (entry.currentMsg && entry.currentMsg.status === "streaming") {
      entry.currentMsg.content = withInterrupted(entry.currentMsg.content);
      entry.currentMsg.status = "done";
      this.finished(
        entry.currentMsg.id,
        "done",
        entry.currentMsg.content,
        entry.currentMsg.events,
        entry.currentMsg.context ? { context: entry.currentMsg.context } : undefined,
      );
    }
    entry.currentMsg = null;
    entry.turnContext = undefined;
    this.settleStale(entry);
    this.cb?.onAgentIdle?.(this.id, entry.info.id);
  }

  clearContext(agentId: string): boolean {
    const entry = this.agents.get(agentId);
    if (!entry) return false;
    if (entry.session.isRunning) return false;
    if (hasWork(entry) && entry.input) entry.input.stopped = "user";
    this.lifecycle.stop(entry, "reset");
    entry.session.abort();
    entry.session.sessionId = null;
    const hadContext = this.lastContext(entry) !== null;
    entry.lastContext = null;
    entry.turnContext = undefined;
    if (hadContext) this.cb?.onAgentUpdated?.(this.id, this.agentInfo(entry), true);
    entry.session.usage = {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      turns: 0,
      duration_ms: 0,
    };
    this.settleStale(entry);
    this.pushSystemMessage(`${entry.info.avatar} **${entry.info.name}** context cleared`);
    if (this.hasQueuedMessage(agentId)) this.dequeueNext(agentId);
    return true;
  }

  agentInfo(a: AgentEntry): AgentRuntimeInfo {
    return {
      ...a.info,
      busy: a.session.isRunning,
      state: agentState(a),
      activity: a.activity ?? null,
      effort: a.session.getState().config.effort ?? null,
      effortLevels: effortLevelsForModel(a.info.model),
      fast: Boolean(a.session.getState().config.fast),
      goal: a.session.getState().config.goal ?? null,
      backgroundTasks: a.session.backgroundTaskList ?? [],
      context: this.lastContext(a),
      wake: a.session.wake ?? null,
    };
  }

  // From the newest reply that recorded one; an unloaded history (archived)
  // leaves it unknown.
  private lastContext(a: AgentEntry): ContextUsage | null {
    if (a.lastContext !== undefined) return a.lastContext;
    if (!this.messagesLoaded) return null;
    let found: ContextUsage | null = null;
    for (let i = this.messages.length - 1; i >= 0 && !found; i--) {
      const m = this.messages[i];
      if (m.agentId === a.info.id && m.context) found = m.context;
    }
    a.lastContext = found;
    return found;
  }

  getInfo(includeMessages = true): WorkspaceInfo {
    return {
      id: this.id,
      name: this.name,
      project: this.project,
      hostId: this.hostId,
      cwd: this.cwd,
      git: this.git,
      pr: this.pr,
      agents: [...this.agents.values()].map((a) => this.agentInfo(a)),
      messages: includeMessages ? this.messages : [],
      createdAt: this.createdAt,
      lastMessageAt: this.lastActivityAt,
      archivedAt: this.archivedAt,
      ...(this.projectLink && { projectLink: this.projectLink }),
      unread: this.unseen,
    };
  }

  getMessages(): Message[] {
    return this.messages;
  }

  getState(): WorkspaceState {
    return {
      id: this.id,
      name: this.name,
      project: this.project,
      hostId: this.hostId,
      cwd: this.cwd,
      agents: [...this.agents.values()].map((a) => {
        const session = a.session.getState();
        // Account tokens and provider keys: recomputed from config.toml on
        // restore, never written to the state files.
        return {
          ...a.info,
          session: {
            ...session,
            config: { ...session.config, providerEnv: undefined },
            ...(this.isArchived && { pendingTaskNotes: undefined }),
          },
          ...(a.delivered && {
            delivered: {
              ...a.delivered,
              ...(a.input !== a.delivered && { since: true }),
              ...(this.isArchived && { answered: true, waiting: undefined }),
            },
          }),
          ...(!this.isArchived &&
            a.retryPending &&
            !a.retryTaskIds && { pausedUntil: a.pausedUntil, lastPrompt: a.lastPrompt }),
        };
      }),
      ...(this.messagesLoaded && { messages: this.messages }),
      createdAt: this.createdAt,
      lastActivityAt: this.lastActivityAt,
      archivedAt: this.archivedAt,
      ...(this.projectLink && { projectLink: this.projectLink }),
      ...(this.unseen && { unread: this.unseen }),
    };
  }

  static fromState(
    state: WorkspaceState,
    hostRegistry: HostRegistry,
    cb?: WorkspaceCallbacks,
  ): Workspace {
    const hostId = state.hostId || "local";
    const ws = new Workspace(
      state.id,
      state.name,
      state.project,
      hostId,
      state.cwd,
      hostRegistry,
      cb,
    );
    ws.createdAt = state.createdAt;
    ws.archivedAt = state.archivedAt ?? null;
    ws.projectLink = state.projectLink;
    ws.unseen = state.unread ?? 0;
    // No messages: the history could not be read, and a save must not
    // write an empty one over it.
    ws.messagesLoaded = false;
    ws.lastActivityAt = Math.max(state.lastActivityAt ?? 0, state.createdAt);

    const host = hostRegistry.get(hostId) ?? hostRegistry.getDefault()!;
    for (const agentState of state.agents) {
      const session = host.restoreSession(agentState.id, agentState.session);
      const handler = ws.attachSession(agentState.id, session);
      const entry: AgentEntry = {
        info: {
          id: agentState.id,
          name: agentState.name,
          model: agentState.model,
          avatar: agentState.avatar,
          color: agentState.color,
          isDefault: agentState.isDefault,
          account: agentState.account,
        },
        session,
        handler,
        currentMsg: null,
      };
      restoreTurn(entry, agentState);
      ws.agents.set(agentState.id, entry);
    }
    if (state.messages) ws.setMessages(state.messages.map((m) => ({ ...m })));

    return ws;
  }
}

function lastThinking(events: StreamEvent[]): StreamEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === "thinking") return events[i];
  return undefined;
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// A turn the user stopped keeps what it said, marked.
function withInterrupted(content: string): string {
  return content ? `${content}\n\n*\\[interrupted\\]*` : "*\\[interrupted\\]*";
}
