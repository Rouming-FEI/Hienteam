import { isReviewRunning } from "../../../shared/review";
import type { Project, Workspace } from "../state/useServer";
import { isBroken } from "./board";

interface Entry {
  key: string;
  project: string;
  text: string;
  updatedAt: number;
}

interface Reply extends Entry {
  workspaceId: string;
}

interface BoardItem extends Entry {
  projectId: string;
  objectiveId: string;
  objective: string;
  worker?: string;
  taskId?: string;
  decisionId?: string;
}

export type InboxItem = Reply | BoardItem;
export interface Inbox {
  count: number;
  unreadable: number;
  reply: Reply[];
  decide: BoardItem[];
  review: BoardItem[];
}

function newestFirst(a: Entry, b: Entry) {
  return b.updatedAt - a.updatedAt || a.key.localeCompare(b.key);
}

// Keep the board scan independent of workspace changes on every streamed message.
export function createInboxSelector(projects: Project[]) {
  const live = new Map(projects.filter((p) => p.archivedAt == null).map((p) => [p.id, p]));
  const decide: BoardItem[] = [];
  const review: (BoardItem & { session?: string })[] = [];
  let unreadable = 0;

  for (const project of live.values()) {
    for (const o of project.objectives) {
      if (o.archived) continue;
      if (isBroken(o)) {
        unreadable++;
        continue;
      }
      if (o.status !== "active") continue;
      const base = {
        projectId: project.id,
        project: project.name,
        objectiveId: o.id,
        objective: o.title,
        updatedAt: o.updatedAt,
      };
      for (const d of o.decisions) {
        if (!d.outcome) {
          decide.push({
            ...base,
            key: JSON.stringify(["decide", project.id, o.id, d.id]),
            text: d.question,
            decisionId: d.id,
          });
        }
      }
      for (const t of o.tasks) {
        if (t.state !== "review" || isReviewRunning(project.team?.reviews?.[o.id + "/" + t.id]))
          continue;
        review.push({
          ...base,
          key: JSON.stringify(["review", project.id, o.id, t.id]),
          taskId: t.id,
          text:
            (project.team?.trees?.[o.id + "/" + t.id]?.phase === "pending" ? "待合并 · " : "") +
            t.text,
          session: t.session,
        });
      }
    }
  }
  decide.sort(newestFirst);
  review.sort(newestFirst);

  return (workspaces: Workspace[]): Inbox => {
    const workers = new Map<string, Workspace>();
    const reply: Reply[] = [];
    for (const w of workspaces) {
      const link = w.projectLink;
      if (w.archivedAt != null || link?.role !== "worker" || link.unreported) continue;
      const project = live.get(link.projectId);
      if (!project || workers.has(w.id)) continue;
      workers.set(w.id, w);
      if (!w.awaitsUser) continue;
      reply.push({
        key: w.id,
        workspaceId: w.id,
        project: project.name,
        text: w.name,
        updatedAt: w.lastMessageAt ?? w.createdAt,
      });
    }
    return {
      count: reply.length + decide.length + review.length,
      unreadable,
      reply: reply.sort(newestFirst),
      decide,
      review: review.map((item) => {
        const w = item.session && workers.get(item.session);
        return w && w.projectLink?.projectId === item.projectId
          ? { ...item, worker: w.name }
          : item;
      }),
    };
  };
}
