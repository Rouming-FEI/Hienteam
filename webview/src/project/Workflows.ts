import { planLimits } from "../../../shared/execution-plan";
import { intakeLimits, type Workflow } from "../../../shared/intake";
import { livePlan } from "../../../shared/live-plan";
import type { Objective, Project } from "../state/useServer";
import { isBroken } from "./board";

const dev = "全栈开发";
const test = "测试工程师";
const review = "代码审查员";
const design = "架构师";

function sequence(name: string, rows: [string, string, string][]): Workflow {
  return {
    name,
    requirement: "{goal}\n范围：{path}\n平台：{platform}",
    automatic: false,
    worktrees: false,
    plan: {
      title: name,
      steps: rows.map(([role, text], index) => ({
        id: "t" + (index + 1),
        role,
        text,
        dependsOn: index === 0 ? [] : ["t" + index],
        direct: role === review || role === design,
      })),
    },
    scopes: Object.fromEntries(
      rows.map(([, , criteria], i) => ["t" + (i + 1), { paths: "{path}", criteria }]),
    ),
  };
}

export const workflows = [
  sequence("缺陷修复", [
    [dev, "复现问题并定位根因", "提供最小复现和失败用例"],
    [dev, "修复根因，保留已有行为", "复现用例转绿，说明影响范围"],
    [test, "验证修复和相邻路径", "汇报修复前后差异与回归结果"],
  ]),
  sequence("功能开发", [
    [design, "明确用户流程、接口与异常边界", "需求逐项对应可测结果"],
    [dev, "实现功能和必要的错误处理", "主路径与空状态均可用"],
    [test, "联调并覆盖端到端流程", "核心场景和异常路径验证通过"],
  ]),
  sequence("代码重构", [
    [dev, "为现有接口补充行为测试", "锁定输入输出与边界行为"],
    [dev, "分步简化实现，清理旧路径", "测试结果与改造前一致"],
    [review, "核查兼容性与可维护性", "列出接口差异和剩余风险"],
  ]),
  sequence("性能优化", [
    [dev, "建立可复测基线，定位瓶颈", "记录环境、样本和基线数据"],
    [dev, "优化热点并保留行为测试", "无功能退化"],
    [test, "按相同输入复测", "提交前后指标和资源开销对比"],
  ]),
  sequence("UI 改进", [
    [design, "定义交互状态和布局边界", "说明小屏、键盘及空状态要求"],
    ["前端开发", "实现自适应界面与交互", "关键操作可访问且无溢出"],
    [test, "验证不同尺寸和输入方式", "提交关键状态截图和交互测试结果"],
  ]),
  sequence("代码审查", [
    [review, "检查改动、调用方和数据边界", "按严重程度列出可复现问题和位置"],
    [review, "复核证据并形成审查结论", "区分已证实问题和未覆盖风险"],
  ]),
  sequence("发布准备", [
    [test, "核对版本与回归检查结果", "列出未通过的检查与责任人"],
    [dev, "整理变更清单与回滚步骤", "回滚条件和操作可复现"],
    [review, "核查发布条件，仅给出建议", "说明阻断项和发布建议，不自行发布"],
  ]),
];

export function successfulWorkflows(project: Project) {
  const team = project.team;
  if (!team) return [];
  const objectives = project.objectives.filter((o): o is Objective => !isBroken(o));
  return Object.entries(team.runs).flatMap(([area, run]) => {
    if (run.state === "cancelled") return [];
    const live = livePlan(area, team, objectives);
    if (!live.plan.steps.length || live.completed.length !== live.plan.steps.length) return [];
    const config = team.config;
    return [
      {
        area,
        plan: live.plan,
        requirement: live.requirement,
        name: live.plan.title,
        automatic: run.automatic,
        worktrees: live.worktrees,
        team: { ...config, roles: run.profiles.length ? run.profiles : config.roles },
      },
    ];
  });
}

export function personalizeWorkflow(
  template: Workflow,
  params: Record<"goal" | "path" | "platform", string>,
) {
  const fill = (value: string) =>
    value.replace(/\{(goal|path|platform)\}/g, (_, key: keyof typeof params) => params[key].trim());
  const plan = {
    title: fill(template.plan.title),
    steps: template.plan.steps.map((step) => ({
      ...step,
      text: fill(step.text),
      role: fill(step.role),
    })),
  };
  const scopes = Object.fromEntries(
    plan.steps.map(({ id }) => {
      const scope = template.scopes?.[id];
      return [
        id,
        {
          ...scope,
          paths: fill(scope?.paths || "{path}"),
          owner: fill(scope?.owner ?? ""),
          criteria: fill(scope?.criteria ?? ""),
        },
      ];
    }),
  );
  const goal = params.goal.trim();
  const path = params.path.trim();
  const platform = params.platform.trim();
  const base = fill(template.requirement)
    .split("\n")
    .filter((line) => line !== "范围：" && line !== "平台：")
    .join("\n");
  const requirement = [
    goal && !base.includes(goal) && goal,
    base,
    path && !base.includes(path) && "范围：" + path,
    platform && !base.includes(platform) && "平台：" + platform,
  ]
    .filter(Boolean)
    .join("\n");
  if (
    !requirement.trim() ||
    requirement.length > planLimits.requirement ||
    !plan.title.trim() ||
    plan.title.length > planLimits.title ||
    plan.steps.some(
      ({ text, role }) =>
        !text.trim() ||
        !role.trim() ||
        /[\r\n]/.test(text + role) ||
        text.length > planLimits.text ||
        role.length > planLimits.role,
    ) ||
    Object.values(scopes).some(
      (s) =>
        s.paths.length > intakeLimits.paths ||
        s.owner.length > intakeLimits.owner ||
        s.criteria.length > intakeLimits.criteria,
    )
  )
    throw Error("参数替换后内容为空或过长，请检查需求、任务、角色和验收标准。");
  return { plan, scopes, requirement };
}
