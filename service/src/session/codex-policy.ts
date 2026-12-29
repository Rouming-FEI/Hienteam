import * as path from "path";
import type { CodexSandbox } from "../config/config";
import { backendForModel } from "../config/presets";
import type { PanelToolset } from "../project/tools";
import type { SessionConfig } from "./claude";
import type { CodexThread } from "./codex-rpc";

export function turnSandbox(mode: CodexSandbox) {
  switch (mode) {
    case "read-only":
      return { type: "readOnly", networkAccess: false };
    case "workspace-write":
      return {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      };
    case "danger-full-access":
      return { type: "dangerFullAccess" };
  }
}

export interface ThreadAccess {
  thread: CodexThread;
  approvalPolicy: string;
  sandbox: {
    type: string;
    networkAccess?: boolean;
    writableRoots?: string[];
    excludeTmpdirEnvVar?: boolean;
    excludeSlashTmp?: boolean;
  };
  cwd: string;
  runtimeWorkspaceRoots: string[];
}

export function checkedThread(
  response: ThreadAccess,
  mode: CodexSandbox,
  cwd: string,
  resumeId?: string,
) {
  const policy = response?.sandbox;
  const roots = response?.runtimeWorkspaceRoots;
  if (
    !policy ||
    policy.type !== turnSandbox(mode).type ||
    response.approvalPolicy !== "never" ||
    (mode !== "danger-full-access" && policy.networkAccess !== false) ||
    (mode === "workspace-write" &&
      (!Array.isArray(policy.writableRoots) ||
        policy.writableRoots.length !== 0 ||
        policy.excludeSlashTmp !== true ||
        policy.excludeTmpdirEnvVar !== true ||
        typeof response.cwd !== "string" ||
        path.relative(cwd, response.cwd) !== "" ||
        !Array.isArray(roots) ||
        roots.length !== 1 ||
        typeof roots[0] !== "string" ||
        path.relative(cwd, roots[0]) !== ""))
  ) {
    throw new Error(
      `Codex did not confirm the requested ${mode} sandbox for this workspace (reported ${policy?.type ?? "unknown"}). Check the Codex sandbox setup before retrying.`,
    );
  }
  if (!response.thread?.id || (resumeId && response.thread.id !== resumeId)) {
    throw new Error("Codex returned an unexpected thread identifier.");
  }
  return response.thread.id;
}

const readTools = new Set([
  "project_status",
  "current_task",
  "list_objectives",
  "read_objective",
  "list_issues",
  "read_issue",
  "read_session",
  "search_history",
  "read_entry",
  "query_history",
  "list_projects",
]);
const projectTools = new Set([
  "start_session",
  "report_progress",
  "finish_task",
  "write_objective",
  "add_items",
  "update_item",
  "write_issues",
  "write_issue_group",
  "close_issues",
]);

// Panel calls run inside the service, outside the command sandbox. A resumed
// thread can request tools it remembers even if we no longer advertise them.
export function scopedTools(
  panel: PanelToolset | null,
  mode: CodexSandbox,
  config: SessionConfig,
): PanelToolset | null {
  if (!panel || mode === "danger-full-access") return panel;
  const tools = panel.tools
    .filter(
      (t) => readTools.has(t.name) || (mode === "workspace-write" && projectTools.has(t.name)),
    )
    .map((tool) => {
      if (tool.name !== "start_session") return tool;
      return {
        ...tool,
        description: "Start a Codex worker in this same workspace. Use cwd '.' and a Codex model.",
        handler: async (args: Record<string, unknown>) => {
          const model = args.model ?? config.model;
          if (
            typeof model !== "string" ||
            backendForModel(model) !== "codex" ||
            typeof args.cwd !== "string" ||
            path.resolve(config.cwd, args.cwd) !== path.resolve(config.cwd)
          ) {
            throw new Error(
              "The workspace-write sandbox allows only Codex workers in the current workspace.",
            );
          }
          return tool.handler({ ...args, model, cwd: config.cwd });
        },
      };
    });
  return {
    instructions:
      panel.instructions +
      "\n" +
      (mode === "read-only"
        ? "Read-only session. Only inspection tools are available."
        : "Use only the available panel tools. Start Codex workers only in this same directory. Other sessions and projects cannot be contacted directly."),
    tools,
  };
}
