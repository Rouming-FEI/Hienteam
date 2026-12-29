import { EventEmitter } from "events";
import { setTimeout as delay } from "node:timers/promises";
import type { Host, HostSessionHandle, HostInfo } from "./host";
import type { SessionConfig, SessionState } from "./claude";
import type { PanelToolset } from "../project/tools";
import { REVIEW_PROMPT } from "../project/review-automation";
import { PLAN_PROMPT } from "../project/plans";
import type { ExecutionPlan } from "../../../shared/execution-plan";

function examplePlan(prompt: string): ExecutionPlan {
  const requirement = prompt.split("\n需求：\n").at(-1)!.trim();
  const [subject, ...features] = requirement
    .split(/，?支持|，?包括|[、，,；;\n]|以及|和/)
    .map((s) => s.replace(/[。.!！]$/, "").trim())
    .filter(Boolean);
  const title = (subject || requirement).slice(0, 32);
  const parts = features.length
    ? features.slice(0, 5)
    : [title + "的核心逻辑", title + "的操作界面"];
  const work = parts.map((part, i) => ({
    id: "t" + (i + 2),
    text: "实现" + part.slice(0, 80),
    role: /页面|界面|样式|按钮|布局/.test(part)
      ? "前端开发"
      : /接口|服务|存储|认证/.test(part)
        ? "后端开发"
        : "全栈开发",
    dependsOn: ["t1"],
  }));
  return {
    title,
    steps: [
      {
        id: "t1",
        text: "明确「" + title + "」的交互流程和验收条件",
        role: "架构师",
        dependsOn: [],
      },
      ...work,
      {
        id: "t" + (work.length + 2),
        text: "联调并验证「" + title + "」的主要场景",
        role: "测试工程师",
        dependsOn: work.map((t) => t.id),
      },
    ],
  };
}

class DemoSession extends EventEmitter implements HostSessionHandle {
  isRunning = false;
  private tools: PanelToolset | null = null;
  private waiting?: AbortController;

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
    const assist = this.tools?.tools.find((t) => t.name === "request_role_help");
    const handoff = this.tools?.tools.find((t) => t.name === "request_handoff");
    const changes = message.trim() === "模拟返工";
    const report = finish && (message.trim() === "提交审查" || changes);
    let content = finish
      ? "本地演示 · 发送 **提交审查**，模拟向 Lead 汇报并将进行中的任务移入待审查。开启自动验收与 AI 审查后，可发送 **模拟返工** 体验修改流程。"
      : "本地演示 · 打开待办中心的 **mobile panels** 会话，发送 **提交审查** 体验任务流转。";
    if (assist && handoff)
      content += " 发送 **模拟协助** 请测试工程师提供建议，发送 **模拟交接** 由新 Worker 继续。";
    if (message.includes("仅提供分析建议，不修改文件、不接管任务。"))
      content = "本地演示 · 测试建议：先验证正常提交，再覆盖重复操作和请求失败后的重试。";
    if (message.startsWith(REVIEW_PROMPT + "\n")) {
      content = JSON.stringify(
        message.includes("演示请求返工")
          ? {
              verdict: "changes",
              summary: "本地演示 · 需要补充失败场景。",
              issues: ["补充失败时的提示与重试步骤，并在汇报中说明验证结果。"],
            }
          : {
              verdict: "pass",
              summary: "本地演示 · 模拟独立审查通过，未调用真实模型。",
              issues: [],
            },
      );
    }
    if (!finish && message.startsWith(PLAN_PROMPT + "\n"))
      content = JSON.stringify(examplePlan(message));
    if (message.startsWith("[From session ")) {
      content = "本地演示 · 已收到 Worker 汇报。可以在待办中心查看待审查的任务。";
    }
    this.isRunning = true;
    this.emit("runState", "working");
    try {
      if (message.trim() === "模拟耗时任务") {
        const controller = new AbortController();
        this.waiting = controller;
        try {
          await delay(5000, undefined, { signal: controller.signal });
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          this.waiting = undefined;
        }
        content = "本地演示 · 耗时任务已结束。";
      } else if (assist && message.trim() === "模拟协助") {
        content = await assist
          .handler({ role: "测试工程师", question: "请提供本任务的验收建议。" })
          .catch((e: Error) => e.message);
      } else if (handoff && message.trim() === "模拟交接") {
        content = await handoff
          .handler({ summary: "本地演示已梳理需求，请继续实现并核对验收标准。" })
          .catch((e: Error) => e.message);
      } else if (report) {
        const summary = changes
          ? "本地演示请求返工 · 未覆盖失败场景。"
          : "本地演示 · 模拟提交审查，未运行模型或修改代码。";
        const result = await finish.handler({
          summary,
          all_tasks: true,
          delivery: {
            criteria: [
              { text: "已提交本地演示报告", passed: true },
              { text: "正常流程与失败场景（模拟）", passed: !changes },
            ],
            issues: changes ? ["演示未覆盖失败场景。"] : [],
          },
        });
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
      this.emit("runState", "idle");
    }
    this.emit("event", { kind: "result", content: "" });
  }

  abort() {
    this.waiting?.abort();
  }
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
