import { useEffect, useState, useRef } from "react";
import {
  isReviewRunning,
  type ReviewCheckState,
  type ReviewEvidence,
} from "../../../shared/review";
import type { Objective, ObjectiveTask } from "../state/types/projects";
import { request } from "./usePlanDraft";
import type { CollaborationResult, MergePreview } from "../../../shared/collaboration";
import { Icon } from "../panels/Icon";
import type { SessionInfo } from "./boardShared";

export interface ReviewContext {
  projectId: string;
  taskId?: string;
  decisionId?: string;
  mode: "live" | "offline" | "fixture";
}

const states: Record<ReviewCheckState, string> = {
  running: "检查中",
  passed: "检查通过",
  failed: "检查失败",
  timeout: "检查超时",
  cancelled: "已停止",
  interrupted: "检查中断",
};

export async function reviewRequest<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("./api/review", {
    method: "POST",
    headers: { "X-Agent-Team-UI": "1", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    const info = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(info.error || "请求未完成，请刷新后重试。");
  }
  return (await response.json()) as T;
}
export function errorMessage(error: unknown) {
  return error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)
    ? error.message
    : "暂时无法更新看板，请检查连接后重试。";
}

export function TaskReview({
  context,
  objective,
  sessions,
}: {
  context: ReviewContext;
  objective: Objective;
  sessions: Map<string, SessionInfo>;
}) {
  const tasks = objective.tasks.filter((t) => t.state === "review");
  const [selected, select] = useState(context.taskId);
  const task = tasks.find((t) => t.id === selected) ?? tasks[0];
  const [submitted, setSubmitted] = useState<string>();
  const last = objective.tasks.find((t) => t.id === submitted);
  const receipt =
    last && (last.state === "done" || last.state === "doing") ? (
      <p className="rv-receipt" role="status">
        <Icon name="reviewed" />
        {last.state === "done" ? "已验收" : "已退回修改"} · {last.text}
      </p>
    ) : null;
  if (!task) return receipt;
  const worker = task.session ? sessions.get(task.session) : undefined;
  return (
    <section className="task-review-panel" aria-label="任务验收">
      <header>
        <Icon name="reviewed" />
        <h3>任务验收</h3>
        {worker && <span className="clip">{worker.name}</span>}
      </header>
      {receipt}
      {tasks.length > 1 ? (
        <select
          aria-label="选择验收任务"
          value={task.id}
          onChange={(event) => select(event.target.value)}
        >
          {tasks.map((t) => (
            <option value={t.id} key={t.id}>
              {t.text}
            </option>
          ))}
        </select>
      ) : (
        <h4>{task.text}</h4>
      )}
      {context.mode !== "live" ? (
        <p role="status">
          {context.mode === "fixture"
            ? "静态预览不运行检查。可用 npm run dev:demo 体验完整验收流程。"
            : "正在重连，验收操作已暂停。"}
        </p>
      ) : (
        <ReviewActions
          key={JSON.stringify([task.id, objective.updatedAt])}
          projectId={context.projectId}
          objective={objective}
          task={task}
          onSubmit={setSubmitted}
        />
      )}
    </section>
  );
}

function ReviewActions({
  projectId,
  objective,
  task,
  onSubmit,
}: {
  onSubmit: (taskId: string) => void;
  projectId: string;
  objective: Objective;
  task: ObjectiveTask;
}) {
  const { id: objectiveId, updatedAt } = objective;
  const taskId = task.id;
  const [data, setData] = useState<ReviewEvidence>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [refresh, reload] = useState(0);
  const [checkId, choose] = useState("");
  const [decision, setDecision] = useState<"return" | "accept" | null>(null);
  const [feedback, edit] = useState("");
  const [preview, showPreview] = useState<MergePreview>();
  const lock = useRef(false);
  const latest = useRef(0);
  const viewed = useRef<string | undefined>(undefined);
  const check = data?.check;
  const running = check?.state === "running";
  const flow = data?.automation;
  const automatic = isReviewRunning(flow);
  const results = data?.results ?? (check ? [check] : []);
  const current = results.filter(
    (r) => !data?.results || data.checks.some((c) => c.id === r.checkId),
  );
  const unrun = data?.results
    ? data.checks.filter((c) => !results.some((r) => r.checkId === c.id))
    : [];
  const manual =
    data?.allPassed === undefined
      ? !check || check.state !== "passed" || data?.stale === true
      : !data.allPassed;
  const override = manual || !!(flow && flow.phase !== "ready");
  const failed = current.find((r) => !r.stale && (r.state === "failed" || r.state === "timeout"));
  const incomplete = current.find((r) => !r.stale && r.state !== "passed");
  const summary = running
    ? "running"
    : !manual
      ? "passed"
      : (failed?.state ??
        incomplete?.state ??
        (data?.stale || current.some((r) => r.stale) ? "stale" : check ? "partial" : "none"));
  const options =
    data && data.checks.length > 1
      ? [
          {
            id: "all",
            name: `全部检查（${data.checks.length} 项）`,
            command: data.checks.map((c) => c.name + "\n" + c.command).join("\n\n"),
          },
          ...data.checks,
        ]
      : data?.checks;
  const choice = options?.find((c) => c.id === checkId) ?? options?.[0];
  const decisionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (decision) decisionRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [decision]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    let controller: AbortController | undefined;
    const inspect = async () => {
      if (lock.current || controller) return;
      const id = ++latest.current;
      controller = new AbortController();
      try {
        const value = await reviewRequest<ReviewEvidence>(
          { projectId, objectiveId, taskId, updatedAt, action: "inspect" },
          controller.signal,
        );
        if (disposed || id !== latest.current) return;
        if (!value.version) throw new Error("无法读取本次任务的验收状态。");
        if (viewed.current !== value.version) {
          setDecision(null);
          showPreview(undefined);
        }
        viewed.current = value.version;
        setData(value);
        setError("");
        timer = setTimeout(
          () => void inspect(),
          value.check?.state === "running" || isReviewRunning(value.automation) ? 1200 : 10000,
        );
      } catch (e) {
        if (!disposed && id === latest.current) setError(errorMessage(e));
      } finally {
        controller = undefined;
      }
    };
    const update = () => {
      if (document.visibilityState === "visible" && !controller) {
        clearTimeout(timer);
        void inspect();
      }
    };
    void inspect();
    document.addEventListener("visibilitychange", update);
    return () => {
      disposed = true;
      controller?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [projectId, objectiveId, taskId, updatedAt, refresh]);

  const submit = async (
    action: "run" | "cancel" | "accept" | "return" | "automate" | "takeover",
  ) => {
    if (lock.current || !data) return;
    if (action === "accept" || action === "return") onSubmit(taskId);
    lock.current = true;
    const seq = ++latest.current;
    setPending(true);
    const args =
      action === "cancel"
        ? { runId: check?.id }
        : {
            version: data.version,
            ...(action === "run"
              ? { checkId: choice?.id }
              : action === "accept"
                ? { manual: override }
                : action === "return"
                  ? { feedback: feedback.trim() }
                  : {}),
          };
    try {
      const response = await reviewRequest<{ action: string }>({
        projectId,
        objectiveId,
        taskId,
        updatedAt,
        action,
        ...args,
      });
      if (latest.current !== seq) return;
      if (response.action !== action) throw new Error("未收到确认，请刷新查看最新状态。");
      setDecision(null);
      setData(undefined);
      if ((action === "accept" && data?.managed) || (action !== "accept" && action !== "return"))
        reload((n) => n + 1);
      else setError("已提交，正在等待看板同步。");
    } catch (e) {
      if (latest.current === seq) {
        setError(errorMessage(e));
        setDecision(null);
      }
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  async function integrate(op: "preview" | "merge") {
    if (lock.current || !data?.pendingMerge) return;
    ++latest.current;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const result = await request<CollaborationResult>("collaboration", {
        projectId,
        request: { op, key: objectiveId + "/" + taskId, version: preview?.version },
      });
      if (op === "merge") {
        onSubmit(taskId);
        setData(undefined);
        setError(result.message ?? "正在同步交付状态。");
      } else {
        showPreview(result.preview);
        reload((n) => n + 1);
      }
    } catch (e) {
      showPreview(undefined);
      setError(errorMessage(e));
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const tree = data?.tree;
  const blocked = pending || running || automatic || !!error;
  return (
    <>
      {error && (
        <div className="rv-warning" role="alert">
          {error} <button onClick={() => reload((n) => n + 1)}>刷新状态</button>
        </div>
      )}
      {!data && !error && <p role="status">正在读取工作树…</p>}
      {data && (
        <>
          <div className="rv-report">
            <strong>Worker 汇报</strong>
            <p>{data.report || "没有关联的汇报，请查阅原会话。"}</p>
          </div>
          {!data.pendingMerge && (data.automationEnabled || flow) && (
            <div className="rv-auto" data-phase={flow?.phase}>
              <div className="rv-auto-head">
                <strong>自动验收</strong>
                {flow && (
                  <span>
                    返工 {flow.history.length} / {flow.maxReworks} 次
                  </span>
                )}
                {(data.automationEnabled || automatic) && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={pending || (!automatic && (running || !tree))}
                    onClick={() => void submit(automatic ? "takeover" : "automate")}
                  >
                    {automatic ? "接管验收" : flow ? "重新自动验收" : "启动自动验收"}
                  </button>
                )}
              </div>
              {flow && <p role="status">{flow.message}</p>}
              {flow?.ai && (
                <div className="rv-verdict">
                  <strong>
                    {flow.ai.reviewer} · {flow.ai.verdict === "pass" ? "审查通过" : "建议修改"}
                  </strong>
                  <p>{flow.ai.summary}</p>
                  {!!flow.ai.issues.length && (
                    <ol>
                      {flow.ai.issues.map((issue, i) => (
                        <li key={i}>{issue}</li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
              {flow?.history.map((entry, i) => (
                <details key={i}>
                  <summary>
                    第 {i + 1} 次返工 · {new Date(entry.at).toLocaleString()}
                  </summary>
                  <pre>{entry.feedback}</pre>
                </details>
              ))}
            </div>
          )}
          {tree ? (
            <details className="rv-changes">
              <summary>
                <Icon name="code" />
                代码变更{" "}
                <code className="clip">
                  {tree.branch} · {tree.head.slice(0, 9)}
                </code>
              </summary>
              <p>{tree.cwd}</p>
              <p>
                对比 {tree.base === tree.head ? "HEAD" : tree.base.slice(0, 9)} 与当前工作树 · 指纹{" "}
                {tree.fingerprint.slice(0, 12)}
              </p>
              {tree.diff ? (
                <pre>
                  {tree.diff.split("\n").map((line, i) => (
                    <span
                      key={i}
                      className={line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : ""}
                    >
                      {line + "\n"}
                    </span>
                  ))}
                </pre>
              ) : (
                <p>没有可显示的代码差异。</p>
              )}
              {tree.truncated && <p>差异已截断，请在工作树中查看完整内容。</p>}
            </details>
          ) : (
            <p className="rv-warning">无法确认原工作树，不能运行检查。请在验收前手动核对。</p>
          )}
          {!data.pendingMerge && (
            <div className="rv-check">
              <div className="rv-row">
                <strong>验收检查</strong>
                <button
                  className="rv-refresh"
                  aria-label="刷新验收状态"
                  title="刷新验收状态"
                  disabled={pending}
                  onClick={() => reload((n) => n + 1)}
                >
                  <Icon name="reload" />
                </button>
                <span role="status" className="rv-state" data-state={summary}>
                  {summary === "stale"
                    ? "结果已过期"
                    : summary === "none"
                      ? "尚未检查"
                      : summary === "partial"
                        ? "检查未齐"
                        : states[summary]}
                </span>
              </div>
              {choice && !running && !automatic && (
                <>
                  <div className="rv-row">
                    <select
                      aria-label="验收检查"
                      value={choice.id}
                      disabled={pending}
                      onChange={(e) => choose(e.target.value)}
                    >
                      {options?.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn-secondary"
                      disabled={pending || !!error}
                      onClick={() => void submit("run")}
                    >
                      {choice.id === "all" ? "运行全部" : "运行检查"}
                    </button>
                  </div>
                  <details className="rv-command">
                    <summary>
                      {choice.id === "git"
                        ? "查看命令 · 仅检查已跟踪文件的空白问题"
                        : "查看命令 · 在工作树中执行"}
                    </summary>
                    <code className="rv-cmd">{choice.command}</code>
                  </details>
                </>
              )}
              {running && !automatic && (
                <button
                  className="btn-secondary"
                  disabled={pending}
                  onClick={() => void submit("cancel")}
                >
                  停止检查
                </button>
              )}
              {data.checks.length > 1 && unrun.length > 0 && (
                <p className="rv-unrun">未运行 · {unrun.map((c) => c.name).join("、")}</p>
              )}
              {results.map((check) => (
                <details
                  key={check.id}
                  className="rv-log"
                  data-state={check.stale ? "stale" : check.state}
                  open={!check.stale && (check.state === "failed" || check.state === "timeout")}
                >
                  <summary>
                    {check.name} · {states[check.state]}
                    {check.stale && " · 已过期"}
                    {check.state !== "running" &&
                      check.state !== "interrupted" &&
                      " · " + (check.durationMs / 1000).toFixed(1) + " 秒"}
                  </summary>
                  <p>
                    版本 {check.head.slice(0, 9)} · 指纹 {check.fingerprint.slice(0, 12)}
                    {check.exitCode != null && " · 退出码 " + check.exitCode}
                  </p>
                  <pre>{check.command + "\n" + (check.output || "暂无输出")}</pre>
                </details>
              ))}
            </div>
          )}
          {data.managed && !data.pendingMerge && (
            <p className="rv-warning">
              {!tree || tree.dirty || tree.head === tree.base
                ? "请先让 Worker 提交本任务的全部改动，再验收代码。"
                : "验收后需合入目标分支，依赖任务才会解锁。"}
            </p>
          )}
          {data.pendingMerge && decision === null && (
            <section className="rv-merge">
              <strong>已验收 · 待合并</strong>
              <p>仅合并到本地。完成后，自动调度会检查下游任务。</p>
              {preview && (
                <>
                  <strong>
                    {preview.source} · {preview.sourceHead.slice(0, 8)} → {preview.target} ·{" "}
                    {preview.targetHead.slice(0, 8)}
                  </strong>
                  <details>
                    <summary>{preview.files.length} 个文件</summary>
                    <pre>{preview.files.join("\n")}</pre>
                  </details>
                  <p className={preview.canMerge ? "" : "rv-warning"}>{preview.message}</p>
                  {!!preview.conflicts.length && <pre>{preview.conflicts.join("\n")}</pre>}
                </>
              )}
            </section>
          )}
          {decision === null ? (
            <div className="rv-actions">
              <button
                className="btn-secondary"
                disabled={blocked || !data.canReturn}
                title={!data.canReturn ? "原 Worker 不可用" : undefined}
                onClick={() => setDecision("return")}
              >
                退回修改
              </button>
              {data.pendingMerge ? (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={blocked}
                    onClick={() => void integrate("preview")}
                  >
                    预览合并
                  </button>
                  {preview?.canMerge && (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={blocked}
                      onClick={() => void integrate("merge")}
                    >
                      确认合并到本地
                    </button>
                  )}
                </>
              ) : (
                <button
                  className="btn-primary"
                  disabled={
                    blocked || !!(data.managed && (!tree || tree.dirty || tree.head === tree.base))
                  }
                  onClick={() => setDecision("accept")}
                >
                  验收通过
                </button>
              )}
            </div>
          ) : (
            <div
              ref={decisionRef}
              className="rv-decision"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setDecision(null);
                }
              }}
            >
              {decision === "return" ? (
                <label>
                  修改意见
                  <textarea
                    autoFocus
                    value={feedback}
                    maxLength={2000}
                    onChange={(e) => edit(e.target.value)}
                    placeholder="说明还需修改的地方和预期结果"
                  />
                </label>
              ) : (
                <p className={override ? "rv-warning" : ""}>
                  {data.managed
                    ? override
                      ? "检查或审查未全部通过，确认手动验收并进入待合并？"
                      : "确认验收代码并进入待合并？"
                    : override
                      ? "检查或审查未通过、未完成或已过期。确认已手动核对并完成此任务？"
                      : "确认将此任务标记为已完成？"}
                </p>
              )}
              <div className="rv-actions">
                <button
                  className="btn-secondary"
                  disabled={pending}
                  onClick={() => setDecision(null)}
                >
                  取消
                </button>
                <button
                  className="btn-primary"
                  disabled={blocked || (decision === "return" && !feedback.trim())}
                  onClick={() => void submit(decision)}
                >
                  {decision === "return"
                    ? "发送给原 Worker"
                    : override
                      ? "确认手动验收"
                      : "确认验收"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
