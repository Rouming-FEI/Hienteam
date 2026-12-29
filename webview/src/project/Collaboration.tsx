import { useEffect, useState } from "react";
import {
  memoryCategories,
  type CollaborationResult,
  type MemoryItem,
} from "../../../shared/collaboration";
import { Icon } from "../panels/Icon";
import { request } from "./usePlanDraft";
import type { WorkProps } from "./work";
import { GitCollaboration } from "./GitCollaboration";
import { Efficiency } from "./Efficiency";

const tabs = { memory: "共享记忆", git: "Git 协作", metrics: "效率统计" };
export type Execute = (input: Record<string, unknown>) => Promise<CollaborationResult | undefined>;
export function Collaboration(props: WorkProps) {
  const [tab, select] = useState<keyof typeof tabs>("memory");
  const [refresh, update] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<CollaborationResult>();
  const [draft, edit] = useState<Draft>();
  const projectId = props.project.id;
  const enabled = props.ready && !props.fixture;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    request<CollaborationResult>(
      "collaboration",
      { projectId, request: { op: tab } },
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("未能加载项目数据，请刷新重试。");
      });
    return () => controller.abort();
  }, [tab, refresh, projectId, enabled]);

  const execute: Execute = async (input) => {
    if (!enabled || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<CollaborationResult>("collaboration", {
        projectId,
        request: input,
      });
      if (result.items || result.trees) setData(result);
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  };
  function open(key: keyof typeof tabs) {
    if (key === tab && data) return;
    setData(undefined);
    setError("");
    select(key);
  }
  return (
    <section className="collab" aria-label="项目协作区">
      <header className="co-head">
        <nav aria-label="协作视图">
          {(Object.keys(tabs) as Array<keyof typeof tabs>).map((key) => (
            <button
              type="button"
              key={key}
              disabled={busy}
              aria-pressed={tab === key}
              onClick={() => open(key)}
            >
              {tabs[key]}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="home-button"
          aria-label="刷新协作数据"
          disabled={busy || !enabled}
          onClick={() => {
            setData(undefined);
            setError("");
            update((n) => n + 1);
          }}
        >
          <Icon name="reload" />
        </button>
      </header>
      <div className="co-scroll">
        {error && (
          <p className="co-warning" role="alert">
            {error}
          </p>
        )}
        {!enabled ? (
          <p>{props.fixture ? "请在本地演示中查看项目协作。" : "等待服务连接…"}</p>
        ) : !data ? (
          !error && <p role="status">正在读取{tabs[tab]}…</p>
        ) : tab === "memory" ? (
          <Memory
            items={data.items ?? []}
            execute={execute}
            busy={busy}
            draft={draft}
            edit={edit}
          />
        ) : tab === "git" ? (
          <GitCollaboration data={data} execute={execute} busy={busy} team={props.team} />
        ) : (
          data.metrics && <Efficiency metrics={data.metrics} />
        )}
      </div>
    </section>
  );
}

type Draft = Pick<MemoryItem, "category" | "title" | "body" | "pinned"> & {
  id?: string;
  version?: string;
};
function Memory({
  draft,
  edit,
  items,
  execute,
  busy,
}: {
  draft: Draft | undefined;
  edit: (draft: Draft | undefined) => void;
  items: MemoryItem[];
  execute: Execute;
  busy: boolean;
}) {
  const [query, search] = useState("");
  const [filter, choose] = useState("");
  const [remove, ask] = useState("");
  const latest = items.find((i) => i.id === draft?.id);
  const conflict = !!draft?.id && draft.version !== latest?.version;
  const visible = items.filter(
    (i) =>
      (!filter || i.category === filter) &&
      [i.title, i.body, i.source].join(" ").toLowerCase().includes(query.toLowerCase().trim()),
  );
  const change = (patch: Partial<Draft>) => {
    if (draft) edit({ ...draft, ...patch });
  };
  async function submit(draft: Draft) {
    if (await execute({ ...draft, op: "saveMemory" })) {
      edit(undefined);
      choose("");
      search("");
    }
  }

  async function removeEntry(i: MemoryItem) {
    if (await execute({ op: "deleteMemory", id: i.id, version: i.version })) ask("");
  }

  return (
    <>
      <div className="co-heading">
        <div>
          <h2>项目共享记忆</h2>
          <p>新加入的协作 Agent 会优先读取置顶记忆。目标、决策和 Markdown 笔记可按需查询。</p>
        </div>
        <button
          className="home-button home-primary"
          type="button"
          disabled={busy || !!draft}
          onClick={() => {
            ask("");
            edit({ category: "架构", title: "", body: "", pinned: false });
          }}
        >
          <Icon name="plus" />
          新增记忆
        </button>
      </div>
      {draft && (
        <fieldset className="co-editor" disabled={busy}>
          {conflict && (
            <div className="co-warning" role="alert">
              {latest ? (
                <>
                  <strong>记忆已更新，以下是当前版本</strong>
                  <p>
                    {latest.title} · {latest.category}
                    {latest.pinned ? " · 置顶" : ""}
                  </p>
                  <p>{latest.body}</p>
                  <button
                    type="button"
                    className="home-button"
                    onClick={() => change({ version: latest.version })}
                  >
                    基于新版继续编辑
                  </button>
                </>
              ) : (
                <>
                  <p>这条记忆已被删除，草稿仍保留。</p>
                  <button
                    type="button"
                    className="home-button"
                    onClick={() =>
                      edit({
                        title: draft.title,
                        body: draft.body,
                        pinned: draft.pinned,
                        category: draft.category,
                      })
                    }
                  >
                    转为新记忆
                  </button>
                </>
              )}
            </div>
          )}
          <div className="co-row">
            <input
              aria-label="记忆标题"
              maxLength={80}
              placeholder="记忆标题"
              value={draft.title}
              onChange={(e) => change({ title: e.target.value })}
            />
            <select
              aria-label="记忆分类"
              value={draft.category}
              onChange={(e) => change({ category: e.target.value as Draft["category"] })}
            >
              {memoryCategories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <textarea
            aria-label="记忆内容"
            value={draft.body}
            rows={5}
            maxLength={1500}
            placeholder="记录约定、适用范围或已验证的解决方案"
            onChange={(e) => change({ body: e.target.value })}
          />
          <div className="co-row">
            <label>
              <input
                type="checkbox"
                checked={draft.pinned}
                onChange={(e) => change({ pinned: e.target.checked })}
              />
              置顶
            </label>
            <button type="button" className="home-button" onClick={() => edit(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="home-button home-primary"
              disabled={conflict || !draft.title.trim() || !draft.body.trim()}
              onClick={() => void submit(draft)}
            >
              保存记忆
            </button>
          </div>
        </fieldset>
      )}
      <div className="co-row co-filter">
        <input
          type="search"
          aria-label="搜索记忆"
          placeholder="搜索标题、正文或来源"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="筛选记忆分类" value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="">全部分类 · {items.length}</option>
          {memoryCategories.map((c) => (
            <option key={c} value={c}>
              {c} · {items.filter((i) => i.category === c).length}
            </option>
          ))}
        </select>
      </div>
      {!visible.length && (
        <p className="work-note">{items.length ? "没有匹配的记忆" : "暂无共享记忆"}</p>
      )}
      <div className="co-grid">
        {visible.map((i) => (
          <article className="co-card" key={i.id}>
            <div className="co-row">
              <span className="co-tag">
                {i.pinned && <Icon name="pin" />}
                {i.category}
              </span>
              <small>
                {i.source === "手动" ? "手动记录" : i.source} ·{" "}
                {new Date(i.updatedAt).toLocaleDateString()}
              </small>
              {i.source === "手动" && (
                <div className="co-row">
                  <button
                    type="button"
                    className="work-link"
                    aria-label="编辑记忆"
                    disabled={!!draft || busy}
                    onClick={() => {
                      ask("");
                      edit(i);
                      document.querySelector(".co-scroll")?.scrollTo?.(0, 0);
                    }}
                  >
                    <Icon name="pen" />
                  </button>
                  <button
                    type="button"
                    className="work-link"
                    aria-label="删除记忆"
                    disabled={!!draft || busy}
                    onClick={() => ask(i.id)}
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              )}
            </div>
            <h3>{i.title}</h3>
            {i.body.length > 240 ? (
              <details>
                <summary>{i.body.slice(0, 100)}…</summary>
                <p>{i.body}</p>
              </details>
            ) : (
              <p>{i.body}</p>
            )}
            {remove === i.id && (
              <div className="co-row">
                <button type="button" className="home-button" onClick={() => ask("")}>
                  取消
                </button>
                <button
                  type="button"
                  className="home-button"
                  disabled={busy}
                  onClick={() => void removeEntry(i)}
                >
                  确认删除
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
