type Work = {
  tasks: { state: string }[];
  decisions: { outcome?: string }[];
};

export function finishedTasks(o: Work) {
  return (
    o.tasks.some((t) => t.state === "done") &&
    o.tasks.every((t) => t.state === "done" || t.state === "dropped")
  );
}

export function hasAssignment(
  objectives: readonly (
    | { error: string }
    | {
        archived?: boolean;
        status: string;
        tasks: { state: string; session?: string }[];
      }
  )[],
  sessionId: string,
) {
  return objectives.some(
    (o) =>
      !("error" in o) &&
      !o.archived &&
      (o.status === "active" || o.status === "later") &&
      o.tasks.some((t) => t.state === "doing" && t.session === sessionId),
  );
}

export function complete(o: Work) {
  return finishedTasks(o) && o.decisions.every((d) => !!d.outcome);
}
