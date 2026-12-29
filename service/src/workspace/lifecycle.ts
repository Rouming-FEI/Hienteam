import { DEFAULT_TASK_CHECK_MINUTES, taskCheckIntervals } from "../config/config";
import type { RunState } from "../session/claude";
import { checkableTasks, prepareTaskCheck, trackTasks } from "./task-checks";
import type { AgentEntry, AgentState, Message, Workspace, WorkspaceCallbacks } from "./workspace";

const DEFAULT_INTERVALS = taskCheckIntervals(DEFAULT_TASK_CHECK_MINUTES);
const MAX_TIMEOUT_MS = 2_147_483_647;
const CARRY_ON = "[From the panel] A usage limit cut your turn off. Carry on where you left off.";

type Admission = "send" | "steer" | "queue" | "resume" | "retry";
type Run =
  | { kind: "input"; prompt: string; message: Message }
  | { kind: "retry"; prompt: string }
  | { kind: "carry" }
  | { kind: "wake"; prompt: string; banner: string }
  | { kind: "check"; prompt: string; banner: string; ids: Set<string>; retry: boolean };

export function agentState(entry: AgentEntry): RunState {
  return entry.runState ?? entry.session.runState ?? (entry.session.isRunning ? "working" : "idle");
}

export function hasWork(entry: AgentEntry): boolean {
  return entry.currentMsg?.status === "streaming" || agentState(entry) !== "idle";
}

export function held(entry: AgentEntry, now = Date.now()): boolean {
  return !!entry.retryPending || (entry.pausedUntil !== undefined && now < entry.pausedUntil);
}

export function restoreTurn(entry: AgentEntry, state: AgentState): void {
  entry.pausedUntil = state.pausedUntil;
  entry.lastPrompt = state.lastPrompt;
  entry.retryPending = state.pausedUntil !== undefined;
  if (state.delivered) {
    const { since, waiting, ...delivered } = state.delivered;
    if (waiting) delivered.stopped = "restart";
    entry.delivered = delivered;
    if (!since) entry.input = delivered;
  }
}

export class SessionLifecycle {
  constructor(
    private readonly ws: Pick<
      Workspace,
      "agents" | "messages" | "isDisposed" | "isArchived" | "messagesLoaded" | "postSystemMessage"
    >,
    private readonly openReply: (entry: AgentEntry, input?: Message) => void,
    private readonly callbacks?: Pick<WorkspaceCallbacks, "taskCheckIntervalsMs" | "onRetry">,
  ) {}

  private get active(): boolean {
    return !this.ws.isDisposed && !this.ws.isArchived && this.ws.messagesLoaded;
  }

  queued(agentId: string, includeSteers = false): Message | undefined {
    return this.ws.messages.find(
      (m) => m.status === "queued" && m.queuedFor === agentId && (includeSteers || !m.steering),
    );
  }

  private next(
    entry: AgentEntry,
    allowSteer = false,
  ): Message | "held" | "busy" | "steer" | "wake" | "idle" {
    const { session } = entry;
    if (session.isRunning && (!allowSteer || !session.steer || session.canSteer === false)) {
      return "busy";
    }
    if (held(entry)) return "held";
    const message = this.queued(entry.info.id);
    if (session.isRunning) return message ? "busy" : "steer";
    return message ?? (session.wakeDue ? "wake" : "idle");
  }

  admit(entry: AgentEntry, user: boolean, allowSteer: boolean): Admission {
    const { session } = entry;
    const resume = user && entry.retryPending;
    if (resume) {
      if (entry.lastPrompt && !entry.retryTaskIds) return session.isRunning ? "queue" : "retry";
      this.dropRetry(entry);
    }
    const next = this.next(entry, allowSteer);
    if (next === "idle" || next === "wake") return "send";
    if (next === "steer") return "steer";
    return resume && typeof next !== "string" ? "resume" : "queue";
  }

  async start(entry: AgentEntry, run: Run): Promise<void> {
    this.cancelTimer(entry, "advanceTimer");
    this.cancelTimer(entry, "taskCheckTimer");
    entry.lastPrompt = run.kind === "carry" ? undefined : run.prompt;
    entry.retryTaskIds = run.kind === "check" ? run.ids : undefined;
    if (run.kind === "check") entry.checkingTaskIds = run.ids;
    this.openReply(entry, run.kind === "input" ? run.message : undefined);
    const reply = entry.currentMsg;
    if (
      reply &&
      (run.kind === "retry" || run.kind === "carry" || (run.kind === "check" && run.retry))
    ) {
      this.callbacks?.onRetry?.(reply);
    }
    if ("banner" in run) entry.handler({ kind: "notice", level: "wakeup", content: run.banner });
    try {
      await entry.session.send(run.kind === "carry" ? CARRY_ON : run.prompt);
    } catch (err) {
      if (entry.currentMsg !== reply) return;
      console.error("[dispatchPrompt]", err);
      entry.handler({
        kind: "error",
        content: `[send failed] ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // A backend turn or a read steer isn't a prompt to resend. A previously
  // refused prompt keeps its place until the backend actually answers.
  forgetPrompt(entry: AgentEntry): void {
    if (entry.retryPending) return;
    entry.lastPrompt = undefined;
    entry.retryTaskIds = undefined;
  }

  ended(entry: AgentEntry, outcome: "result" | "error"): void {
    if (entry.retryPending && entry.currentMsg && answered(entry.currentMsg)) {
      entry.lastPrompt = undefined;
      if (outcome === "result") entry.pausedUntil = Date.now();
    }
    this.finishCheck(entry);
    this.schedule(entry, "turn");
  }

  stateChanged(entry: AgentEntry, state: RunState): void {
    entry.runState = state;
    if (entry.input) {
      if (state === "working") delete entry.input.stopped;
      if (state === "waiting" || state === "sleeping") entry.input.waiting = true;
      else delete entry.input.waiting;
    }
    if (state !== "working" && !entry.session.isRunning) this.finishCheck(entry);
    this.watch(entry);
    // An abort may only emit idle, with no terminal event.
    if (state === "idle") this.schedule(entry, "queue");
  }

  stop(entry: AgentEntry, reason: "user" | "restart" | "reset" | "release"): void {
    this.cancelTimer(entry, "advanceTimer");
    if (reason === "user") {
      this.finishCheck(entry);
      this.dropRetry(entry);
      this.schedule(entry, "queue");
      return;
    }
    this.cancelTimer(entry, "taskCheckTimer");
    entry.taskChecks?.clear();
    entry.checkingTaskIds = undefined;
    if (reason !== "restart" || entry.retryTaskIds) this.dropRetry(entry);
    this.forgetPrompt(entry);
  }

  pause(agentId: string, until: number, retry: boolean): void {
    const entry = this.ws.agents.get(agentId);
    if (!entry) return;
    entry.pausedUntil = until;
    entry.retryPending = retry;
    this.watch(entry);
  }

  endPause(agentId: string): void {
    const entry = this.ws.agents.get(agentId);
    if (!entry || entry.retryPending) return;
    entry.pausedUntil = undefined;
    this.advance(agentId, "queue");
  }

  dropRetry(entry: AgentEntry): void {
    if (!entry.retryPending) return;
    entry.retryPending = false;
    entry.pausedUntil = undefined;
    if (entry.retryTaskIds) this.forgetPrompt(entry);
  }

  schedule(entry: AgentEntry, trigger: "queue" | "turn"): void {
    if (entry.advanceTimer && trigger === "queue") return;
    this.cancelTimer(entry, "advanceTimer");
    entry.advanceTimer = setTimeout(() => {
      entry.advanceTimer = undefined;
      this.advance(entry.info.id, trigger);
    }, 0);
  }

  // Only an explicit retry or the end of a turn that ran past the reset can
  // consume the retry. Ordinary dequeues must respect the server's start slot.
  advance(agentId: string, trigger: "queue" | "turn" | "retry"): boolean {
    const entry = this.ws.agents.get(agentId);
    if (!this.active || !entry) return false;
    const next = this.next(entry);
    if (next === "busy") return false;
    if (trigger === "retry") return !!entry.retryPending && this.retry(entry);
    if (next === "held") {
      if (trigger !== "turn" || !entry.retryPending || Date.now() < (entry.pausedUntil ?? 0)) {
        return false;
      }
      return this.retry(entry) || this.advance(agentId, "queue");
    }
    if (typeof next !== "string") {
      void this.start(entry, {
        kind: "input",
        prompt: next.queuedPrompt ?? next.content,
        message: next,
      });
      return true;
    }
    const wake = next === "wake" ? entry.session.takeWake?.() : null;
    if (wake) {
      void this.start(entry, {
        kind: "wake",
        prompt: wake.prompt,
        banner:
          wake.banner ??
          "Scheduled wake-up fired — sent by the panel: the CLI process that held it is gone.",
      });
      return true;
    }
    this.watch(entry);
    return false;
  }

  private retry(entry: AgentEntry): boolean {
    const ids = entry.retryTaskIds;
    this.dropRetry(entry);
    if (ids) return this.watch(entry, ids);
    if (entry.lastPrompt) {
      void this.start(entry, { kind: "retry", prompt: entry.lastPrompt });
      return true;
    }
    if (this.queued(entry.info.id, true)) return false;
    this.ws.postSystemMessage(
      `↻ **${entry.info.name}** was told to carry on where the usage limit cut it off.`,
    );
    void this.start(entry, { kind: "carry" });
    return true;
  }

  private cancelTimer(entry: AgentEntry, timer: "advanceTimer" | "taskCheckTimer"): void {
    if (!entry[timer]) return;
    clearTimeout(entry[timer]);
    entry[timer] = undefined;
  }

  private finishCheck(entry: AgentEntry): void {
    if (!entry.checkingTaskIds) return;
    const now = Date.now();
    for (const id of entry.checkingTaskIds) {
      const state = entry.taskChecks?.get(id);
      if (state) state.lastCheckAt = now;
    }
    entry.checkingTaskIds = undefined;
  }

  watch(entry: AgentEntry, trigger: "arm" | "timer" | Set<string> = "arm"): boolean {
    this.cancelTimer(entry, "taskCheckTimer");
    if (!this.active) return false;
    const config = this.callbacks?.taskCheckIntervalsMs;
    const intervals = typeof config === "function" ? config() : (config ?? DEFAULT_INTERVALS);
    if (!intervals.length) return false;
    const now = Date.now();
    const tasks = checkableTasks(entry);
    trackTasks(entry, tasks, now);
    if (!tasks.length || entry.currentMsg?.status === "streaming" || this.next(entry) !== "idle") {
      return false;
    }

    const deadline = (id: string) => {
      const state = entry.taskChecks!.get(id)!;
      return state.checks < intervals.length
        ? state.lastCheckAt + intervals[state.checks]
        : Infinity;
    };
    if (trigger !== "arm") {
      const batch = Math.min(5_000, Math.max(50, Math.floor(intervals[0] / 4)));
      const due = tasks.filter(({ id }) =>
        trigger === "timer" ? deadline(id) <= now + batch : trigger.has(id),
      );
      if (due.length) {
        const retry = trigger !== "timer";
        const check = prepareTaskCheck(entry, due, now, intervals.length, retry);
        void this.start(entry, { kind: "check", retry, ...check });
        return true;
      }
    }

    let dueAt = Infinity;
    for (const task of tasks) dueAt = Math.min(dueAt, deadline(task.id));
    if (!Number.isFinite(dueAt)) return false;
    const graceMs = Math.min(30_000, intervals[0]);
    let delay = dueAt <= now ? graceMs : dueAt - now;
    const wakeWindow = Math.min(60_000, intervals[0]);
    const wake = entry.session.wake;
    if (wake && wake.at >= now && wake.at <= now + delay + wakeWindow) {
      delay = Math.max(delay, wake.at - now + wakeWindow);
    }
    entry.taskCheckTimer = setTimeout(
      () => {
        entry.taskCheckTimer = undefined;
        this.watch(entry, "timer");
      },
      Math.min(delay, MAX_TIMEOUT_MS),
    );
    entry.taskCheckTimer.unref?.();
    return false;
  }
}

// The model answered in the reply: text, thinking or a tool call, not just
// the notices and retry banners of a turn the API refused.
function answered(msg: Message): boolean {
  return (
    !!msg.content.trim() ||
    !!msg.events?.some(
      (e) => e.kind === "thinking" || e.kind === "tool_use" || e.kind === "subagent_start",
    )
  );
}
