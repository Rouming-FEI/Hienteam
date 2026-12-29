import type { ObjectiveStatus, TaskState } from "../state/useServer";
import type { Stage } from "./board";

export const stages: Record<Stage, { label: string; order: number }> = {
  "in progress": { label: "进行中", order: 0 },
  review: { label: "待审查", order: 1 },
  merge: { label: "待合并", order: 1 },
  ready: { label: "待开始", order: 2 },
  blocked: { label: "等待依赖", order: 3 },
  decision: { label: "待决策", order: 1 },
  done: { label: "已完成", order: 4 },
};

export const priorityLabel = { high: "高优先级", normal: "普通优先级", low: "低优先级" };

// A worker session as the board shows it.
export interface SessionInfo {
  name: string;
  state: "working" | "idle" | "archived";
}

export const STATUSES: ObjectiveStatus[] = ["active", "later", "done", "dropped"];

export const STATUS_LABEL: Record<ObjectiveStatus, string> = {
  active: "活跃",
  later: "稍后",
  done: "已完成",
  dropped: "已放弃",
};

export const TASK_MARK: Record<TaskState, string> = {
  todo: "○",
  doing: "◐",
  review: "◎",
  done: "●",
  dropped: "⊘",
};

// Brings the element for `id` into view inside its scroller.
export function reveal(root: HTMLElement | null, id: string | null): void {
  if (!root || !id) return;
  const el = [...root.querySelectorAll<HTMLElement>("[data-objective]")].find(
    (e) => e.dataset.objective === id,
  );
  el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
