import { useEffect, useState } from "react";
import {
  builtInTeams,
  role,
  roleTools,
  type TeamConfig,
  type WorkerRole,
} from "../../../shared/teams";
import { defaultReview, type ReviewPolicy } from "../../../shared/review";
import { Icon } from "../panels/Icon";
import type { ModelOption } from "../state/useServer";
import type { WorkProps } from "./work";
import { request } from "./usePlanDraft";

type Catalog = {
  checks?: string[];
  templates: TeamConfig[];
  models: Pick<ModelOption, "id" | "label" | "effortLevels">[];
};
const help = {
  standard: "可读取和更新项目看板、问题及历史记录。",
  read: "可读取看板、问题和历史记录，保留任务汇报。",
  isolated: "仅提供当前任务、进度汇报和提交验收工具。",
};

export function TeamSettings({ project, fixture, ready }: WorkProps) {
  const active = project.team?.config ?? builtInTeams[0];
  const [draft, setConfig] = useState<TeamConfig>();
  const config = draft ?? active;
  const [catalog, setCatalog] = useState<Catalog>({ templates: [], models: [] });
  const [index, select] = useState(0);
  const selected = Math.min(index, config.roles.length - 1);
  const [template, pick] = useState("");
  const [confirm, setConfirm] = useState<"saveTemplate" | "deleteTemplate" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const projectId = project.id;
  const locked = !ready || fixture || busy;
  const member = config.roles[selected];
  const choices = catalog.models.find((m) => m.id === member.model)?.effortLevels ?? [];
  const current = template.startsWith("user:") ? template.slice(5) : "";
  const review = config.review ?? {
    ...defaultReview,
    reviewer: config.roles.find((r) => r.name === "代码审查员")?.name ?? config.roles[0].name,
  };
  const missingReviewer =
    review.enabled &&
    !!review.reviewer &&
    !config.roles.some((r) => r.name.trim() === review.reviewer);
  const valid =
    !missingReviewer &&
    config.name.trim() &&
    config.roles.every((r) => r.name.trim()) &&
    new Set(config.roles.map((r) => r.name.trim())).size === config.roles.length;
  const existing = catalog.templates.some((t) => t.name === config.name.trim());

  useEffect(() => {
    if (!ready || fixture) return;
    const controller = new AbortController();
    request<Catalog>("teamCatalog", { projectId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCatalog(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("未能读取团队模板与模型，请重新打开团队配置。");
      });
    return () => controller.abort();
  }, [projectId, ready, fixture]);

  function edit(next: Partial<TeamConfig>) {
    setConfig({ ...config, ...next });
    setError("");
    setNotice("");
    setConfirm(null);
  }
  function changeReview(patch: Partial<ReviewPolicy>) {
    edit({ review: { ...review, ...patch } });
  }
  function change(patch: Partial<WorkerRole>) {
    edit({
      ...(config.review && member.name.trim() === review.reviewer && patch.name !== undefined
        ? { review: { ...review, reviewer: patch.name.trim() } }
        : {}),
      roles: config.roles.map((r, i) => (i === selected ? { ...r, ...patch } : r)),
    });
  }
  function loadTemplate(key: string) {
    const item = key.startsWith("user:")
      ? catalog.templates.find((t) => t.name === key.slice(5))
      : key
        ? builtInTeams[Number(key)]
        : active;
    if (!item) return;
    edit(item);
    if (!key) setConfig(undefined);
    pick(key);
    select(0);
  }
  async function save(action: "configureTeam" | "saveTemplate" | "deleteTemplate") {
    if (locked) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const data = await request<Catalog>(action, {
        projectId,
        ...(action === "deleteTemplate" ? { name: current } : { config }),
        ...(action === "saveTemplate" && existing ? { replace: true } : {}),
      });
      if (action === "configureTeam" || action === "deleteTemplate") {
        setConfig(undefined);
        pick("");
      }
      if (action === "configureTeam") {
        setNotice("已应用到当前项目。已启动的计划保留原角色配置。");
      } else {
        setCatalog((prev) => ({ ...prev, templates: data.templates }));
        if (action === "saveTemplate") pick("user:" + config.name.trim());
        setNotice(
          action === "saveTemplate" ? "已保存为跨项目模板。" : "模板已删除，当前项目配置保持不变。",
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，请重试。");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  return (
    <section aria-label="项目团队配置" className="team-settings">
      <header>
        <div>
          <h2>团队模板</h2>
          <p>
            当前项目 · {active.name} · {active.roles.length} 个角色
          </p>
        </div>
        <div className="team-tools">
          <select
            aria-label="载入团队模板"
            disabled={busy}
            value={template}
            onChange={(e) => loadTemplate(e.target.value)}
          >
            <option value="">当前项目配置</option>
            <optgroup label="内置模板">
              {builtInTeams.map((t, i) => (
                <option key={i} value={i}>
                  {t.name}
                </option>
              ))}
            </optgroup>
            {!!catalog.templates.length && (
              <optgroup label="我的模板">
                {catalog.templates.map((t) => (
                  <option key={t.name} value={"user:" + t.name}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {current && (
            <button
              className="home-button"
              aria-label="删除模板"
              type="button"
              disabled={locked}
              onClick={() => setConfirm("deleteTemplate")}
            >
              <Icon name="trash" />
            </button>
          )}
          <button
            type="button"
            className="home-button"
            disabled={locked || !valid}
            onClick={() => (existing ? setConfirm("saveTemplate") : void save("saveTemplate"))}
          >
            保存为模板
          </button>
          <button
            type="button"
            className="home-button home-primary"
            disabled={locked || !valid}
            onClick={() => void save("configureTeam")}
          >
            <Icon name="check" />
            应用到项目
          </button>
        </div>
      </header>
      {confirm && (
        <div className="team-confirm">
          确认{confirm === "deleteTemplate" ? "删除「" + current : "覆盖「" + config.name}」模板？
          <button
            type="button"
            disabled={busy}
            className="home-button"
            onClick={() => setConfirm(null)}
          >
            取消
          </button>
          <button
            type="button"
            disabled={locked}
            className="home-button"
            onClick={() => void save(confirm)}
          >
            确认{confirm === "deleteTemplate" ? "删除" : "覆盖"}
          </button>
        </div>
      )}
      {(!valid || error) && (
        <p role="alert">
          {error ||
            (missingReviewer ? "请选择新的审查角色。" : "请填写团队和角色名称，角色不能重名。")}
        </p>
      )}
      {(notice || fixture) && <p role="status">{fixture ? "静态预览不保存配置。" : notice}</p>}
      <fieldset className="team-fields" disabled={busy}>
        <div className="team-general">
          <label>
            团队名称
            <input
              value={config.name}
              maxLength={40}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          <label>
            项目并发上限
            <select
              aria-label="项目并发上限"
              value={config.concurrency}
              onChange={(e) => edit({ concurrency: Number(e.target.value) })}
            >
              {[1, 2, 3, 4].map((n) => (
                <option value={n} key={n}>
                  {n} 个任务
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="team-review">
          <div>
            <label className="team-toggle">
              <input
                type="checkbox"
                checked={!!config.worktrees}
                onChange={(e) => edit({ worktrees: e.target.checked })}
              />
              默认使用独立工作树
            </label>
            <p>新计划的代码任务从项目当前提交创建独立分支，合并后才交付。可以在启动计划前调整。</p>
          </div>
        </div>
        <div className="team-review">
          <div>
            <label className="team-toggle">
              <input
                type="checkbox"
                checked={review.enabled}
                onChange={(e) => changeReview({ enabled: e.target.checked })}
              />
              提交后自动验收
            </label>
            <p>
              {catalog.checks?.length
                ? "Git 空白检查 · " + catalog.checks.join(" · ")
                : "仅有 Git 空白检查。可在服务端 config.toml 的 [[review.checks]] 添加编译和测试命令。"}
            </p>
          </div>
          {review.enabled && (
            <>
              <label>
                AI 审查角色
                <select
                  aria-label="AI 审查角色"
                  value={review.reviewer}
                  onChange={(e) => changeReview({ reviewer: e.target.value })}
                >
                  <option value="">仅运行检查</option>
                  {missingReviewer && (
                    <option disabled value={review.reviewer}>
                      角色已删除
                    </option>
                  )}
                  {config.roles.map((r, i) => (
                    <option key={i} value={r.name.trim()}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                自动返工上限
                <select
                  aria-label="自动返工上限"
                  value={review.maxReworks}
                  onChange={(e) => changeReview({ maxReworks: Number(e.target.value) })}
                >
                  {[0, 1, 2, 3].map((n) => (
                    <option key={n} value={n}>
                      {n ? n + " 次" : "不自动返工"}
                    </option>
                  ))}
                </select>
              </label>
              <p className="team-flow">
                {review.reviewer ? "检查通过后由独立 Agent 审查。" : ""}
                {review.maxReworks ? "发现问题时将日志和修改意见退回原 Worker。" : ""}
                最终验收由你确认。
              </p>
            </>
          )}
        </div>
        <div className="team-columns">
          <div className="team-list">
            <div>
              <strong>执行角色 · {config.roles.length}</strong>
              <button
                className="work-link"
                type="button"
                disabled={config.roles.length >= 12}
                onClick={() => {
                  select(config.roles.length);
                  edit({ roles: [...config.roles, role("新角色 " + (config.roles.length + 1))] });
                }}
              >
                <Icon name="plus" />
                添加角色
              </button>
            </div>
            <nav aria-label="执行角色">
              {config.roles.map((r, i) => (
                <button
                  key={i}
                  aria-label={r.name || "未命名角色"}
                  type="button"
                  aria-pressed={selected === i}
                  onClick={() => select(i)}
                >
                  <strong>{r.name || "未命名角色"}</strong>
                  <small>
                    {r.model
                      ? (catalog.models.find((m) => m.id === r.model)?.label ?? r.model)
                      : "项目默认"}{" "}
                    · {roleTools[r.tools]}
                  </small>
                </button>
              ))}
            </nav>
          </div>
          <div className="team-profile">
            <div className="team-profile-head">
              <strong>角色配置</strong>
              <button
                type="button"
                className="work-link"
                disabled={config.roles.length === 1}
                onClick={() => {
                  edit({ roles: config.roles.filter((_, i) => i !== selected) });
                  select(Math.max(0, selected - 1));
                }}
              >
                <Icon name="trash" />
                删除角色
              </button>
            </div>
            <div className="team-pair">
              <label>
                角色名称
                <input
                  value={member.name}
                  maxLength={40}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </label>
              <label>
                项目工具
                <select
                  aria-label="项目工具"
                  value={member.tools}
                  onChange={(e) => change({ tools: e.target.value as WorkerRole["tools"] })}
                >
                  {Object.entries(roleTools).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                角色模型
                <select
                  aria-label="角色模型"
                  value={member.model}
                  onChange={(e) => change({ model: e.target.value, effort: "" })}
                >
                  <option value="">项目默认</option>
                  {catalog.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                思考强度
                <select
                  aria-label="思考强度"
                  disabled={!choices.length}
                  value={member.effort}
                  onChange={(e) => change({ effort: e.target.value })}
                >
                  <option value="">
                    {member.model && !choices.length ? "模型不支持" : "默认"}
                  </option>
                  {choices.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              角色提示词
              <textarea
                aria-label="角色提示词"
                rows={5}
                maxLength={1000}
                value={member.prompt}
                placeholder="职责、执行方式和交付要求"
                onChange={(e) => change({ prompt: e.target.value })}
              />
            </label>
            <p>{help[member.tools]} 工具范围只影响 Hienteam 的项目工具。</p>
          </div>
        </div>
      </fieldset>
    </section>
  );
}
