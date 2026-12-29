import type { Project, Workspace } from "../state/useServer";
import { isAgentActive } from "../workspace/agents";

// Groups older than this default to collapsed in the sidebar.
export const STALE_MS = 3 * 86_400_000;

export interface WorkspaceGroup {
  // Group key = the workspace cwd, so same-folder workspaces fold together;
  // a project's workspaces fold under "project:<id>" wherever they work.
  key: string;
  label: string;
  project?: Project;
  workspaces: Workspace[];
  // A project's archived sessions, newest first, shown under it on demand.
  archived: Workspace[];
  // Newest activity, the archived sessions' included.
  lastActive: number;
  running: boolean;
}

function lastActive(ws: Workspace): number {
  return ws.lastMessageAt ?? ws.createdAt;
}

export function isArchived(ws: Workspace): boolean {
  return ws.archivedAt != null;
}

export interface WorkspaceDirectory {
  groups: WorkspaceGroup[];
  archived: Workspace[];
  projects: ReadonlyMap<string, Project>;
}

// Two-level sidebar: live workspaces grouped by folder, groups sorted by most
// recent activity, workspaces within a group likewise. Projects come first,
// each with its lead on top of the sessions it started.
export function groupWorkspaces(
  workspaces: Workspace[],
  projects: Project[] = [],
): WorkspaceDirectory {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byKey = new Map<string, WorkspaceGroup>();
  const archived: Workspace[] = [];
  for (const ws of workspaces) {
    const project = ws.projectLink && byId.get(ws.projectLink.projectId);
    // Archived ones without a project are in the flat archived section.
    const past = isArchived(ws);
    if (past && !project) {
      archived.push(ws);
      continue;
    }
    const key = project ? `project:${project.id}` : ws.cwd || "(no path)";
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        label: project?.name ?? key.split("/").filter(Boolean).pop() ?? key,
        project,
        workspaces: [],
        archived: [],
        lastActive: lastActive(ws),
        running: false,
      };
      byKey.set(key, group);
    }
    (past ? group.archived : group.workspaces).push(ws);
    group.lastActive = Math.max(group.lastActive, lastActive(ws));
    if (!past) group.running ||= ws.agents.some(isAgentActive);
  }

  const groups = [...byKey.values()];
  const recentFirst = (a: Workspace, b: Workspace) => lastActive(b) - lastActive(a);
  const isLead = (w: Workspace) => Number(w.projectLink?.role === "lead");
  archived.sort(recentFirst);
  for (const group of groups) {
    group.workspaces.sort((a, b) => isLead(b) - isLead(a) || recentFirst(a, b));
    group.archived.sort(recentFirst);
  }
  groups.sort((a, b) => (b.project ? 1 : 0) - (a.project ? 1 : 0) || b.lastActive - a.lastActive);
  return { groups, archived, projects: byId };
}

// A group starts expanded when it has recent activity, something running, or
// holds the active workspace — but an explicit user toggle (persisted per
// group key) always wins, so even the active group can be collapsed.
export function isGroupExpanded(
  group: WorkspaceGroup,
  overrides: Record<string, boolean>,
  now: number,
  containsActive = false,
): boolean {
  const override = overrides[group.key];
  if (override !== undefined) return override;
  return containsActive || group.running || now - group.lastActive < STALE_MS;
}
