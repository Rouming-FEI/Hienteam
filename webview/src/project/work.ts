import { useEffect, useState } from "react";
import type { Objective, ObjectiveTask, Project, Workspace } from "../state/useServer";
export interface WorkProps {
  project: Project;
  team: Workspace[];
  ready: boolean;
  fixture: boolean;
  onSession: (id: string) => void;
  onBoard: (projectId: string, objectiveId?: string, taskId?: string, decisionId?: string) => void;
}

export interface WorkItem {
  objective: Objective;
  task: ObjectiveTask;
  blockedBy: string[];
}

export const lanes = { todo: "待分配", doing: "执行中", review: "待验收", done: "已完成" } as const;

// A single clock per visible view keeps relative times current even during quiet turns.
export function useWorkTime() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(interval);
  }, []);
  return now;
}
