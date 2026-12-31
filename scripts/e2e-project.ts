import assert from "node:assert/strict";
import type { Page } from "playwright";
import { START_SPACING_MS } from "../service/src/project/worker-scheduler";

export async function projectJourney(page: Page, url: string) {
  const title = `大屏面板宽度回归 ${Date.now()}`;
  const feedback = `请补充窄窗口下的验证结果 ${title}`;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const card = (name: string) =>
    page.getByRole("region", { name, exact: true }).getByRole("article").filter({ hasText: title });
  const closeBoard = () =>
    page.getByRole("dialog").getByRole("button", { name: "关闭看板", exact: true }).click();

  await page.goto(url);
  const views = page.getByRole("navigation", { name: "项目视图" });
  await views.waitFor();
  assert.ok(await views.evaluate((nav) => nav.scrollWidth <= nav.clientWidth));
  await page
    .getByRole("region", { name: "项目待办" })
    .getByRole("button", { name: /是否允许下滑关闭面板/ })
    .click();
  const decision = page.getByRole("region", { name: "处理决策" });
  const outcome = "同意下滑关闭，保留草稿";
  await decision.getByLabel("决策内容").fill(outcome);
  await button("确认决策").click();
  await decision.getByLabel("决策内容").waitFor({ state: "hidden" });
  await page.getByRole("dialog").getByText(outcome).first().waitFor();
  await closeBoard();

  await button("任务看板").click();
  await button("新建任务").click();
  await page.getByLabel("所属目标", { exact: true }).selectOption({ label: "大屏面板布局" });
  await page.getByLabel("任务名称").fill(title);
  await button("创建任务").click();
  await card("待分配").getByRole("button", { name: "分配任务" }).click();
  const workers = page.getByLabel("执行会话", { exact: true });
  const wake = workers.getByRole("option", { name: /^wake-up time · / });
  assert.ok(await wake.isEnabled(), "wake-up time must be available for assignment");
  await workers.selectOption({ label: await wake.innerText() });
  await button("确认分配").click();

  async function submit(round: number) {
    await card("执行中")
      .getByRole("button", { name: /wake-up time/ })
      .click();
    await page
      .getByText(round === 1 ? title : feedback)
      .first()
      .waitFor();
    await page.locator('textarea[name="chat-message"]').fill("提交审查");
    await button("发送").click();
    await page
      .getByText(/已向 Lead 汇报。请回到工作台/)
      .nth(round - 1)
      .waitFor({ timeout: START_SPACING_MS + 12_000 });
    await button("项目工作台").click();
    await button("任务看板").click();
    await card("待验收").getByRole("button", { name: "去验收" }).click();
    await page.getByRole("region", { name: "任务验收" }).getByText("wake-up time").waitFor();
  }

  await submit(1);
  await button("退回修改").click();
  await page.getByLabel("修改意见").fill(feedback);
  await button("发送给原 Worker").click();
  await page
    .getByRole("status")
    .filter({ hasText: `已退回修改 · ${title}` })
    .waitFor();
  await closeBoard();

  await submit(2);
  await button("验收通过").click();
  await page.getByRole("button", { name: /^确认(手动)?验收$/ }).click();
  await page
    .getByRole("status")
    .filter({ hasText: `已验收 · ${title}` })
    .waitFor();
  await closeBoard();
  await card("已完成").waitFor();
  await page.reload();
  await button("任务看板").click();
  await card("已完成").getByRole("button", { name: title, exact: true }).waitFor();
  console.log("PASS project: decision, creation, dispatch, rework, acceptance and reload");
}

export async function planning(page: Page, url: string) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const goal = "窄屏下保留工作树筛选";
  const criterion = "关闭侧栏再打开，仍显示所选工作树";
  await page.goto(url);
  await button("需求池").click();
  await page.getByLabel("新需求", { exact: true }).fill(goal);
  await button("添加需求").click();
  await page.getByLabel("选择 " + goal, { exact: true }).check();
  await button("创建单任务").click();
  await page.getByRole("region", { name: "执行前预检" }).waitFor();
  await page.getByText("文件范围与验收标准", { exact: true }).click();
  await page.getByLabel("验收标准 1", { exact: true }).fill(criterion);
  await button("资源预算").click();
  await page.getByRole("region", { name: "资源策略" }).waitFor();
  await page.goBack();
  await page.getByText("文件范围与验收标准", { exact: true }).click();
  assert.equal(await page.getByLabel("验收标准 1", { exact: true }).inputValue(), criterion);
  await page.reload();
  await page.getByRole("region", { name: "执行前预检" }).waitFor();
  assert.equal(await page.getByLabel("需求描述", { exact: true }).inputValue(), goal);
  console.log("PASS planning: intake, preflight, criteria, history, draft after reload");
}
