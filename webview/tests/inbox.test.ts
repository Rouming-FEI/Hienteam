import { describe, expect, it } from "vitest";
import { MOCK_PROJECTS, MOCK_PROJECT_WORKSPACES } from "../src/dev/mockData";
import { createInboxSelector } from "../src/project/inbox";
import type { Objective, Project, Workspace } from "../src/state/useServer";

const project = MOCK_PROJECTS[0];
const objective = project.objectives[0] as Objective;
const worker: Workspace = { ...MOCK_PROJECT_WORKSPACES[1], awaitsUser: true };
const collectInbox = (projects: Project[], workspaces: Workspace[]) =>
  createInboxSelector(projects)(workspaces);

describe("project inbox", () => {
  it("keeps repeated item ids distinct without counting unread or background work", () => {
    const inbox = collectInbox(MOCK_PROJECTS, MOCK_PROJECT_WORKSPACES);
    expect(inbox.count).toBe(6);
    expect(inbox.reply).toHaveLength(0);
    expect(new Set(inbox.decide.map((row) => row.key)).size).toBe(5);
    expect(inbox.review).toHaveLength(1);
    expect(inbox.review[0].worker).toBe(MOCK_PROJECT_WORKSPACES[2].name);
  });

  it("counts a worker once if the same workspace is delivered twice", () => {
    const inbox = collectInbox([project], [worker, { ...worker }]);
    expect(inbox.reply.map((row) => row.workspaceId)).toEqual([worker.id]);
  });

  it("prioritizes longer waits, omitting hidden projects, leads and private sessions", () => {
    const other: Project = { ...project, id: "second", objectives: [] };
    const second: Workspace = {
      ...worker,
      id: "recent",
      lastMessageAt: 200,
      projectLink: { role: "worker", projectId: other.id },
    };
    const workspaces: Workspace[] = [
      { ...worker, lastMessageAt: 100 },
      second,
      { ...second, id: "old", archivedAt: 10 },
      { ...second, id: "missing", projectLink: { role: "worker", projectId: "gone" } },
      { ...second, id: "lead", projectLink: { role: "lead", projectId: other.id } },
      { ...second, id: "private", projectLink: { ...second.projectLink!, unreported: true } },
      { ...second, id: "ordinary", projectLink: undefined, unread: 5 },
    ];
    const inbox = collectInbox([project, other], workspaces);
    expect(inbox.reply.map((row) => row.workspaceId)).toEqual([worker.id, "recent"]);
    expect(collectInbox([{ ...project, archivedAt: 10 }, other], workspaces).count).toBe(1);
  });

  it("keeps reviews without workers, includes blocked objectives and identifies unreadable ones", () => {
    const active: Objective = {
      ...objective,
      dependsOn: ["unresolved"],
      tasks: [
        ...objective.tasks,
        { id: "r1", state: "review", text: "first", session: worker.id },
        { id: "r2", state: "review", text: "second", session: "gone" },
      ],
    };
    const inbox = collectInbox(
      [
        {
          ...project,
          objectives: [
            active,
            { ...active, id: "later", status: "later" },
            { ...active, id: "archived", archived: true },
            { ...active, id: "done", status: "done" },
            { ...active, id: "dropped", status: "dropped" },
            { id: "invalid", error: "unreadable" },
          ],
        },
      ],
      [{ ...worker, archivedAt: 10 }],
    );
    expect(inbox.unreadable).toBe(1);
    expect(inbox.count).toBe(4);
    expect(inbox.alert[0]).toMatchObject({ objectiveId: "invalid", projectId: project.id });
    expect(inbox.decide).toHaveLength(1);
    expect(inbox.review.map((row) => [row.text, row.worker])).toEqual([
      ["first", undefined],
      ["second", undefined],
    ]);
  });

  it("separates pending merges and prioritizes actual holds over routine retries", () => {
    const o: Objective = {
      ...objective,
      tasks: [{ id: "t1", state: "todo", text: "fix" }],
      decisions: [],
    };
    const merge: Objective = {
      ...o,
      id: "core/y",
      tasks: [{ id: "t1", state: "review", text: "merge" }],
    };
    const retry: Objective = { ...o, id: "core/z", dependsOn: [o.id] };
    const inbox = collectInbox(
      [
        {
          ...project,
          objectives: [o, merge, retry],
          team: {
            config: { roles: [], name: "demo", concurrency: 1 },
            workers: {},
            paused: false,
            runs: {
              [o.area]: {
                automatic: true,
                roles: {},
                profiles: [],
                held: { [o.id]: "自动恢复次数已用尽" },
                starts: { [retry.id]: { count: 1, updatedAt: 1, at: 1 } },
              },
            },
            trees: {
              "core/y/t1": {
                phase: "pending",
                cwd: "wt",
                target: "main",
                base: "abc",
                branch: "feat",
              },
            },
          },
        },
      ],
      [],
    );
    expect(inbox.count).toBe(2);
    expect(inbox.alert[0]).toMatchObject({ objectiveId: o.id, impact: 1, view: "tasks" });
    expect(inbox.merge[0].text).toBe("merge");
    expect(inbox.review).toEqual([]);
  });
});
