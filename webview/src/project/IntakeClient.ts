import { useEffect, useRef, useState } from "react";
import type { ExecutionPlan } from "../../../shared/execution-plan";
import type { BudgetRules } from "../../../shared/budget";
import type { IntakeLaunch, IntakeOp, IntakeSnapshot } from "../../../shared/intake";
import { request } from "./usePlanDraft";

interface DraftValues {
  requirement: string;
  plan?: ExecutionPlan;
  intake?: IntakeLaunch;
  budget?: BudgetRules;
  rework?: { area: string; version: string };
  automatic?: boolean;
  worktrees?: boolean;
  waiting?: boolean;
}
export interface IntakeDraft extends DraftValues {
  sending: boolean;
  update: (patch: Partial<DraftValues> & { planId?: string }) => void;
}

export function useIntake(projectId: string, enabled: boolean) {
  const [loaded, setData] = useState<{ pid: string; value: IntakeSnapshot }>();
  const data = loaded?.pid === projectId ? loaded.value : undefined;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const saving = useRef(false);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    lifetime.current = controller;
    const { signal } = controller;
    void request<IntakeSnapshot>("intake", { projectId, request: { op: "read" } }, signal)
      .then((reply) => {
        if (!signal.aborted) {
          setError("");
          setData({ pid: projectId, value: reply });
        }
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(err instanceof Error ? err.message : "读取需求失败。");
      });
    return () => controller.abort();
  }, [enabled, projectId, revision]);

  async function save(op: IntakeOp) {
    if (!enabled || !data || saving.current) return false;
    const signal = lifetime.current?.signal;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const reply = await request<IntakeSnapshot>("intake", { projectId, request: op }, signal);
      if (signal?.aborted) return false;
      setData({ pid: projectId, value: reply });
      return true;
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "未能保存更改。");
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function reload() {
    setError("");
    setData(undefined);
    setRevision((n) => n + 1);
  }

  return { data, error, busy, save, reload };
}

export function intakeTexts(value: string, multiple: boolean) {
  return (multiple ? value.split(/\r?\n/) : [value]).map((s) => s.trim()).filter(Boolean);
}
