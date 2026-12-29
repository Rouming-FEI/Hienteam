import type { InitMessage, ProjectMessage } from "../../../shared/protocol/server";
import type { IssueModules, Project } from "./types";
interface ProjectState {
  projects: Project[];
  issues: Record<string, IssueModules>;
}
type ProjectFrame = ProjectMessage | Pick<InitMessage, "type" | "projects" | "issues">;
export function projectReducer(state: ProjectState, msg: ProjectFrame): ProjectState {
  const { projects, issues } = state;
  switch (msg.type) {
    case "init":
      return {
        projects: msg.projects ?? [],
        issues: msg.issues ?? {},
      };
    case "project_deleted":
      return {
        projects: projects.filter((p) => p.id !== msg.projectId),
        issues: Object.fromEntries(Object.entries(issues).filter(([id]) => id !== msg.projectId)),
      };
    case "project_issues":
      return {
        projects,
        issues: { ...issues, [msg.projectId]: msg.modules },
      };
    case "project_updated": {
      const { project } = msg;
      return {
        issues,
        projects: projects.some((p) => p.id === project.id)
          ? projects.map((p) => (p.id === project.id ? project : p))
          : [...projects, project],
      };
    }
    default:
      return state;
  }
}
