import { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import type { Project, IssueModules } from "../state/useServer";
import type { CollaborationResult } from "../../../shared/collaboration";
import { releaseSummary } from "../../../shared/release";
import { isBroken } from "./board";
import { request } from "./usePlanDraft";
import { useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import { copyText } from "../chat/clipboard";

export function ArchiveReport({
  project,
  issues,
  ready,
  close,
  confirm,
}: {
  project: Project;
  issues?: IssueModules;
  ready: boolean;
  close: () => void;
  confirm: () => void;
}) {
  const [data, setData] = useState<{
    project: Project;
    metrics: CollaborationResult["metrics"];
    releases: CollaborationResult["releases"];
  }>();
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const [notice, report] = useState("");
  const focus = useRef<HTMLButtonElement>(null);
  useDialogKeys(focus, close);
  const overlay = useOverlayDismiss(close, false);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = (op: string) =>
      request<CollaborationResult>(
        "collaboration",
        { projectId: project.id, request: { op } },
        signal,
      );
    void Promise.all([load("metrics"), load("releases")])
      .then(([{ metrics }, { releases }]) => {
        if (signal.aborted) return;
        if (!metrics || !releases) throw Error("未取得完整报告");
        setData({ project, metrics, releases });
        fail("");
      })
      .catch(() => {
        if (!signal.aborted) fail("归档报告未能加载，请重试。");
      });
    return () => controller.abort();
  }, [project, attempt, ready]);
  const fresh = ready && data?.project === project;
  const outstanding: string[] = [],
    done: string[] = [];
  for (const o of project.objectives) {
    if (o.archived) continue;
    if (isBroken(o)) {
      outstanding.push(o.id + " · 目标无法读取");
      continue;
    }
    if (o.status === "dropped") continue;
    if (o.status !== "done" && !o.tasks.length) outstanding.push(o.title);
    for (const t of o.tasks) {
      if (t.state === "dropped") continue;
      (t.state === "done" ? done : outstanding).push(o.title + " · " + t.text);
    }
    for (const d of o.decisions) if (!d.outcome) outstanding.push("待决策 · " + d.question);
  }
  for (const m of issues ?? []) {
    if (!("issues" in m)) {
      outstanding.push("问题模块无法读取");
      continue;
    }
    for (const issue of [...m.issues, ...m.groups.flatMap((g) => g.issues)])
      if (issue.state === "open" || issue.state === "decision")
        outstanding.push("问题 · " + issue.id + " · " + issue.text);
  }
  const usage = data?.metrics?.usage ?? [];
  const summary = [
    `# ${project.name} · 归档前报告`,
    `已完成任务 ${done.length}`,
    ...done,
    `未解决事项 ${outstanding.length}`,
    ...outstanding,
    "需求交付",
    ...(data?.releases?.length ? data.releases.map(releaseSummary) : ["暂无计划交付记录"]),
    `资源 · ${usage.length} 个会话`,
    `输入 ${usage.reduce((s, u) => s + u.input, 0)} · 输出 ${usage.reduce((s, u) => s + u.output, 0)} Token`,
    `缓存读取 ${usage.reduce((s, u) => s + u.cacheRead, 0)} · 缓存写入 ${usage.reduce((s, u) => s + u.cacheWrite, 0)}`,
  ].join("\n");
  return createPortal(
    <div className="dialog-overlay" {...overlay}>
      <div
        className="dialog operator-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="归档前报告"
      >
        <h2 className="dialog-title">归档前报告</h2>
        {error ? (
          <p role="alert">
            {error}
            <button
              className="btn-secondary"
              onClick={() => {
                fail("");
                retry((n) => n + 1);
              }}
            >
              重试
            </button>
          </p>
        ) : fresh ? (
          <pre>{summary}</pre>
        ) : (
          <p role="status">{ready ? "正在核对交付与资源…" : "等待服务连接…"}</p>
        )}
        <p>归档项目及其会话，不会自动确认交付或关闭待办。</p>
        {notice && <p role="status">{notice}</p>}
        <div className="dialog-actions">
          <button className="btn-secondary" ref={focus} onClick={close}>
            取消
          </button>
          <button
            className="btn-secondary"
            disabled={!fresh}
            onClick={() => void copyText(summary).then((ok) => report(ok ? "已复制" : "复制失败"))}
          >
            复制报告
          </button>
          <button
            className="btn-primary"
            disabled={!fresh || data?.releases?.some((s) => s.state === "running")}
            onClick={confirm}
          >
            确认归档
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
