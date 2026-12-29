import { useState } from "react";
import type { ProjectMetrics, TaskMetric } from "../../../shared/collaboration";
import { lanes } from "./work";

const count = (value: number) => value.toLocaleString("zh-CN");
function time(ms: number | null) {
  if (ms === null) return "—";
  const seconds = Math.floor(ms / 1000);
  if (ms < 1000 && ms > 0) return "不足 1 秒";
  if (seconds < 60) return seconds + " 秒";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + " 分 " + (seconds % 60) + " 秒"
    : Math.floor(minutes / 60) + " 时 " + (minutes % 60) + " 分";
}
function summarize(tasks: TaskMetric[]) {
  const done = tasks.filter((t) => t.accepted);
  const reviewed = done.filter((t) => t.submissions > 0);
  const passed = reviewed.filter((t) => t.submissions === 1 && t.reworks === 0).length;
  const measured = done.flatMap((t) => (t.durationMs === null ? [] : [t.durationMs]));
  return {
    done: done.length,
    rate: reviewed.length ? Math.round((passed / reviewed.length) * 100) + "%" : "—",
    rework: reviewed.length
      ? (reviewed.reduce((sum, t) => sum + t.reworks, 0) / reviewed.length).toFixed(1)
      : "—",
    average: time(
      measured.length ? measured.reduce((sum, d) => sum + d, 0) / measured.length : null,
    ),
  };
}
function StatsTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: { key: string; values: (string | number)[] }[];
}) {
  return (
    <div className="co-table">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.values.map((value, i) => (
                <td key={columns[i]} data-column={columns[i]}>
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Efficiency({ metrics }: { metrics: ProjectMetrics }) {
  const [role, choose] = useState("");
  const [models, group] = useState(false);
  const tasks = metrics.tasks.filter((t) => !role || t.role === role);
  const { done, rate, rework, average } = summarize(tasks);
  const groups = new Map<
    string,
    { name: string; delivered: TaskMetric[]; elapsed: number | null }
  >();
  function participant(person: Pick<TaskMetric, "agent" | "model" | "sessionId">) {
    const key = models ? person.model : (person.sessionId ?? person.agent);
    let row = groups.get(key);
    if (!row) {
      row = { name: models ? person.model : person.agent, delivered: [], elapsed: null };
      groups.set(key, row);
    }
    return row;
  }
  for (const t of tasks) {
    participant(t).delivered.push(t);
    for (const person of t.contributions ?? [t]) {
      if (person.durationMs === null) continue;
      const row = participant(person);
      row.elapsed = (row.elapsed ?? 0) + person.durationMs;
    }
  }
  const total = (key: "input" | "output" | "cacheRead" | "cacheWrite" | "turns") =>
    metrics.usage.reduce((sum, u) => sum + u[key], 0);
  return (
    <>
      <div className="co-heading">
        <div>
          <h2>任务效率</h2>
          <p>按已验收任务统计，耗时只累计执行中的时间。缺少完整记录的指标显示为 —。</p>
        </div>
        <select value={role} aria-label="统计角色" onChange={(e) => choose(e.target.value)}>
          <option value="">全部角色</option>
          {[...new Set(metrics.tasks.map((t) => t.role))].map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </div>
      <div className="co-numbers">
        <div>
          已验收<strong>{done}</strong>
        </div>
        <div>
          一次通过率<strong>{rate}</strong>
        </div>
        <div>
          平均返工次数<strong>{rework}</strong>
        </div>
        <div>
          平均执行耗时<strong>{average}</strong>
        </div>
      </div>
      <section className="co-block">
        <div className="co-row">
          <h3>交付表现</h3>
          <nav aria-label="统计分组">
            <button type="button" aria-pressed={!models} onClick={() => group(false)}>
              按 Agent
            </button>
            <button type="button" aria-pressed={models} onClick={() => group(true)}>
              按模型
            </button>
          </nav>
        </div>
        {!!tasks.length && (
          <p>验收和返工按最终交付者统计。参与耗时按每次分配分别累计，含执行中的任务。</p>
        )}
        {tasks.length ? (
          <StatsTable
            columns={[models ? "模型" : "Agent", "已验收", "一次通过率", "平均返工", "参与耗时"]}
            rows={[...groups].map(([key, row]) => {
              const s = summarize(row.delivered);
              return {
                key,
                values: [row.name, s.done, s.rate, s.rework, time(row.elapsed)],
              };
            })}
          />
        ) : (
          <p>任务开始执行后，这里会显示交付记录。</p>
        )}
      </section>
      {!!tasks.length && (
        <section className="co-block">
          <h3>任务明细</h3>
          <StatsTable
            columns={["任务", "角色", "Agent / 模型", "状态", "返工", "执行耗时"]}
            rows={tasks.map((t) => ({
              key: t.key,
              values: [
                t.title,
                t.role,
                t.agent + " · " + t.model,
                t.accepted ? "已验收" : (lanes[t.state as keyof typeof lanes] ?? t.state),
                t.reworks,
                time(t.durationMs),
              ],
            }))}
          />
        </section>
      )}
      {metrics.historical > 0 && (
        <p>全项目另有 {metrics.historical} 个已完成任务缺少验收记录，未计入交付表现。</p>
      )}
      <section className="co-block">
        <div className="co-row">
          <h3>项目 Token 用量</h3>
          <small>全部角色 · 包含归档会话 · {count(total("turns"))} 轮</small>
        </div>
        <div className="co-numbers">
          <div>
            输入 + 输出<strong>{count(total("input") + total("output"))}</strong>
          </div>
          <div>
            输入<strong>{count(total("input"))}</strong>
          </div>
          <div>
            输出<strong>{count(total("output"))}</strong>
          </div>
          <div>
            缓存读取 / 写入
            <strong>
              {count(total("cacheRead"))} / {count(total("cacheWrite"))}
            </strong>
          </div>
        </div>
        {!!metrics.usage.length && (
          <StatsTable
            columns={["会话", "输入", "输出", "缓存读取", "缓存写入", "轮次"]}
            rows={metrics.usage.map((u) => ({
              key: u.id,
              values: [
                u.name,
                count(u.input),
                count(u.output),
                count(u.cacheRead),
                count(u.cacheWrite),
                count(u.turns),
              ],
            }))}
          />
        )}
      </section>
    </>
  );
}
