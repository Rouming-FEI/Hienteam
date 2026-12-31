import type { ServerMessage } from "../../../shared/protocol/server";
import type { Project as ProjectSnapshot } from "../../../shared/protocol/projects";
import type { ProjectTeam } from "../../../shared/teams";
import type { HistoryService } from "../workspace/history-service";
import type { ProjectLink, Workspace } from "../workspace/workspace";
import type { ProjectStore, Project } from "./store";
import type { BrokenObjective, Objective } from "./objectives";

// What the manager needs from the server that owns the workspaces.
export interface ProjectHost {
  workspaces(): Iterable<Workspace>;
  workspace(id: string): Workspace | undefined;
  createWorkspace(name: string, cwd: string, link: ProjectLink): Workspace;
  addAgent(
    workspace: Workspace,
    name: string,
    model: string,
    avatar: string,
    color: string,
    effort?: string,
  ): void;
  // config.toml's [projects]: the model and effort leads default to, and any
  // disabled backends excluded from project leads / start_session.
  projectDefaults?(): { model?: string; effort?: string; disabled_backends?: string[] };
  cursorReady?(): boolean;
  demo?: boolean;
  // Deletes a workspace without the project bookkeeping of a user delete.
  removeWorkspace(id: string): void;
  // False if any member is busy. No member is stopped until the entire batch saves.
  archiveWorkspaces(...members: Workspace[]): boolean;
  // Unarchives and loads the history; false when it cannot be read.
  restoreWorkspace(workspace: Workspace): boolean;
  loadWorkspace(workspace: Workspace): boolean;
  history: HistoryService;
  persistWorkspace(workspace: Workspace): void;
  // Right away: a shutdown drops pending debounced saves of unloaded
  // (archived) workspaces.
  saveWorkspaceNow(workspace: Workspace): void;
  // Its name or project link changed.
  workspaceChanged(workspace: Workspace): void;
  broadcast(msg: ServerMessage): void;
}

export type ProjectInfo = Project & {
  launch?: ProjectSnapshot["launch"];
  missedDecisions?: ProjectSnapshot["missedDecisions"];
  timelineVersion?: number;
  objectives: Array<Objective | BrokenObjective>;
  team?: ProjectTeam;
};

export function requireProject(store: Pick<ProjectStore, "get">, id: string): Project {
  const project = store.get(id);
  if (!project) throw new Error(`No project ${id}`);
  return project;
}
