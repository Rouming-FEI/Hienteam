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

export function complete(o: Work) {
  return finishedTasks(o) && o.decisions.every((d) => !!d.outcome);
}
