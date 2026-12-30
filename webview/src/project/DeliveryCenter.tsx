import { useState } from "react";
import { TaskDetail } from "./TaskDetail";
import type { WorkProps, WorkItem } from "./work";
import { useProjectValue } from "./ViewPosition";
export function DeliveryCenter({ items, ...props }: WorkProps & { items: WorkItem[] }) {
  const { project, onBoard } = props;
  const [filter, select] = useProjectValue(project.id, "deliveries", "全部");
  const [selected, open] = useState("");
  const deliveries = items
    .filter(({ task }) => task.state === "review" || task.state === "done")
    .map((item) => {
      const { objective, task } = item;
      const id = objective.id + "/" + task.id;
      const tree = project.team?.trees?.[id];
      const status =
        tree?.phase === "pending" ? "待合并" : task.state === "review" ? "待验收" : "已交付";
      return { id, item, tree, status };
    })
    .sort((a, b) => Number(a.status === "已交付") - Number(b.status === "已交付"));
  const shown = deliveries.filter((d) => filter === "全部" || filter === d.status);
  const detail = deliveries.find((d) => d.id === selected);
  return (
    <section className="ops" aria-label="交付列表">
      <header>
        <h2>交付列表</h2>
        <div className="ops-actions">
          {["全部", "待验收", "待合并", "已交付"].map((key) => (
            <button
              className="home-button"
              aria-pressed={key === filter}
              key={key}
              onClick={() => select(key)}
            >
              {key} · {deliveries.filter((d) => key === "全部" || d.status === key).length}
            </button>
          ))}
        </div>
      </header>
      {!shown.length && <p>暂无符合条件的交付。Worker 提交结果后会出现在这里。</p>}
      {shown.map(({ id, item: { objective, task }, tree, status }) => (
        <article key={id}>
          <div className="ops-actions">
            <strong>{status}</strong>
            <b>{task.text}</b>
          </div>
          <p>
            {objective.title}
            {tree && " · " + tree.branch}
            {tree?.phase === "merged" && " · 已合并"}
          </p>
          <div className="ops-actions">
            <button className="work-link" onClick={() => open(id)}>
              交付详情与差异
            </button>
            {status !== "已交付" && (
              <button
                className="home-button"
                disabled={!props.ready}
                onClick={() => onBoard(project.id, objective.id, task.id)}
              >
                {status === "待验收" ? "去验收" : "检查合并"}
              </button>
            )}
          </div>
        </article>
      ))}
      {detail && <TaskDetail {...props} item={detail.item} close={() => open("")} />}
    </section>
  );
}
