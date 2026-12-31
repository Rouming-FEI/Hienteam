export const handoffKinds = {
  failure: "执行失败",
  context: "上下文不足",
  restart: "重启恢复",
  quota: "额度切换",
  missing: "原会话缺失",
  requested: "Worker 申请交接",
  manual: "手动改派",
  assistance: "角色协助",
};

export interface Handoff {
  version: number;
  at: number;
  objectiveId: string;
  taskId: string;
  from: string;
  to: string;
  kind: keyof typeof handoffKinds;
  reason: string;
  title: string;
  goal: string;
  task: string;
  progress: string[];
  scope: {
    cwd?: string;
    branch?: string;
    base?: string;
    head?: string;
    files: string[] | null;
    omitted?: number;
  };
  evidence: { at: number; detail: string }[];
  issues: string[];
  attempts: string[];
  decisions: { question: string; outcome: string }[];
  advice: string[];
  assistance?: { role: string; state: "working" | "failed" | "answered"; answer?: string };
}

export function handoffFields(h: Omit<Handoff, "version" | "to">): [string, string[]][] {
  const { scope, assistance } = h;
  const fields: [string, string[]][] = [
    [assistance ? "协助问题" : "交接原因", [h.reason]],
    ["原目标", [h.title, h.goal]],
    ["任务", [h.task]],
    ["当前进展", h.progress],
    ["工作树", scope.cwd ? [scope.cwd] : []],
    ["分支", scope.branch ? [scope.branch] : []],
    ["基线提交", scope.base ? [scope.base] : []],
    ["当前提交", scope.head ? [scope.head] : []],
    [
      "检出目录变更（不一定均属于此任务）",
      !scope.files
        ? []
        : scope.omitted
          ? [...scope.files, `另有 ${scope.omitted} 个文件`]
          : scope.files.length
            ? scope.files
            : ["未发现变更"],
    ],
    [
      "历史检查（需复核）",
      h.evidence.map((e) => `${new Date(e.at).toLocaleString()} · ${e.detail}`),
    ],
    ["未解决问题", h.issues],
    ["已尝试", h.attempts],
    ["关键决策", h.decisions.map((d) => `${d.question}：${d.outcome}`)],
    ["后续建议", h.advice],
  ];
  if (assistance) {
    const states = { working: "协助中", failed: "协助中断", answered: "已答复" };
    fields.push([
      `${assistance.role} · ${states[assistance.state]}`,
      assistance.answer ? [assistance.answer] : [],
    ]);
  }
  return fields;
}
