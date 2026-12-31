import { useState } from "react";
import type { CycleMetric } from "../../../shared/budget";
import type { ProjectMetrics, ResourceUsage, TaskMetric } from "../../../shared/collaboration";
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

const dimensions = {
  project: "项目",
  plan: "计划",
  objective: "目标",
  task: "任务",
  role: "角色",
  agent: "参与者",
  model: "模型",
  phase: "重试与返工",
};
type Dimension = keyof typeof dimensions;

function bucket(row: ResourceUsage, by: Dimension): [string, string] {
  const unassigned = row.shared ? "多任务共享" : "未关联任务";
  switch (by) {
    case "project":
      return ["project", "项目合计"];
    case "plan":
      return row.plan
        ? [row.plan, row.planTitle ? `${row.planTitle} · ${row.plan}` : row.plan]
        : row.key
          ? ["outside", "计划外任务"]
          : [unassigned, unassigned];
    case "objective":
      return row.key && row.objectiveId
        ? [row.objectiveId, `${row.objectiveTitle} · ${row.objectiveId}`]
        : [unassigned, unassigned];
    case "task":
      return row.key ? [row.key, `${row.title} · ${row.key}`] : [unassigned, unassigned];
    case "agent":
      return [row.sessionId, `${row.agent} · ${row.sessionId}`];
    case "model":
    case "role":
      return [row[by], row[by]];
    case "phase": {
      const retry = row.recovery || row.retries > 0;
      const phase = row.rework ? (retry ? "返工重试" : "返工") : retry ? "含重试" : "常规执行";
      return [phase, phase];
    }
  }
}

function Resources({ rows, role }: { rows: ResourceUsage[]; role: string }) {
  const [by, group] = useState<Dimension>("project");
  const [scope, filter] = useState("");
  const groups = new Map<string, { name: string; total: ResourceUsage }>();
  for (const row of rows) {
    if (role && role !== row.role) continue;
    if (scope === "rework" && !row.rework) continue;
    if (scope === "retry" && !row.retries && !row.recovery) continue;
    const [key, name] = bucket(row, by);
    const total = groups.get(key)?.total;
    if (!total) {
      groups.set(key, { name, total: { ...row } });
      continue;
    }
    total.input += row.input;
    total.output += row.output;
    total.cacheRead += row.cacheRead;
    total.cacheWrite += row.cacheWrite;
    total.tools += row.tools;
    total.retries += row.retries;
    total.durationMs += row.durationMs;
  }
  return (
    <section className="co-block co-resources" aria-label="资源归属">
      <div className="co-row">
        <h3>资源归属</h3>
        <select
          aria-label="资源分组"
          value={by}
          onChange={(e) => group(e.target.value as Dimension)}
        >
          {Object.entries(dimensions).map(([key, name]) => (
            <option key={key} value={key}>
              按{name}
            </option>
          ))}
        </select>
        <select aria-label="资源范围" value={scope} onChange={(e) => filter(e.target.value)}>
          <option value="">全部回复</option>
          <option value="retry">含重试的回复</option>
          <option value="rework">仅返工</option>
        </select>
      </div>
      <p>
        按回复开始时的角色和模型归属，耗时为已结束回复的累计时间。多任务共享不分摊，历史用量不倒推。
        重试含任务恢复和接口重试；接口重试无法拆分用量，按整条回复统计。
      </p>
      {groups.size ? (
        <StatsTable
          columns={[dimensions[by], "输入 + 输出", "缓存读 / 写", "耗时", "工具调用", "重试"]}
          rows={[...groups].map(([key, { name, total: t }]) => {
            const measured = t.input + t.output + t.cacheRead + t.cacheWrite > 0;
            return {
              key,
              values: [
                name,
                measured ? count(t.input + t.output) : "—",
                measured ? `${count(t.cacheRead)} / ${count(t.cacheWrite)}` : "—",
                time(t.durationMs),
                count(t.tools),
                count(t.retries),
              ],
            };
          })}
        />
      ) : (
        <p>当前范围没有可归属的回复。</p>
      )}
    </section>
  );
}

const durations = {
  total: "总周期",
  execution: "执行中",
  dependency: "等待依赖",
  dispatch: "等待派发",
  decision: "等待决策",
  review: "等待验收",
  merge: "等待合并",
  recovery: "恢复回复",
  rework: "返工执行",
};

function Cycles({ tasks, cycles }: { tasks: TaskMetric[]; cycles: ProjectMetrics["cycles"] }) {
  const samples: CycleMetric[] = [];
  let accepted = 0;
  let reviewed = 0;
  let passed = 0;
  for (const task of tasks) {
    if (!task.accepted) continue;
    accepted++;
    const cycle = cycles?.[task.key];
    if (!cycle) continue;
    samples.push(cycle);
    if (cycle.firstPass === null) continue;
    reviewed++;
    if (cycle.firstPass) passed++;
  }
  return (
    <section className="co-block" aria-label="交付周期">
      <div className="co-row">
        <h3>交付周期</h3>
        <span>首次交付成功 {reviewed ? `${passed} / ${reviewed}` : "—"}</span>
      </div>
      <p>
        从任务创建到验收或合并。依赖与派发统计首次开工前的等待，决策按目标计算。
        恢复只计已结束的恢复回复，返工和等待可能与执行重叠，各项不可相加。
      </p>
      <StatsTable
        columns={["阶段", "平均耗时", "已记录 / 已验收"]}
        rows={(Object.keys(durations) as (keyof typeof durations)[]).map((key) => {
          let total = 0;
          let n = 0;
          for (const sample of samples) {
            const ms = sample[key];
            if (ms === null) continue;
            total += ms;
            n++;
          }
          return {
            key,
            values: [durations[key], time(n ? total / n : null), `${n} / ${accepted}`],
          };
        })}
      />
    </section>
  );
}

export function Efficiency({ metrics }: { metrics: ProjectMetrics }) {
  const [role, choose] = useState("");
  const roles = new Set(metrics.tasks.map((task) => task.role));
  for (const row of metrics.resources ?? []) roles.add(row.role);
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
          {[...roles].map((r) => (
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
      {done > 0 && <Cycles tasks={tasks} cycles={metrics.cycles} />}
      {metrics.resources && <Resources rows={metrics.resources} role={role} />}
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
