import { useEffect, useState } from "react";
import {
  budgetLabels,
  type BudgetRules,
  type BudgetUsage,
  type Counter,
} from "../../../shared/budget";
import { request } from "./usePlanDraft";
import "../styles/budget.css";

interface Catalog {
  models: { id: string; label: string }[];
  budgetUsage?: Record<string, BudgetUsage>;
}

const maximum = {
  tokens: Number.MAX_SAFE_INTEGER,
  minutes: 525600,
  failures: 10000,
  rework: 100,
  concurrency: 1000,
};

export function BudgetFields({
  rules,
  onChange,
  roles,
  projectId,
  enabled,
  scope,
  usage,
}: {
  rules: BudgetRules;
  onChange: (rules: BudgetRules) => void;
  roles: string[];
  projectId: string;
  enabled: boolean;
  scope?: string;
  usage?: BudgetUsage;
}) {
  const [catalog, load] = useState<Catalog>();
  const [error, fail] = useState("");
  const [revision, reload] = useState(0);
  const [open, expand] = useState(false);
  const fetchCatalog = enabled && (!!scope || open);
  useEffect(() => {
    if (!fetchCatalog) return;
    const controller = new AbortController();
    request<Catalog>("teamCatalog", { projectId }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        load(result);
        fail("");
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [fetchCatalog, projectId, revision]);
  const measured = usage ?? (scope ? catalog?.budgetUsage?.[scope] : undefined);
  function toggle(field: "models" | "roles", id: string) {
    const prior = rules[field] ?? [];
    const next = prior.includes(id) ? prior.filter((value) => value !== id) : [...prior, id];
    onChange({ ...rules, [field]: next, ...(field === "models" && !next.length && { roles: [] }) });
  }
  const options = new Map(catalog?.models.map((model) => [model.id, model.label]));
  for (const id of rules.models ?? []) if (!options.has(id)) options.set(id, id);
  return (
    <fieldset disabled={!enabled} className="budget-fields">
      <label>
        达到阈值时
        <select
          value={rules.mode}
          onChange={(e) => onChange({ ...rules, mode: e.target.value as BudgetRules["mode"] })}
        >
          <option value="observe">仅观察</option>
          <option value="alert">提醒，不限制</option>
          <option value="block">暂停新派发</option>
        </select>
      </label>
      <p>
        留空表示不限。统计已结束回复的输入与输出，不含缓存；失败只计任务回复错误，不计接口重试。单任务取最高值。
      </p>
      <div className="budget-counters">
        {(Object.keys(budgetLabels) as Counter[]).map((key) => {
          const value = measured?.[key];
          return (
            <label key={key}>
              <span>{budgetLabels[key]}</span>
              {scope && (
                <small>
                  当前{" "}
                  {value == null
                    ? "—"
                    : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}
                </small>
              )}
              <input
                type="number"
                min={1}
                max={maximum[key]}
                placeholder="不限"
                aria-label={budgetLabels[key]}
                value={rules[key] ?? ""}
                onChange={(e) =>
                  onChange({ ...rules, [key]: e.target.value ? Number(e.target.value) : undefined })
                }
              />
            </label>
          );
        })}
      </div>
      <details onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>高成本模型许可（已选 {rules.models?.length ?? 0} 个）</summary>
        <p>
          请指定需要限制的模型。不估算费用；选择模型后，只有许可角色可以使用，未选角色表示全部限制。
        </p>
        <div className="budget-choices">
          {[...options].map(([id, label]) => (
            <label key={id} title={id}>
              <input
                type="checkbox"
                checked={!!rules.models?.includes(id)}
                onChange={() => toggle("models", id)}
              />
              {label}
            </label>
          ))}
        </div>
        {!!rules.models?.length && (
          <>
            <strong>许可角色</strong>
            <div className="budget-choices">
              {[...new Set([...roles, ...(rules.roles ?? [])])].map((role) => (
                <label key={role}>
                  <input
                    type="checkbox"
                    checked={!!rules.roles?.includes(role)}
                    onChange={() => toggle("roles", role)}
                  />
                  {role}
                </label>
              ))}
            </div>
          </>
        )}
      </details>
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" className="btn-ghost" onClick={() => reload((n) => n + 1)}>
            重试读取
          </button>
        </p>
      )}
    </fieldset>
  );
}
