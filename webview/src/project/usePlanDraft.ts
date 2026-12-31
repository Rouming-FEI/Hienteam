import { useEffect, useState } from "react";
import { planLimits, type ExecutionPlan } from "../../../shared/execution-plan";
import type { IntakeLaunch, PlanScopes } from "../../../shared/intake";
import type { BudgetRules } from "../../../shared/budget";

type Draft = {
  intake?: IntakeLaunch;
  budget?: BudgetRules;
  rework?: { area: string; version: string };
  automatic?: boolean;
  worktrees?: boolean;
  requirement: string;
  planId: string;
  waiting?: boolean;
  plan?: ExecutionPlan;
};
export type StartedPlan = { area: string; title: string; warning?: string };
type PlanReply = {
  action: string;
  pending?: boolean;
  error?: string;
  plan?: ExecutionPlan;
  warning?: string;
};

export async function request<T = PlanReply>(
  action: string,
  data: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const result = await fetch("./api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Agent-Team-UI": "1" },
    body: JSON.stringify({ action, ...data }),
    signal,
  });
  const reply = (await result.json()) as PlanReply & T;
  if (!result.ok || reply.action !== action)
    throw new Error(reply.error || "操作未完成，请稍后重试。");
  return reply;
}

export function nextId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
function restore(key: string): Draft {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw) {
      const draft = JSON.parse(raw) as Draft;
      if (
        typeof draft.requirement === "string" &&
        typeof draft.planId === "string" &&
        (!draft.plan || Array.isArray(draft.plan.steps))
      )
        return draft;
    }
  } catch {
    /* Storage is optional. */
  }
  return { requirement: "", planId: "" };
}

export function scopesForPlan(plan?: ExecutionPlan, scopes?: PlanScopes) {
  if (!plan || !scopes) return;
  const ids = new Set(plan.steps.map((step) => step.id));
  const kept = Object.entries(scopes).filter(([id]) => ids.has(id));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

export function usePlanDraft(
  projectId: string,
  enabled: boolean,
  onStarted: (value: StartedPlan) => void,
) {
  const key = "hienteam.plan." + projectId;
  const [draft, setDraft] = useState(() => restore(key));
  const { requirement, planId, waiting, plan } = draft;
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    try {
      if (!draft.requirement && !draft.plan && !draft.intake && !draft.budget)
        sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(draft));
    } catch {
      /* In-memory editing remains available. */
    }
  }, [key, draft]);

  useEffect(() => {
    if (!enabled || !waiting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const reply = await request("readPlan", { projectId, planId }, controller.signal);
        if (controller.signal.aborted) return;
        if (reply.pending) {
          timer = setTimeout(() => void poll(), 1500);
          return;
        }
        if (!reply.plan) throw Error("未收到计划，请重新生成。");
        setDraft((d) => ({ ...d, plan: reply.plan, waiting: false }));
      } catch (err) {
        if (controller.signal.aborted) return;
        setDraft((d) => ({ ...d, waiting: false }));
        setError(err instanceof Error ? err.message : "读取计划失败。");
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [projectId, enabled, planId, waiting]);

  function update(patch: Partial<Draft>) {
    setError("");
    setDraft((previous) => {
      const next = { ...previous, ...patch };
      if ("plan" in patch && next.intake?.scopes) {
        next.intake = { ...next.intake, scopes: scopesForPlan(next.plan, next.intake.scopes) };
      }
      return next;
    });
  }
  function manual(role: string) {
    const text = requirement.trim().replace(/[\r\n]+/g, " ");
    update({
      planId: nextId(),
      waiting: false,
      plan: {
        title: text.slice(0, planLimits.title),
        steps: [{ id: "t1", text: text.slice(0, planLimits.text), role, dependsOn: [] }],
      },
    });
  }
  async function generate() {
    const id = nextId();
    setError("");
    setSending(true);
    try {
      await request("generatePlan", { projectId, planId: id, requirement });
      update({ planId: id, waiting: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能请求 Lead。");
    } finally {
      setSending(false);
    }
  }
  async function start() {
    if (!plan || !enabled || sending || waiting) return;
    setError("");
    setSending(true);
    try {
      const { warning } = await request("startPlan", {
        projectId,
        planId,
        requirement,
        plan,
        automatic: !!draft.automatic,
        worktrees: draft.worktrees,
        intake: draft.intake,
        budget: draft.budget,
        rework: draft.rework,
      });
      setDraft((current) =>
        current.planId === planId ? { requirement: "", planId: "" } : current,
      );
      onStarted({ area: "plan-" + planId, title: plan.title, warning });
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动失败，请核对看板后重试。");
    } finally {
      setSending(false);
    }
  }
  return {
    requirement,
    plan,
    waiting,
    sending,
    error,
    update,
    manual,
    generate,
    start,
    worktrees: draft.worktrees,
    intake: draft.intake,
    budget: draft.budget,
    rework: draft.rework,
    automatic: !!draft.automatic,
  };
}
