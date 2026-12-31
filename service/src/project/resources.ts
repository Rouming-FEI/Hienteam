import type { Measurement } from "./budget-usage";
import type { HostSessionHandle } from "../session/host";
import type { Message, Workspace } from "../workspace/workspace";
import type { Activity } from "./activity";
import type { BoardRegistry } from "./board-registry";
import { RECOVERY_ORIGIN } from "./coordination";
import type { TeamStore } from "./teams";

type Sample = {
  pid: string;
  session: HostSessionHandle;
  before: HostSessionHandle["usage"];
  row: Measurement;
};

type Consultation = { objectiveId: string; taskId: string; role: string };

export class ResourceTracker {
  private samples = new WeakMap<Message, Sample>();
  private consultations = new WeakMap<Workspace, Consultation>();

  constructor(
    private registry: BoardRegistry,
    private teams: TeamStore,
    private activity: Activity,
  ) {}

  consult(w: Workspace, target: Consultation) {
    this.consultations.set(w, target);
  }

  private assignment(w: Workspace, pid: string, target?: Consultation) {
    if (target) {
      this.consultations.delete(w);
      const objective = this.registry.objective(pid, target.objectiveId);
      const task = objective.tasks.find((t) => t.id === target.taskId);
      if (task) return { objective, task };
    }
    if (w.projectLink?.role === "worker" && !w.projectLink.unreported)
      return this.registry.board(pid).assignment(w.id);
  }

  begin(w: Workspace | undefined, msg: Message) {
    if (!w?.projectLink || msg.kind !== "agent" || msg.status !== "streaming" || !msg.agentId)
      return;
    const agent = w.agents.get(msg.agentId);
    if (agent?.currentMsg !== msg) return;
    const pid = w.projectLink.projectId;
    try {
      const pending = this.consultations.get(w);
      const team = this.teams.get(pid);
      const input = agent.input;
      let panel: string | undefined;
      if (input && input === agent.delivered && input.replies[0] === msg.id) {
        for (let i = w.messages.length - 1; i >= 0; i--) {
          if (w.messages[i].id !== input.id) continue;
          const from = w.messages[i].from;
          if (from?.role === "panel") panel = from.name;
          break;
        }
      }
      const recovery = panel === RECOVERY_ORIGIN;
      const consultant = panel && !recovery ? pending : undefined;
      const assignment = this.assignment(w, pid, consultant);
      const row: Measurement = {
        sessionId: w.id,
        agent: agent.info.name,
        role:
          consultant?.role ??
          team?.workers[w.id]?.name ??
          (w.projectLink.role === "lead" ? "Lead" : "其他"),
        model: msg.model ?? agent.info.model,
        recovery,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        durationMs: 0,
        tools: 0,
        retries: recovery ? 1 : 0,
      };
      if (assignment === "shared") row.shared = true;
      else if (assignment) {
        const { objective, task } = assignment;
        row.objectiveId = objective.id;
        row.objectiveTitle = objective.title;
        row.key = objective.id + "/" + task.id;
        row.title = task.text;
        const run = team?.runs[objective.area];
        if (run?.roles[objective.id]) {
          row.plan = objective.area;
          row.planTitle = run.title;
          if (run.reworkOf) row.rework = true;
          if (!consultant && task.id === "t1") row.role = run.roles[objective.id];
        }
      }
      this.samples.set(msg, {
        pid,
        session: agent.session,
        before: { ...agent.session.usage },
        row,
      });
    } catch (error) {
      console.error("[activity] Cannot start resource measurement", msg.id, error);
    }
  }

  retry(msg: Message) {
    const sample = this.samples.get(msg);
    if (sample) sample.row.retries++;
  }

  finish(msg: Message) {
    const sample = this.samples.get(msg);
    if (!sample) return;
    this.samples.delete(msg);
    const { pid, before, session, row } = sample;
    const after = session.usage;
    row.input = Math.max(0, after.input_tokens - before.input_tokens);
    row.output = Math.max(0, after.output_tokens - before.output_tokens);
    row.cacheRead = Math.max(0, after.cache_read_tokens - before.cache_read_tokens);
    row.cacheWrite = Math.max(0, after.cache_creation_tokens - before.cache_creation_tokens);
    row.durationMs = Math.max(0, Date.now() - msg.timestamp);
    for (const event of msg.events ?? []) if (event.kind === "tool_use") row.tools++;
    try {
      row.failures = msg.status === "error" ? 1 : 0;
      this.activity.recordUsage(pid, row);
      if (this.teams.get(pid)?.budgets) this.registry.changed(pid);
    } catch (error) {
      console.error("[activity] Cannot save resource measurement", msg.id, error);
    }
  }
}
