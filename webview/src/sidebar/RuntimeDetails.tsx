import { useState } from "react";
import type { RuntimeHealth, SaveFailure } from "../../../shared/health";
import { formatCompactBytes } from "../format";

export function SaveWarning({
  failures,
  nameOf,
}: {
  failures: SaveFailure[];
  nameOf: (id: string) => string;
}) {
  const [state, setState] = useState<"idle" | "exporting" | "failed">("idle");
  if (!failures.length) return null;
  const first = failures[0];
  const names = failures.map((f) => nameOf(f.workspaceId));
  async function download() {
    setState("exporting");
    try {
      const res = await fetch("api/unsaved", { headers: { "X-Agent-Team-UI": "1" } });
      if (!res.ok) throw new Error(res.statusText);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await res.blob());
      link.download = "unsaved-conversations.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <aside className="save-warning" role="alert">
      <div>
        <strong className="clip" title={names.join("、")}>
          {names[0]}
          {names.length > 1 && ` 等 ${names.length} 个会话`}尚未保存
        </strong>
        <span>
          {state === "failed"
            ? "导出失败，请检查连接后重试。"
            : `自 ${new Date(first.since).toLocaleTimeString()} 起自动重试中，请勿关闭服务。`}
        </span>
      </div>
      <button
        type="button"
        className="btn-secondary"
        disabled={state === "exporting"}
        onClick={() => void download()}
      >
        导出会话
      </button>
    </aside>
  );
}

const access = {
  local: "本机登录",
  configured: "已配置",
  missing: "未配置",
  disabled: "项目禁用",
  demo: "离线演示",
};
const indexMode = { local: "进程内", worker: "独立线程", idle: "空闲", failed: "异常" };
const configState = {
  loaded: "已加载",
  invalid: "加载失败，使用原配置",
  restart: "登录、沙箱或验收配置需重启",
};

export function RuntimeDetails({ health }: { health: RuntimeHealth }) {
  const { saves, storage, git, agents, logs, index } = health;
  const redacted = {
    ...health,
    saves: {
      ...saves,
      failures: saves.failures.map(({ since, attempts, retryAt }) => ({
        since,
        attempts,
        retryAt,
      })),
    },
  };
  return (
    <details className="runtime-details">
      <summary>运行诊断</summary>
      <dl>
        <dt>服务</dt>
        <dd>
          {Math.floor(health.uptimeSeconds / 60)} 分钟 · {health.connections} 连接 · Node{" "}
          {health.node}
          <br />
          {health.build || "开发版"}
        </dd>
        <dt>配置</dt>
        <dd>{configState[health.config]}</dd>
        <dt>保存</dt>
        <dd>
          {saves.failures.length
            ? `${saves.failures.length} 个失败，自动重试中`
            : saves.lastSuccess
              ? `上次成功 ${new Date(saves.lastSuccess).toLocaleTimeString()}`
              : "暂无写入"}{" "}
          · {saves.pending} 待写
        </dd>
        <dt>索引</dt>
        <dd>
          {indexMode[index.mode]} · {index.pending} 个请求
        </dd>
        <dt>存储</dt>
        <dd>
          {storage
            ? `历史 ${formatCompactBytes(storage.history)} · 索引 ${formatCompactBytes(storage.index)} · 附件 ${formatCompactBytes(storage.uploads)} · 日志 ${formatCompactBytes(storage.logs)}`
            : "暂无统计"}
        </dd>
        <dt>会话</dt>
        <dd>
          {agents.running} 运行 · {agents.waiting} 等待 · {agents.limited} 限流 · {agents.starts}{" "}
          待启动 · {agents.retries} 待重试
        </dd>
        <dt>Git</dt>
        <dd>
          {git.scanned} 目录 / {git.durationMs} ms · {git.deferred} 延后 · 累计跳过 {git.skipped} 轮
        </dd>
        <dt>日志</dt>
        <dd>
          {logs.events} 事件 · {logs.writes} 批 / {Math.round(logs.writeMs)} ms · {logs.dropped}{" "}
          丢弃
        </dd>
        <dt>事件循环</dt>
        <dd>P99 {health.loopP99Ms} ms</dd>
      </dl>
      {health.backends.map((b) => (
        <div key={b.name}>
          {b.name} · {access[b.access]}
          {b.lastSuccessAt && ` · 最近完成 ${new Date(b.lastSuccessAt).toLocaleString()}`}
          {b.lastErrorAt && ` · 最近错误 ${new Date(b.lastErrorAt).toLocaleString()}`}
        </div>
      ))}
      <a
        download="runtime.json"
        href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(redacted))}`}
      >
        导出脱敏诊断
      </a>
    </details>
  );
}
