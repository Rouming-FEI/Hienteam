import { EventEmitter } from "events";
import type { Host, HostSessionHandle, HostInfo } from "./host";
import type { SessionConfig, SessionState } from "./claude";
import type { PanelToolset } from "../project/tools";

class DemoSession extends EventEmitter implements HostSessionHandle {
  isRunning = false;
  private tools: PanelToolset | null = null;

  constructor(private readonly state: SessionState) {
    super();
  }

  get sessionId() {
    return this.state.sessionId;
  }
  set sessionId(value: string | null) {
    this.state.sessionId = value;
  }
  get usage() {
    return this.state.usage;
  }
  getState() {
    return this.state;
  }
  setPanelTools(tools: PanelToolset | null) {
    this.tools = tools;
  }

  async send(message: string): Promise<void> {
    const finish = this.tools?.tools.find((t) => t.name === "finish_task");
    const report = finish && message.trim() === "提交审查";
    let content = finish
      ? "本地演示 · 发送 **提交审查**，模拟向 Lead 汇报并将进行中的任务移入待审查。"
      : "本地演示 · 打开待办中心的 **mobile panels** 会话，发送 **提交审查** 体验任务流转。";
    if (message.startsWith("[From session ")) {
      content = "本地演示 · 已收到 Worker 汇报。可以在待办中心查看待审查的任务。";
    }
    this.isRunning = true;
    try {
      if (report) {
        const summary = "本地演示 · 模拟提交审查，未运行模型或修改代码。";
        const result = await finish.handler({ summary, all_tasks: true });
        this.emit("event", {
          kind: "tool_use",
          content: summary,
          toolName: "mcp__panel__finish_task",
          toolResult: result,
        });
        content = "本地演示 · 已向 Lead 汇报。请回到工作台查看待审查的任务。";
      }
      this.emit("event", { kind: "text_delta", content });
    } finally {
      this.isRunning = false;
    }
    this.emit("event", { kind: "result", content: "" });
  }

  abort() {}
}

export class DemoHost implements Host {
  readonly id = "local";
  readonly label = "本地演示";
  readonly type = "local";
  readonly connected = true;

  getInfo(): HostInfo {
    return { id: this.id, label: this.label, type: this.type, connected: this.connected };
  }

  createSession(_id: string, config: SessionConfig) {
    return new DemoSession({
      sessionId: null,
      config,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        turns: 0,
        duration_ms: 0,
      },
    });
  }

  restoreSession(_id: string, state: SessionState) {
    return new DemoSession(state);
  }

  destroySession() {}
}
