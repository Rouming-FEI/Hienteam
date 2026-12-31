import { useState } from "react";
import type {
  CollaborationResult,
  Patch,
  MergePreview,
  RecyclePreview,
} from "../../../shared/collaboration";
import type { WorkProps } from "./work";
import type { Execute } from "./Collaboration";
import { agentState } from "../workspace/agents";
import { Icon } from "../panels/Icon";

interface Props {
  data: CollaborationResult;
  execute: Execute;
  busy: boolean;
  team: WorkProps["team"];
}
function Files({ files, overlaps = [] }: { files: string[]; overlaps?: string[] }) {
  if (!files.length) return null;
  return (
    <details>
      <summary>{files.length} 个文件</summary>
      <ul className="co-files">
        {files.map((f) => (
          <li key={f} className={overlaps.includes(f) ? "co-warning" : ""}>
            {f}
          </li>
        ))}
      </ul>
    </details>
  );
}
function Compare({ data, execute, busy }: Omit<Props, "team">) {
  const trees = data.trees?.filter((t) => !t.error) ?? [];
  const accepted = data.accepted ?? [];
  const options = [...accepted, ...trees];
  const [left, setLeft] = useState(options[0]?.key ?? "");
  const [right, setRight] = useState(options[1]?.key ?? "");
  const [patches, show] = useState<Patch[]>([]);
  if (!options.length) return null;
  function picker(label: string, key: string, choose: (v: string) => void) {
    return (
      <select
        disabled={busy}
        aria-label={label}
        value={key}
        onChange={(e) => {
          choose(e.target.value);
          show([]);
        }}
      >
        {!key && <option value="">选择对照版本</option>}
        {!!accepted.length && (
          <optgroup label="已验收">
            {accepted.map((a) => (
              <option value={a.key} key={a.key}>
                {a.title} · {a.branch} · {a.head.slice(0, 8)}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="当前工作树">
          {trees.map((t) => (
            <option value={t.key} key={t.key}>
              {t.branch} · {t.head.slice(0, 8)}
            </option>
          ))}
        </optgroup>
      </select>
    );
  }
  async function compare() {
    show([]);
    const first = await execute({ op: "diff", key: left });
    if (!first?.patch) return;
    const second = right ? await execute({ op: "diff", key: right }) : undefined;
    if (second?.patch) show([first.patch, second.patch]);
    else if (!right) show([first.patch]);
  }

  return (
    <section className="co-block">
      <h3>差异对比</h3>
      <div className="co-row co-filter">
        {picker("左侧版本", left, setLeft)}
        {picker("右侧版本", right, setRight)}
        <button
          className="home-button"
          type="button"
          disabled={busy || !left || left === right}
          onClick={() => void compare()}
        >
          {right ? "对比差异" : "查看差异"}
        </button>
      </div>
      <div className="co-grid">
        {patches.map((p, i) => (
          <article className="co-card" key={i}>
            <h3>
              {p.title} · {p.head.slice(0, 8)}
            </h3>
            <pre>{p.diff || "没有可展示的差异"}</pre>
            {p.truncated && <small>差异较长，仅展示部分内容。</small>}
          </article>
        ))}
      </div>
    </section>
  );
}
function unavailable(w: WorkProps["team"][number]) {
  if (w.awaitsUser) return " · 等待回复";
  if (!w.agents.length || w.agents.some((a) => agentState(a) !== "idle")) return " · 暂不可用";
  return "";
}

export function GitCollaboration({ data, execute, busy, team }: Props) {
  const { trees = [], accepted = [], overlaps = [] } = data;
  const workers = team.filter(
    (w) => w.projectLink?.role === "worker" && !w.projectLink.isolated && !w.projectLink.unreported,
  );
  const [to, select] = useState("");
  const [text, edit] = useState("");
  const [notice, report] = useState("");
  const [merged, confirm] = useState("");
  const [cleanup, ask] = useState<RecyclePreview>();
  async function preflight(key: string) {
    ask(undefined);
    confirm("");
    const result = await execute({ op: "recyclePreview", key });
    if (result?.recycle?.key === key) ask(result.recycle);
  }
  async function recycle({ key, version }: RecyclePreview) {
    ask(undefined);
    const result = await execute({ op: "recycle", key, version });
    if (result?.message) {
      confirm(result.message);
      await execute({ op: "git" });
    }
  }
  const [preview, show] = useState<MergePreview & { key: string }>();
  async function notify() {
    const result = await execute({ op: "notify", sessionId: to, text });
    if (result?.message) {
      report(result.message);
      edit("");
    }
  }

  async function inspect(key: string) {
    show(undefined);
    confirm("");
    const result = await execute({ op: "preview", key });
    if (result?.preview) show({ ...result.preview, key });
  }

  async function merge(key: string, version: string) {
    const result = await execute({
      op: "merge",
      key,
      version,
    });
    show(undefined);
    if (result?.message) {
      confirm(result.message);
      await execute({ op: "git" });
    }
  }

  return (
    <>
      <div className="co-heading">
        <div>
          <h2>分支与工作树</h2>
          <p>对照项目分支的共同祖先，包含当前未提交的改动。文件重叠仅提示可能冲突。</p>
        </div>
      </div>
      {!!overlaps.length && (
        <div className="co-warning">
          <strong>重叠文件 · {overlaps.length}</strong>
          <div>{overlaps.join("、")}</div>
        </div>
      )}
      {!trees.length && <p className="work-note">未找到可用的 Git 工作树。</p>}
      <div className="co-grid">
        {trees.map((t) => (
          <article className="co-card" key={t.key}>
            <div className="co-row">
              <h3>
                <Icon name="branch" /> {t.branch}
              </h3>
              <small>{t.head.slice(0, 8)}</small>
              {!t.error && (
                <span className={"co-tag" + (t.dirty ? " is-dirty" : "")}>
                  {t.dirty ? t.dirty + " 项未提交" : "干净"}
                </span>
              )}
            </div>
            <p className="co-path">{t.cwd}</p>
            {t.error ? (
              <p>{t.error}</p>
            ) : (
              <>
                <p>
                  {t.sessions.join("、") || "暂无关联 Worker"} · ↑ {t.ahead} ↓ {t.behind}
                </p>
                {t.sessions.length > 1 && (
                  <small className="co-warning">多个 Worker 共用目录，差异包含所有人的改动。</small>
                )}
                {!!t.tasks.length && <p>关联任务 · {t.tasks.join("、")}</p>}
                <Files files={t.files} overlaps={overlaps} />
              </>
            )}
          </article>
        ))}
      </div>
      <section className="co-block">
        <h3>定向协作</h3>
        {!workers.length ? (
          <p>加入协作 Worker 后可向指定会话发送请求。</p>
        ) : (
          <div className="co-row co-filter">
            <select
              aria-label="协作对象"
              disabled={busy}
              value={to}
              onChange={(e) => {
                select(e.target.value);
                report("");
              }}
            >
              <option value="">选择 Worker</option>
              {workers.map((w) => (
                <option value={w.id} key={w.id} disabled={!!unavailable(w)}>
                  {w.name}
                  {unavailable(w)}
                </option>
              ))}
            </select>
            <input
              aria-label="协作内容"
              disabled={busy}
              placeholder="说明需要对方配合的事项"
              value={text}
              maxLength={1500}
              onChange={(e) => {
                edit(e.target.value);
                report("");
              }}
            />
            <button
              className="home-button"
              disabled={
                busy || !text.trim() || !workers.some((w) => w.id === to && !unavailable(w))
              }
              type="button"
              onClick={() => void notify()}
            >
              发送请求
            </button>
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
      <Compare data={data} execute={execute} busy={busy} />
      <section className="co-block">
        <h3>验收后合并</h3>
        <p>合入项目当前分支，只更新本地仓库。请先在独立工作树提交变更，再验收任务。</p>
        {merged && <p role="status">{merged}</p>}
        {!accepted.length && <p>暂无带 Git 记录的已验收任务。</p>}
        {accepted.map((a) => (
          <article key={a.key} className="co-card">
            <div className="co-row">
              <strong>{a.title}</strong>
              <small>
                {a.branch} · {a.head.slice(0, 8)}
                {a.dirty ? " · 含未提交改动" : ""}
                {a.phase === "pending"
                  ? " · 待合并"
                  : a.phase === "merged"
                    ? " · 已合并"
                    : a.phase === "recycled"
                      ? " · 工作树已回收"
                      : ""}
              </small>
              {a.phase === "merged" ? (
                <button
                  type="button"
                  className="home-button"
                  disabled={busy}
                  onClick={() => void preflight(a.key)}
                >
                  回收工作树
                </button>
              ) : (
                a.phase !== "recycled" && (
                  <button
                    className="home-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void inspect(a.key)}
                  >
                    预览合并
                  </button>
                )
              )}
            </div>
            {cleanup?.key === a.key && (
              <div className="co-preview">
                <strong>
                  回收前检查 · {cleanup.source} → {cleanup.target}
                </strong>
                <p className="co-path">{cleanup.cwd}</p>
                <p>关联会话：{cleanup.sessions.join("、") || "无"}</p>
                {cleanup.blockers.map((text, index) => (
                  <p key={index} className="co-warning">
                    {text}
                  </p>
                ))}
                {cleanup.count > 0 && (
                  <>
                    <p>!! 忽略文件，?? 未跟踪文件，其余为 Git 改动。不会自动清理。</p>
                    <pre>{cleanup.files.join("\n")}</pre>
                    {cleanup.count > cleanup.files.length && (
                      <p>仅显示前 {cleanup.files.length} 项。</p>
                    )}
                  </>
                )}
                {!cleanup.blockers.length && (
                  <p>检查通过。将归档关联会话并移除本地工作目录，保留分支和验收记录。</p>
                )}
                <div className="co-row">
                  <button
                    className="home-button"
                    type="button"
                    disabled={busy}
                    onClick={() => ask(undefined)}
                  >
                    取消
                  </button>
                  <button
                    className="home-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void preflight(a.key)}
                  >
                    重新检查
                  </button>
                  {!cleanup.blockers.length && (
                    <button
                      className="home-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void recycle(cleanup)}
                    >
                      确认回收
                    </button>
                  )}
                </div>
              </div>
            )}
            {preview?.key === a.key && (
              <div className="co-preview">
                <strong>
                  {preview.source} · {preview.sourceHead.slice(0, 8)} → {preview.target} ·{" "}
                  {preview.targetHead.slice(0, 8)}
                </strong>
                <Files files={preview.files} />
                <p className={preview.canMerge ? "" : "co-warning"}>{preview.message}</p>
                {!!preview.conflicts.length && (
                  <div className="co-warning">{preview.conflicts.join("、")}</div>
                )}
                {preview.canMerge && (
                  <button
                    type="button"
                    className="home-button home-primary"
                    disabled={busy}
                    onClick={() => void merge(a.key, preview.version)}
                  >
                    确认合并到本地
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
