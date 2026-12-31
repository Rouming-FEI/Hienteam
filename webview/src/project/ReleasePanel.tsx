import { useEffect, useState } from "react";
import type { CollaborationResult } from "../../../shared/collaboration";
import { releaseLabels, releaseSummary, type ReleaseStatus } from "../../../shared/release";
import { planLimits } from "../../../shared/execution-plan";
import { copyText } from "../chat/clipboard";
import type { Project } from "../state/useServer";
import { CheckLogs } from "./DeliveryPreview";
import { IntakeTrace } from "./IntakeTrace";
import { request } from "./usePlanDraft";
import "./ReleasePanel.css";

interface Props {
  project: Project;
  ready: boolean;
  fixture: boolean;
  onRework: (area: string, text: string, version: string) => void;
  onPlan?: (area: string) => void;
}

type Action = "verifyRelease" | "deliverRelease" | "stopRelease";

export function useReleases(project: Project, enabled: boolean) {
  const [data, setData] = useState<{
    projectId: string;
    releases?: ReleaseStatus[];
    error: string;
  }>();
  const [revision, reload] = useState(0);
  const { id: projectId, team, objectives } = project;
  const active = enabled && project.archivedAt == null && !!Object.keys(team?.runs ?? {}).length;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { releases } = await request<CollaborationResult>(
          "collaboration",
          { projectId, request: { op: "releases" } },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!releases) throw Error("无法读取交付记录。");
        setData({ projectId, releases, error: "" });
        if (releases.some((s) => s.state === "running"))
          timer = setTimeout(() => void load(), 1000);
      } catch {
        if (!controller.signal.aborted)
          setData({ projectId, error: "无法读取交付记录，请刷新重试。" });
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, projectId, team, objectives, revision]);
  const current = active && data?.projectId === projectId ? data : undefined;
  return {
    releases: active ? current?.releases : [],
    error: current?.error ?? "",
    refresh: () => reload((n) => n + 1),
  };
}

export function ReleasePanel({ project, ready, fixture, onRework, onPlan }: Props) {
  if (fixture || !ready || project.archivedAt != null)
    return (
      <section className="team-settings" aria-label="计划交付">
        <p>
          {fixture
            ? "请在本地项目中验证交付。"
            : !ready
              ? "等待服务连接…"
              : "归档项目不能验证交付。"}
        </p>
      </section>
    );
  return <LivePanel key={project.id} project={project} onRework={onRework} onPlan={onPlan} />;
}

function LivePanel({ project, onRework, onPlan }: Pick<Props, "project" | "onRework" | "onPlan">) {
  const { releases, error, refresh } = useReleases(project, true);
  const [busy, lock] = useState(false);
  const [notice, report] = useState("");
  const running = releases?.some((s) => s.state === "running");
  async function change(s: ReleaseStatus, op: Action) {
    if (busy) return;
    lock(true);
    report("");
    try {
      const payload = op === "stopRelease" ? { runId: s.receipt?.id } : { version: s.version };
      await request<CollaborationResult>("collaboration", {
        projectId: project.id,
        request: { op, area: s.area, ...payload },
      });
    } catch (e) {
      report(e instanceof Error ? e.message : "操作未完成，请刷新后重试。");
    } finally {
      refresh();
      lock(false);
    }
  }
  const related = new Map<string, { area: string; label: string }[]>();
  if (onPlan && project.team) {
    const { runs } = project.team;
    for (const [area, run] of Object.entries(runs)) {
      const parent = run.reworkOf;
      if (!parent) continue;
      const children = related.get(parent) ?? [];
      children.push({ area, label: `返工计划：${run.title || area}` });
      related.set(parent, children);
      const links = related.get(area) ?? [];
      links.push({ area: parent, label: `原计划：${runs[parent]?.title || parent}` });
      related.set(area, links);
    }
  }
  return (
    <section className="team-settings release-panel" aria-label="计划交付">
      <header>
        <div>
          <h2>计划交付</h2>
          <p>任务验收和本地合并不会自动交付。整体验证仅在手动启动时运行，不推送代码。</p>
        </div>
        <button type="button" className="home-button" disabled={busy} onClick={refresh}>
          刷新交付状态
        </button>
      </header>
      {(notice || error) && <p role="alert">{notice || error}</p>}
      {!releases && !error && <p role="status">正在核对目标分支和交付记录…</p>}
      {releases?.length === 0 && <p>暂无执行计划。创建计划后可在此核对交付状态。</p>}
      {releases?.map((s) => (
        <ReleaseRow
          key={s.area + s.version}
          status={s}
          projectId={project.id}
          related={related.get(s.area)}
          onPlan={onPlan}
          onRework={onRework}
          change={change}
          disabled={busy || (!!running && s.state !== "running")}
        />
      ))}
    </section>
  );
}

function ReleaseRow({
  status: s,
  disabled,
  onRework,
  change,
  projectId,
  related,
  onPlan,
}: {
  status: ReleaseStatus;
  disabled: boolean;
  onRework: Props["onRework"];
  projectId: string;
  related?: { area: string; label: string }[];
  onPlan?: Props["onPlan"];
  change: (s: ReleaseStatus, op: Action) => Promise<void>;
}) {
  const [confirm, ask] = useState(false);
  const [copy, report] = useState("");
  const { receipt, state } = s;
  const failed = receipt?.results.find((r) => r.state === "failed" || r.state === "timeout");
  async function copySummary() {
    report((await copyText(releaseSummary(s))) ? "已复制" : "复制失败，请重试");
  }
  function rework() {
    const ref = receipt?.head?.slice(0, 10) ?? s.area;
    const text = `修复整体验证「${failed?.name ?? "项目检查"}」失败（${ref}），按原需求修正后重新验证。`;
    onRework(s.area, text.replace(/\s+/g, " ").slice(0, planLimits.text), s.version);
  }
  return (
    <article className="release-row" data-state={state}>
      <header>
        <h3>{s.title}</h3>
        <strong role="status">{releaseLabels[state]}</strong>
      </header>
      <p>
        任务验收 {s.approved}/{s.total}
        {s.code > 0 && ` · 本地合并 ${s.merged}/${s.code}`}
        {s.branch && (
          <>
            {" "}
            · 目标{" "}
            <code>
              {s.branch} {s.head?.slice(0, 12)}
            </code>
          </>
        )}
      </p>
      <p>
        检查配置 v{s.configVersion} ·{" "}
        {s.checks.join("、") || (s.code ? "未配置项目检查" : "无需运行项目检查")}
      </p>
      {s.reason && <p className="release-reason">{s.reason}</p>}
      {receipt && (
        <>
          <p>
            {state === "stale" ? "原记录" : "交付记录"} ·{" "}
            {new Date(
              receipt.deliveredAt ?? receipt.completedAt ?? receipt.startedAt,
            ).toLocaleString("zh-CN")}
            {receipt.branch && (
              <>
                {" "}
                ·{" "}
                <code>
                  {receipt.branch} {receipt.head?.slice(0, 12)}
                </code>
              </>
            )}
            {` · 配置 v${receipt.configVersion}`}
            {receipt.manual && " · 手动确认，未运行整体验证"}
          </p>
          <CheckLogs results={receipt.results} />
        </>
      )}
      {confirm && (
        <p className="release-reason">
          {state === "verified"
            ? "确认按本次验证通过的版本交付？"
            : "尚未运行整体验证。确认已人工核对全部交付内容？"}
        </p>
      )}
      <div className="team-tools">
        {confirm ? (
          <>
            <button className="home-button" disabled={disabled} onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="home-button home-primary"
              disabled={disabled}
              onClick={() => {
                ask(false);
                void change(s, "deliverRelease");
              }}
            >
              确认交付
            </button>
          </>
        ) : (
          <>
            {s.canVerify && (
              <button
                className="home-button"
                disabled={disabled}
                onClick={() => void change(s, "verifyRelease")}
              >
                {receipt ? "重新验证" : "运行整体验证"}
              </button>
            )}
            {state === "running" && (
              <button
                className="home-button"
                disabled={disabled}
                onClick={() => void change(s, "stopRelease")}
              >
                停止验证
              </button>
            )}
            {state === "failed" && (
              <button className="home-button" disabled={disabled} onClick={rework}>
                创建返工任务
              </button>
            )}
            {s.canDeliver && (
              <button
                className="home-button home-primary"
                disabled={disabled}
                onClick={() => ask(true)}
              >
                {state === "verified" ? "确认交付" : "手动确认交付"}
              </button>
            )}
          </>
        )}
        <button className="work-link" onClick={() => void copySummary()}>
          复制交付摘要
        </button>
        {copy && <span role="status">{copy}</span>}
      </div>
      <div className="team-tools">
        <IntakeTrace projectId={projectId} area={s.area} />
        {related?.map(({ area, label }) => (
          <button key={area} type="button" className="work-link" onClick={() => onPlan?.(area)}>
            {label}
          </button>
        ))}
      </div>
    </article>
  );
}
