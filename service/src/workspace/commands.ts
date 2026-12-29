import {
  MODEL_OPTIONS,
  backendForModel,
  defaultEffortForModel,
  effortLevelsForModel,
  supportsFastMode,
} from "../config/presets";
import type { AgentEntry, WorkspaceCallbacks } from "./workspace";
import { agentState } from "./lifecycle";
import { sessionInfo } from "./usage";

type CommandOutcome = string | (() => Promise<string>) | { forward: string } | null;

export class SlashCommands {
  constructor(
    private readonly updated: (agent: AgentEntry) => void,
    private readonly cb?: Pick<WorkspaceCallbacks, "sessionEnv">,
  ) {}

  handle(text: string, agent: AgentEntry): CommandOutcome {
    if (!text.startsWith("/")) return null;
    if (text === "/usage" || text === "/cost" || text === "/context") {
      return () => sessionInfo(text, agent.session);
    }
    const space = text.indexOf(" ");
    const command = space < 0 ? text : text.slice(0, space);
    const arg = space < 0 ? "" : text.slice(space + 1).trim();
    switch (command) {
      case "/effort":
        return this.handleEffortCommand(arg, agent);
      case "/model":
        return this.handleModelCommand(arg, agent);
      case "/fast":
        return this.handleFastCommand(arg, agent);
      case "/goal":
        return backendForModel(agent.info.model) === "agy"
          ? null
          : this.handleGoalCommand(arg, agent);
      default:
        return null;
    }
  }

  private handleFastCommand(arg: string, agent: AgentEntry): string {
    const model = agent.info.model;
    const name = agent.info.name;
    if (!supportsFastMode(model) || !agent.session.setFastMode) {
      return `**${name}** (${model}) does not support fast mode.`;
    }
    const current = Boolean(agent.session.getState().config.fast);
    const want = arg === "" ? !current : arg.toLowerCase();
    if (want !== true && want !== false && want !== "on" && want !== "off") {
      return `Usage: \`/fast [on|off]\` — fast mode for **${name}** is currently **${current ? "on" : "off"}**.`;
    }
    const on = want === true || want === "on";
    if (on === current) {
      return `Fast mode for **${name}** is already **${on ? "on" : "off"}**.`;
    }
    agent.session.setFastMode(on);
    this.updated(agent);
    const cost = on ? " Faster responses at higher usage." : "";
    return `Fast mode for **${name}** turned **${on ? "on" : "off"}**.${cost} ${this.appliesWhen(agent)}`;
  }

  // Codex goals: the objective lives in the codex thread (create_goal /
  // update_goal tools), so setting or clearing one is a prompt to the agent;
  // the server only remembers the text for display.
  private handleGoalCommand(arg: string, agent: AgentEntry): CommandOutcome {
    const name = agent.info.name;
    if (backendForModel(agent.info.model) !== "codex" || !agent.session.setGoal) {
      return `**${name}** (${agent.info.model}) does not support goals; they are a Codex feature.`;
    }
    const current = agent.session.getState().config.goal ?? null;
    if (arg === "" || arg.toLowerCase() === "show") {
      return current
        ? `**${name}** is pursuing the goal:\n\n> ${current.replace(/\n/g, "\n> ")}\n\nUse \`/goal <objective>\` to replace it or \`/goal clear\` to end it.`
        : `**${name}** has no active goal. Use \`/goal <objective>\` to set one.`;
    }
    if (arg.toLowerCase() === "clear") {
      if (!current) return `**${name}** has no active goal.`;
      agent.session.setGoal(null);
      this.updated(agent);
      return {
        forward:
          "The user ended the current goal. Mark it complete with the update_goal tool " +
          "(if this thread has no goal, just say so), summarise where things stand, and stop.",
      };
    }
    agent.session.setGoal(arg);
    this.updated(agent);
    return {
      forward:
        "Start a goal for this thread with the create_goal tool using the objective below, " +
        "then begin working toward it. If the create_goal tool is not available, say so and " +
        "treat the objective as your standing task for this session instead.\n\n" +
        `Objective:\n${arg}`,
    };
  }

  // A session is a transcript, not tied to a model: the next turn resumes it
  // on the new one. Only within a backend (a Codex thread is not a Claude
  // session, nor a Cursor agent), and only where the session can change it.
  private handleModelCommand(arg: string, agent: AgentEntry): string {
    const { name, model: current } = agent.info;
    const backend = backendForModel(current);
    const choices = MODEL_OPTIONS.filter((m) => m.backend === backend);
    const label = (id: string) => MODEL_OPTIONS.find((m) => m.id === id)?.label ?? id;
    if (!arg) {
      return [
        `**${name}** runs on **${label(current)}** (\`${current}\`).`,
        `Available: ${choices.map((m) => (m.id === current ? `**${m.id}**` : `\`${m.id}\``)).join(" · ")}`,
        "",
        "Use `/model <id>` to switch; the conversation carries over.",
      ].join("\n");
    }
    const next = arg;
    if (next === current) return `**${name}** already runs on **${label(current)}**.`;
    if (backendForModel(next) !== backend) {
      const [kind, of] = {
        claude: ["Claude session", "Claude"],
        codex: ["Codex thread", "Codex"],
        cursor: ["Cursor agent", "Cursor"],
        agy: ["agy conversation", "agy"],
      }[backend];
      return `**${name}** cannot move to \`${next}\`: a ${kind} continues only on a ${of} model.`;
    }
    if (!agent.session.setModel) {
      return `**${name}** cannot switch models; add an agent on \`${next}\` instead.`;
    }
    // The effort carries over where the new model declares it, else it starts
    // as a fresh agent on that model would; fast mode where it has one.
    const declared = effortLevelsForModel(next);
    const effort = agent.session.getState().config.effort;
    const keep =
      effort && declared.includes(effort) ? effort : (defaultEffortForModel(next) ?? undefined);
    const fast = Boolean(agent.session.getState().config.fast) && supportsFastMode(next);
    agent.session.setModel(next, keep, fast);
    agent.session.setProviderEnv?.(this.cb?.sessionEnv?.(next, agent.info.account));
    agent.info.model = next;
    this.updated(agent);
    const known = MODEL_OPTIONS.some((m) => m.id === next);
    return [
      `**${name}** moves from ${label(current)} to **${label(next)}**; the conversation carries over. ${this.appliesWhen(agent)}`,
      ...(known
        ? []
        : [
            "",
            `\`${next}\` is not in the model list: if the CLI does not know it, the next turn fails.`,
          ]),
    ].join("\n");
  }

  private handleEffortCommand(arg: string, agent: AgentEntry): string {
    const model = agent.info.model;
    const levels = effortLevelsForModel(model);
    if (levels.length === 0) {
      return `**${agent.info.name}** (${model}) does not support effort levels.`;
    }

    const current = agent.session.getState().config.effort;
    const levelList = levels.map((l) => (l === current ? `**${l}**` : `\`${l}\``)).join(" · ");

    if (!arg) {
      return [
        `**${agent.info.name}** (${model})`,
        `Effort: ${current ?? "*(default)*"}`,
        `Available: ${levelList}`,
        "",
        "Use `/effort <level>` to change it.",
      ].join("\n");
    }

    const level = arg.toLowerCase();
    if (!levels.includes(level)) {
      return `Invalid effort level \`${arg}\` for ${model}. Available: ${levelList}`;
    }
    if (level === current) {
      return `Effort for **${agent.info.name}** is already **${level}**.`;
    }
    if (!agent.session.setEffort) {
      return `**${agent.info.name}** does not support changing the effort level.`;
    }

    agent.session.setEffort(level);
    this.updated(agent);
    return `Effort for **${agent.info.name}** set to **${level}**${current ? ` (was ${current})` : ""}. ${this.appliesWhen(agent)}`;
  }

  private appliesWhen(agent: AgentEntry): string {
    const state = agentState(agent);
    return agent.session.optionsPending && (state === "waiting" || state === "sleeping")
      ? `Applies once **${agent.info.name}** has no background work or pending wake-up.`
      : "Applies from the next message.";
  }
}
