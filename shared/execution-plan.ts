export interface PlanStep {
  direct?: boolean;
  id: string;
  text: string;
  role: string;
  dependsOn: string[];
}

export interface ExecutionPlan {
  title: string;
  steps: PlanStep[];
}

export const planLimits = { steps: 16, requirement: 2000, role: 40, title: 60, text: 200 };

// One layer contains the tasks that can start together once earlier layers finish.
export function planLayers(steps: PlanStep[]): PlanStep[][] | null {
  const ids = new Set(steps.map((t) => t.id));
  if (ids.size !== steps.length || !steps.length) return null;
  const done = new Set<string>();
  const layers: PlanStep[][] = [];
  while (done.size < steps.length) {
    const next = steps.filter((t) => !done.has(t.id) && t.dependsOn.every((id) => done.has(id)));
    if (!next.length) return null;
    layers.push(next);
    for (const t of next) done.add(t.id);
  }
  return layers;
}
