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
    page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();

  await page.goto(url);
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

  await button("任务管理").click();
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
    await button("Send").click();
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
  await card("已完成").getByRole("button", { name: title, exact: true }).click();
  const detail = page.getByRole("dialog", { name: "任务详情" });
  await detail.getByText(feedback, { exact: false }).first().waitFor();
  await button("关闭详情").click();
  await button("交付中心").click();
  await page
    .getByRole("region", { name: "交付列表" })
    .getByText(title, { exact: true })
    .first()
    .waitFor();
  await button("项目设置").click();
  await button("Lead 巡检").click();
  await button("立即巡检").click();
  await page
    .getByText(/手动巡检/)
    .first()
    .waitFor();
  await button("Agent 团队").click();
  await button("团队讨论").click();
  await page.getByLabel("讨论类型").selectOption("接口约定");
  await page.getByLabel("发起话题").fill("登录字段统一用什么名称？");
  await button("发起讨论").click();
  await page.getByText("登录字段统一用什么名称？").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("回复或结论").fill("登录字段统一使用 user_id");
  await button("确认结论并置顶").click();
  await page.getByText("已置顶的结论").waitFor();
  await page.reload();
  await page.getByText("已置顶的结论").waitFor();
  await button("项目设置").click();
  await page.getByText("登录字段统一使用 user_id", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  console.log(
    "PASS project: dispatch, rework, task history, delivery, Lead inspection and mobile discussion",
  );
}
