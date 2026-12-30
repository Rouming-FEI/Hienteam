import { useProjectDraft } from "./useProjectDraft";
import { useEffect, useState } from "react";
import {
  defaultReview,
  type CheckCatalog,
  type CheckTrial,
  type QualitySettings as Settings,
  type ReviewPolicy,
} from "../../../shared/review";
import { builtInTeams } from "../../../shared/teams";
import { request } from "./usePlanDraft";
import { ReviewPolicyFields } from "./ReviewPolicyFields";
import { states } from "./DeliveryPreview";
import type { WorkItem, WorkProps } from "./work";

const modes = [
  ["manual", "手动模式", "每项由你确认，可先自动测试和审查。"],
  ["supervised", "监督模式", "普通任务自动验收，高优先级和指定任务由你确认。"],
  ["autonomous", "自主模式", "自动验收计划中间步骤，最后一项由你验收整体需求。独立任务仍需确认。"],
] as const;
type Draft = Settings & { review: ReviewPolicy };

export function QualitySettings({
  project,
  items,
  fixture,
  ready,
}: WorkProps & { items: WorkItem[] }) {
  const projectId = project.id;
  const active = project.team?.quality ?? { version: 0, mode: "manual", checks: [], critical: [] };
  const { roles, review } = project.team?.config ?? builtInTeams[0];
  const [draft, setDraft] = useProjectDraft<Draft>(project.id, "quality");
  const [catalog, setCatalog] = useState<CheckCatalog>();
  const [choice, choose] = useState("");
  const [revision, refresh] = useState(0);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [notice, notify] = useState("");
  const [loadError, setLoadError] = useState("");
  const enabled = ready && !fixture;
  const current = draft ?? {
    ...active,
    review: review ?? {
      ...defaultReview,
      reviewer: roles.find((r) => r.name === defaultReview.reviewer)?.name ?? "",
    },
  };
  const { mode, critical, checks } = current;
  const stale = active.version !== current.version;
  const reload = () => refresh((n) => n + 1);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await request<CheckCatalog>(
          "qualityCatalog",
          { projectId },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setCatalog(data);
        setLoadError("");
        if (data.trial?.state === "running") timer = setTimeout(() => void load(), 850);
      } catch (e) {
        if (!controller.signal.aborted) setLoadError((e as Error).message);
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [projectId, enabled, revision]);
  const edit = (patch: Partial<Draft>) => {
    fail("");
    notify("");
    setDraft({ ...current, ...patch });
  };
  const sources = catalog?.sources ?? [];
  const available = sources.filter((s) => !checks.some((c) => c.source === s.id));
  const source = available.find((s) => s.id === choice) ?? available[0];
  const tasks = items.filter((i) => i.task.state !== "done");
  const trial = catalog?.trial;
  const running = trial?.state === "running";
  const names = ["Git 空白检查", ...(catalog?.fixed ?? []), ...checks.map((c) => c.name.trim())];
  const invalid = stale
    ? "项目配置已在别处更新，请重新加载后编辑。"
    : checks.some(
          (c) =>
            !c.name.trim() || !Number.isInteger(c.timeout) || c.timeout < 1 || c.timeout > 1800,
        )
      ? "请填写检查名称，超时范围为 1 至 1800 秒。"
      : new Set(names).size !== names.length
        ? "检查名称不能重复。"
        : catalog && checks.some((c) => !sources.some((s) => s.id === c.source))
          ? "有脚本已移除，请刷新或删除对应检查。"
          : current.review.enabled &&
              current.review.reviewer &&
              !roles.some((r) => r.name === current.review.reviewer)
            ? "请重新选择审查角色。"
            : "";
  async function submit(action: "configureQuality" | "tryCheck" | "stopTrial", data: object) {
    lock(true);
    fail("");
    notify("");
    try {
      const reply = await request<{ trial?: CheckTrial }>(action, { projectId, ...data });
      if (action === "configureQuality") {
        setDraft(undefined);
        notify("配置已保存");
      } else if (reply.trial) {
        setCatalog((c) => c && { ...c, trial: reply.trial });
        if (reply.trial.state === "running") reload();
      } else reload();
    } catch (e) {
      fail((e as Error).message);
      reload();
    } finally {
      lock(false);
    }
  }
  function save() {
    // A later or archived objective may return to the board with its critical flag.
    const done = new Set(
      items
        .filter((i) => i.task.state === "done")
        .map(({ objective, task }) => objective.id + "/" + task.id),
    );
    void submit("configureQuality", { ...current, critical: critical.filter((k) => !done.has(k)) });
  }
  return (
    <section className="team-settings quality-page" aria-label="测试与验收">
      <header>
        <div>
          <h2>测试与验收</h2>
          <p>配置当前项目的检查流程和验收权限。</p>
        </div>
        <div className="team-tools">
          {notice && <span role="status">{notice}</span>}
          {draft && (
            <button
              className="home-button"
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                fail("");
                reload();
              }}
            >
              {stale ? "重新加载" : "撤销更改"}
            </button>
          )}
          <button
            className="home-button home-primary"
            disabled={!enabled || busy || !draft || !!invalid || !catalog || !!loadError}
            onClick={save}
          >
            保存配置
          </button>
        </div>
      </header>
      {!enabled && <p>{fixture ? "示例项目仅可查看配置。" : "连接恢复后可继续配置。"}</p>}
      {(invalid || error || loadError) && (
        <p role="alert">
          {invalid || error || loadError}{" "}
          <button className="work-link" onClick={reload}>
            刷新检查列表
          </button>
        </p>
      )}
      <fieldset className="team-fields" disabled={!enabled || busy || stale}>
        <div className="quality-grid">
          <section className="quality-panel">
            <div className="quality-heading">
              <h3>项目检查</h3>
              <button className="work-link" onClick={reload}>
                刷新脚本
              </button>
            </div>
            <div className="quality-fixed">
              {["Git 空白检查", ...(catalog?.fixed ?? [])].map((name, i) => (
                <div key={name}>
                  <strong>{name}</strong>
                  <span>{i ? "服务端配置" : "内置"} · 自动执行</span>
                </div>
              ))}
            </div>
            {catalog?.warning && <p role="alert">{catalog.warning}</p>}
            <div className="quality-add">
              <select
                aria-label="选择项目脚本"
                value={source?.id ?? ""}
                onChange={(e) => choose(e.target.value)}
              >
                {!source && (
                  <option value="">{catalog ? "已添加所有脚本" : "正在读取项目脚本…"}</option>
                )}
                {available.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.command}
                  </option>
                ))}
              </select>
              <button
                className="home-button"
                disabled={!source || checks.length >= 32}
                onClick={() => {
                  if (source)
                    edit({
                      checks: [
                        ...checks,
                        {
                          name: source.id.replace(/^script:/, ""),
                          source: source.id,
                          timeout: 300,
                          automatic: true,
                        },
                      ],
                    });
                }}
              >
                添加检查
              </button>
            </div>
            {source && <code>{source.description}</code>}
            <p>脚本来自根目录的 package.json。保存后可在项目根目录试跑，结果不计入任务验收。</p>
            {checks.map((item, i) => {
              const change = (patch: Partial<typeof item>) =>
                edit({ checks: checks.map((c) => (c === item ? { ...c, ...patch } : c)) });
              const entry = sources.find((s) => s.id === item.source);
              return (
                <div className="quality-check" key={item.source}>
                  <div className="quality-inputs">
                    <label>
                      检查名称
                      <input
                        aria-label={"检查名称 " + (i + 1)}
                        maxLength={80}
                        value={item.name}
                        onChange={(e) => change({ name: e.target.value })}
                      />
                    </label>
                    <label>
                      超时（秒）
                      <input
                        type="number"
                        aria-label={"超时秒数 " + (i + 1)}
                        value={item.timeout || ""}
                        min={1}
                        max={1800}
                        onChange={(e) => change({ timeout: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <code>
                    {entry
                      ? entry.command + " · " + entry.description
                      : item.source + " · 脚本不可用"}
                  </code>
                  <div className="quality-heading">
                    <label>
                      <input
                        type="checkbox"
                        checked={item.automatic}
                        onChange={(e) => change({ automatic: e.target.checked })}
                      />
                      自动执行
                    </label>
                    <button
                      className="work-link"
                      title={draft ? "请先保存配置" : "在项目根目录试跑"}
                      disabled={running || !!draft || !entry}
                      onClick={() =>
                        void submit("tryCheck", { source: item.source, version: active.version })
                      }
                    >
                      试跑
                    </button>
                    <button
                      className="work-link"
                      disabled={running && trial.source === item.source}
                      onClick={() => edit({ checks: checks.filter((c) => c !== item) })}
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
            {trial && (
              <section className="quality-trial" data-state={trial.state}>
                <div className="quality-heading">
                  <strong role="status">
                    {trial.source.replace(/^script:/, "")} · {states[trial.state]}
                  </strong>
                  {running ? (
                    <button
                      className="work-link"
                      onClick={() => void submit("stopTrial", { id: trial.id })}
                    >
                      停止试跑
                    </button>
                  ) : (
                    <span>
                      {(trial.durationMs / 1000).toFixed(1)} 秒
                      {trial.exitCode != null && " · 退出码 " + trial.exitCode}
                    </span>
                  )}
                </div>
                {!running && <pre>{trial.output || "无输出"}</pre>}
              </section>
            )}
          </section>
          <section className="quality-panel">
            <h3>验收模式</h3>
            {modes.map(([value, title, help]) => (
              <label className="quality-mode" key={value} data-selected={mode === value}>
                <input
                  type="radio"
                  name="acceptance"
                  checked={mode === value}
                  onChange={() =>
                    edit({
                      mode: value,
                      review: {
                        ...current.review,
                        enabled: value !== "manual" || current.review.enabled,
                      },
                    })
                  }
                />
                <span>
                  <strong>{title}</strong>
                  {value === "supervised" && <small>推荐</small>}
                  <span>{help}</span>
                </span>
              </label>
            ))}
            <p>
              自动验收要求必跑检查和已启用的 AI 审查通过，且 Worker
              提供完整通过的清单，无已知问题。代码合并始终由你确认。
            </p>
            <details className="quality-critical">
              <summary>
                指定关键任务 ·{" "}
                {
                  tasks.filter(({ objective: o, task: t }) => critical.includes(o.id + "/" + t.id))
                    .length
                }
              </summary>
              <p>指定后即使在自主模式也需要你确认。</p>
              {!tasks.length && <p>暂无未完成任务。</p>}
              {tasks.map(({ objective: o, task: t }) => {
                const key = o.id + "/" + t.id;
                return (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={critical.includes(key)}
                      onChange={(e) =>
                        edit({
                          critical: e.target.checked
                            ? [...critical, key]
                            : critical.filter((k) => k !== key),
                        })
                      }
                    />
                    <span>
                      {t.text}
                      <small>
                        {o.title}
                        {o.priority === "high" ? " · 高优先级" : ""}
                      </small>
                    </span>
                  </label>
                );
              })}
            </details>
          </section>
        </div>
        <ReviewPolicyFields
          roles={roles}
          review={current.review}
          hint="与团队配置同步。关闭后恢复手动模式，可在验收时单独运行检查。"
          changeReview={(patch) =>
            edit({
              review: { ...current.review, ...patch },
              ...(patch.enabled === false && { mode: "manual" }),
            })
          }
        />
      </fieldset>
    </section>
  );
}
