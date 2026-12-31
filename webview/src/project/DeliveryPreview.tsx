import { useEffect, useState } from "react";
import type {
  ReviewCheckState,
  CheckResult,
  DeliveryInfo,
  DeliveryPreview,
  ReviewGate,
} from "../../../shared/review";
import { request } from "./usePlanDraft";

export const states: Record<ReviewCheckState, string> = {
  running: "检查中",
  passed: "检查通过",
  failed: "检查失败",
  timeout: "检查超时",
  cancelled: "已停止",
  interrupted: "检查中断",
};

export function CheckLogs({ results }: { results: CheckResult[] }) {
  return (
    <>
      {" "}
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
    </>
  );
}

function Screenshot({ url, title }: { url: string; title: string }) {
  const [failed, setFailed] = useState(false);
  const [large, zoom] = useState(false);
  return (
    <figure data-large={large}>
      <figcaption>{title}</figcaption>
      {failed ? (
        <p>无法加载截图</p>
      ) : (
        <button
          type="button"
          aria-label={(large ? "缩小" : "放大") + title + "截图"}
          aria-pressed={large}
          onClick={() => zoom(!large)}
        >
          <img
            src={url}
            alt={title}
            loading="lazy"
            onError={() => setFailed(true)}
            referrerPolicy="no-referrer"
          />
        </button>
      )}
    </figure>
  );
}

export function DeliveryDetails({ delivery }: { delivery: DeliveryInfo }) {
  const { url, criteria, issues, before, after } = delivery;
  return (
    <section className="delivery-info">
      <div className="delivery-head">
        <strong>交付预览</strong>
        {url && (
          <a href={url} title={url} target="_blank" rel="noreferrer">
            打开功能预览
          </a>
        )}
      </div>
      {(before || after) && (
        <div className="delivery-images">
          {before && <Screenshot url={before} title="修改前" />}
          {after && <Screenshot url={after} title="修改后" />}
        </div>
      )}
      <strong>
        验收标准 · {criteria.filter((c) => c.passed).length}/{criteria.length}
      </strong>
      {criteria.length === 0 && <p>未提供验收清单</p>}
      {criteria.map((c, i) => (
        <div className="delivery-criterion" data-passed={c.passed} key={i}>
          <span>{c.passed ? "已完成" : "未完成"}</span>
          <span>{c.text}</span>
        </div>
      ))}
      {issues.length > 0 && (
        <div className="delivery-issues">
          <strong>已知问题与未完成事项</strong>
          <ul>
            {issues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

type Address = { projectId: string; objectiveId: string; taskId: string };
export function AcceptedPreview({ projectId, objectiveId, taskId }: Address) {
  const [open, show] = useState(false);
  const [preview, setPreview] = useState<DeliveryPreview>();
  const [error, fail] = useState("");
  useEffect(() => {
    if (!open || preview) return;
    const controller = new AbortController();
    void request<{ preview: DeliveryPreview }>(
      "deliveryPreview",
      { projectId, objectiveId, taskId },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) setPreview(data.preview);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [open, preview, projectId, objectiveId, taskId]);
  return (
    <div className="delivery-accepted">
      <button
        type="button"
        className="work-link"
        aria-expanded={open}
        onClick={() => {
          fail("");
          show(!open);
        }}
      >
        {open ? "收起交付预览" : "交付预览"}
      </button>
      {open &&
        (error ? (
          <p role="alert">{error}</p>
        ) : preview ? (
          <div>
            <p>
              {preview.automatic ? "自动验收" : "人工验收"} ·{" "}
              {new Date(preview.at).toLocaleString()}
            </p>
            {preview.report && <p>{preview.report}</p>}
            {preview.delivery && <DeliveryDetails delivery={preview.delivery} />}
            {preview.ai && (
              <p>
                {preview.ai.reviewer} · {preview.ai.summary}
              </p>
            )}
            {!preview.results.length && <p>无检查记录</p>}
            <CheckLogs results={preview.results} />
          </div>
        ) : (
          <p role="status">正在读取交付记录…</p>
        ))}
    </div>
  );
}

export function GateSummary({ gate, projectId }: { gate: ReviewGate; projectId: string }) {
  const { final, reason } = gate;
  return (
    <section className="delivery-gate">
      <strong>{{ manual: "手动", supervised: "监督", autonomous: "自主" }[gate.mode]}模式</strong> ·{" "}
      {reason || "完整通过检查与审查后可自动验收。"}
      {final && (
        <div>
          <strong>
            {final.steps.some((step) => step.state === "待合并") ? "计划进度" : "需求核对"} ·{" "}
            {final.title}
          </strong>
          <p>{final.requirement}</p>
          <ol>
            {final.steps.map((step) => (
              <li key={step.receipt ?? step.objectiveId + "/" + step.taskId}>
                <strong>
                  {step.text} · {step.state}
                </strong>
                {step.report && <p>{step.report}</p>}
                {step.state !== "本次提交" && (
                  <AcceptedPreview
                    projectId={projectId}
                    objectiveId={step.objectiveId}
                    taskId={step.taskId}
                  />
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
