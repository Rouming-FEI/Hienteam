import { planLayers, type PlanStep } from "../../../shared/execution-plan";
import { intakeLimits, type PlanScopes, type StepScope } from "../../../shared/intake";
import type { IntakeDraft } from "./IntakeClient";
import "./Intake.css";

function roots(value: string) {
  const paths = value
    .split(/[,，;；\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return paths.map((path) => {
    const parts: string[] = [];
    for (const part of path.replaceAll("\\", "/").split("/")) {
      if (part.includes("*") || part.includes("?")) break;
      if (!part || part === ".") continue;
      if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
      else parts.push(part);
    }
    return parts.join("/") || ".";
  });
}

export function scopeOverlaps(steps: PlanStep[], scopes: PlanScopes) {
  const layers = planLayers(steps);
  if (!layers) return [];
  const ancestors = new Map<string, Set<string>>();
  const paths = new Map<string, string[]>();
  for (const layer of layers) {
    for (const step of layer) {
      const earlier = new Set(step.dependsOn);
      for (const id of step.dependsOn) for (const dep of ancestors.get(id)!) earlier.add(dep);
      ancestors.set(step.id, earlier);
      paths.set(step.id, roots(scopes[step.id]?.paths ?? ""));
    }
  }
  const conflicts: { left: string; right: string; path: string }[] = [];
  for (const [i, { id: left }] of steps.entries()) {
    for (let j = i + 1; j < steps.length; j++) {
      const right = steps[j].id;
      if (ancestors.get(left)!.has(right) || ancestors.get(right)!.has(left)) continue;
      const shared = new Set<string>();
      for (const a of paths.get(left)!) {
        for (const b of paths.get(right)!) {
          if (a === "." || a === b || b.startsWith(a + "/")) shared.add(a);
          else if (b === "." || a.startsWith(b + "/")) shared.add(b);
        }
      }
      if (shared.size) conflicts.push({ left, right, path: [...shared].join("、") });
    }
  }
  return conflicts;
}
export function ScopeEditor({ draft }: { draft: IntakeDraft }) {
  const { plan, intake, update } = draft;
  if (!plan) return null;
  const scopes = intake?.scopes ?? {};
  const conflicts = scopeOverlaps(plan.steps, scopes);
  function change(id: string, patch: StepScope) {
    update({ intake: { ...intake, scopes: { ...scopes, [id]: { ...scopes[id], ...patch } } } });
  }
  return (
    <details className="scope-editor">
      <summary>
        文件范围与验收标准
        {!!conflicts.length && <strong> · {conflicts.length} 处并行重叠</strong>}
      </summary>
      <p>填写文件或目录，用逗号分隔。范围和验收标准会随任务发给 Worker。</p>
      {plan.steps.map(({ id, text }, index) => {
        const n = index + 1;
        const scope = scopes[id];
        return (
          <div className="scope-entry" key={id}>
            <span className="clip" title={text}>
              {n} · {text || "未命名任务"}
            </span>
            <div className="scope-fields">
              <input
                aria-label={`文件范围 ${n}`}
                maxLength={intakeLimits.paths}
                placeholder="文件范围，如 src/api, tests/auth.ts"
                value={scope?.paths ?? ""}
                onChange={(e) => change(id, { paths: e.target.value, parallel: false })}
              />
              <input
                aria-label={`负责人 ${n}`}
                maxLength={intakeLimits.owner}
                placeholder="范围负责人"
                list="plan-roles"
                value={scope?.owner ?? ""}
                onChange={(e) => change(id, { owner: e.target.value })}
              />
            </div>
            <input
              aria-label={`验收标准 ${n}`}
              maxLength={intakeLimits.criteria}
              placeholder="验收标准，如覆盖断网重试"
              value={scope?.criteria ?? ""}
              onChange={(e) => change(id, { criteria: e.target.value })}
            />
          </div>
        );
      })}
      {conflicts.map(({ left, right, path }) => {
        const a = plan.steps.findIndex((s) => s.id === left);
        const b = plan.steps.findIndex((s) => s.id === right);
        const parallel = !!(scopes[left].parallel && scopes[right].parallel);
        const owner =
          scopes[left].owner && scopes[left].owner === scopes[right].owner
            ? scopes[left].owner
            : "";
        function resolve(patch: StepScope) {
          update({
            intake: {
              ...intake,
              scopes: {
                ...scopes,
                [left]: { ...scopes[left], ...patch },
                [right]: { ...scopes[right], ...patch },
              },
            },
          });
        }
        return (
          <div key={left + right} className="intake-row scope-overlap">
            <strong>
              任务 {a + 1} 与 {b + 1} · {path}
            </strong>
            <button
              className="home-button"
              type="button"
              onClick={() =>
                update({
                  plan: {
                    ...plan,
                    steps: plan.steps.map((s) =>
                      s.id === right ? { ...s, dependsOn: [...s.dependsOn, left] } : s,
                    ),
                  },
                })
              }
            >
              改为串行
            </button>
            <label>
              共同负责人
              <input
                value={owner}
                maxLength={intakeLimits.owner}
                list="plan-roles"
                onChange={(e) => resolve({ owner: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={parallel}
                onChange={(e) => resolve({ parallel: e.target.checked })}
              />
              保留并行
            </label>
          </div>
        );
      })}
    </details>
  );
}
