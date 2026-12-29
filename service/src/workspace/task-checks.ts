import { fenced, type BackgroundTask, type BackgroundTaskCheck } from "../session/claude";
import type { AgentEntry } from "./workspace";

export function checkableTasks(entry: AgentEntry): BackgroundTask[] {
  const { session } = entry;
  const tasks = session.backgroundTaskList;
  if (!tasks?.length) return tasks ?? [];
  return tasks.filter((task) => {
    const info = session.backgroundTaskCheck?.(task.id, false);
    return info
      ? info.checkable
      : task.type === "local_bash" || task.type === "local_monitor" || task.type === "monitor";
  });
}

export function trackTasks(entry: AgentEntry, tasks: BackgroundTask[], now: number): void {
  if (entry.taskChecks?.size) {
    const live = new Set(tasks.map((task) => task.id));
    for (const id of entry.taskChecks.keys()) if (!live.has(id)) entry.taskChecks.delete(id);
  }
  if (!tasks.length) return;
  entry.taskChecks ??= new Map();
  for (const { id } of tasks) {
    if (!entry.taskChecks.has(id)) {
      entry.taskChecks.set(id, { checks: 0, firstSeenAt: now, lastCheckAt: now });
    }
  }
}

export function prepareTaskCheck(
  entry: AgentEntry,
  tasks: BackgroundTask[],
  now: number,
  maxChecks: number,
  retry: boolean,
) {
  const ids = new Set<string>();
  const items: TaskHealthItem[] = [];
  for (const task of tasks) {
    const state = entry.taskChecks!.get(task.id)!;
    if (!retry) state.checks++;
    state.lastCheckAt = now;
    ids.add(task.id);
    items.push({
      task,
      info: entry.session.backgroundTaskCheck?.(task.id, true) ?? null,
      checkNum: Math.max(1, state.checks),
      maxChecks,
      elapsedMs: Math.max(0, now - (task.since > 0 ? task.since : state.firstSeenAt)),
    });
  }
  return { ids, ...formatTaskHealthCheck(items, now) };
}

interface TaskHealthItem {
  task: BackgroundTask;
  info: BackgroundTaskCheck | null;
  checkNum: number;
  maxChecks: number;
  elapsedMs: number;
}

function formatElapsed(ms: number): string {
  const totalS = Math.max(0, Math.round(ms / 1000));
  if (totalS < 60) return `${totalS}s`;
  const totalM = Math.floor(totalS / 60);
  const s = totalS % 60;
  if (totalM < 60) return s ? `${totalM}m ${s}s` : `${totalM}m`;
  const h = Math.floor(totalM / 60);
  const m = totalM % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function oneLine(text: string, max = 64): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function silenceLabel(info: BackgroundTaskCheck | null, now: number): string | null {
  if (!info?.log) return null;
  if (info.lastOutputAt == null) return "no output yet";
  const quietMs = Math.max(0, now - info.lastOutputAt);
  if (quietMs < 30_000) return `last output ${formatElapsed(quietMs)} ago`;
  return `no new output for ${formatElapsed(quietMs)}`;
}

function formatTaskHealthCheck(
  items: TaskHealthItem[],
  now: number,
): { banner: string; prompt: string } {
  let banner: string;
  if (items.length === 1) {
    const item = items[0];
    const label = oneLine(item.task.description || item.info?.command || item.task.id, 60);
    const silence = silenceLabel(item.info, now);
    const detail =
      silence && !silence.startsWith("last output")
        ? `${formatElapsed(item.elapsedMs)}, ${silence}`
        : formatElapsed(item.elapsedMs);
    banner = `Health check: \`${label}\` still running (${detail})`;
  } else {
    banner = `Health check: ${items.length} background tasks still running`;
  }

  const sections: string[] = [
    "[agent-team panel] Periodic health check for long-running background task(s):",
  ];
  let anyFinal = false;
  for (const item of items) {
    if (item.checkNum >= item.maxChecks) anyFinal = true;
    const desc = item.task.description || item.info?.command || item.task.id;
    const kind = item.task.type || "background";
    const lines = [
      `- Task \`${item.task.id}\` (${kind}, running for ${formatElapsed(item.elapsedMs)}, check ${item.checkNum}/${item.maxChecks}): ${oneLine(desc, 200)}`,
    ];
    if (item.info?.command && item.info.command.trim() !== desc.trim()) {
      lines.push(`  Command: ${oneLine(item.info.command, 500)}`);
    }
    if (item.info?.log) {
      const silence = silenceLabel(item.info, now);
      lines.push(`  Log: ${item.info.log}${silence ? ` (${silence})` : ""}`);
      if (item.info.outputTail) {
        lines.push("  Recent output:");
        lines.push(fenced(item.info.outputTail, ""));
      } else {
        lines.push("  Recent output: (no output yet)");
      }
    }
    sections.push(lines.join("\n"));
  }

  const instructions = [
    "Verify whether each task is still making genuine progress or is stuck (for example, a wrong wait/match condition, a dead target process, a waiting prompt, or an infinite loop).",
    "If recent output is not shown above, inspect it first (`TaskOutput`, `task_output`, or `manage_task`).",
    "If a task is stuck or waiting on a broken condition, stop it (`TaskStop`, `task_stop`, or `manage_task`) and fix the issue. If it is genuinely healthy and still running, briefly note its status and end your turn to keep waiting.",
  ];
  if (anyFinal) {
    instructions.push(
      "Note: this is the final automatic health check for the task(s) at the check limit; stop them now if stuck, or leave them running if they are intentionally long-running.",
    );
  }
  sections.push(instructions.join(" "));
  return { banner, prompt: sections.join("\n\n") };
}
