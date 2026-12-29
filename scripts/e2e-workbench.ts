import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";

async function openWorkspace(page: Page, url: string) {
  await page.goto(url);
  await page
    .getByRole("region", { name: "团队会话" })
    .getByRole("button", { name: /mobile panels/ })
    .click();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
}

export async function files(page: Page, url: string, base: string) {
  await openWorkspace(page, url);
  const pane = page.getByRole("region", { name: "Files", exact: true });
  await pane.getByRole("button", { name: /^文件/ }).click();
  await pane.getByRole("treeitem", { name: /NOTES.md/ }).dblclick();
  const tab = page.getByRole("tab", { name: /NOTES.md/ });
  await tab.waitFor();
  await page.getByRole("heading", { name: "Mobile panels" }).waitFor();
  await page.reload();
  await tab.waitFor();
  await page.getByRole("heading", { name: "Mobile panels" }).waitFor();
  await pane.getByRole("button", { name: /Show changed files only/ }).click();
  const changes = page.getByRole("tree", { name: "Changed files" });
  await changes.getByRole("treeitem", { name: /styles.css/ }).click();
  await page.getByRole("tab", { name: /styles.css/ }).waitFor();
  await page.getByText("sheet header: 44px touch targets", { exact: false }).first().waitFor();
  const file = join(base, "demo", "agent-team-wt", "mobile-panels", "webview", "src", "styles.css");
  await appendFile(file, "\n/* OfflineRefreshMarker */\n");
  await pane.getByRole("button", { name: "More Explorer actions" }).click();
  await page.getByRole("menuitem", { name: "Refresh", exact: true }).click();
  await page
    .getByText(/OfflineRefreshMarker/)
    .first()
    .waitFor();
  console.log("PASS files: file, pinned tab restore, diff refresh");
}

export async function mobile(page: Page, url: string) {
  await openWorkspace(page, url);
  const input = page.locator('textarea[name="chat-message"]');
  await input.tap();
  const draft = "移动端草稿";
  await page.keyboard.insertText(draft);
  await page.setViewportSize({ width: 390, height: 460 });
  await page.waitForFunction(() => {
    const el = document.querySelector('textarea[name="chat-message"]');
    return (
      el && document.activeElement === el && el.getBoundingClientRect().bottom <= window.innerHeight
    );
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const transcript = page.locator(".messages");
  await transcript.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForFunction(() => {
    const el = document.querySelector(".messages");
    return el && el.scrollTop + el.clientHeight < el.scrollHeight - 20;
  });
  const drawer = page.getByRole("region", { name: "Files", exact: true });
  await drawer.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Files", exact: true }).tap();
  const diff = drawer.getByRole("treeitem", { name: /styles.css/ });
  await diff.tap();
  const editor = page.getByRole("region", { name: "Editor" });
  await editor.getByText("sheet header: 44px touch targets", { exact: false }).first().waitFor();
  await editor.getByRole("button", { name: "Back", exact: true }).tap();
  await diff.waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.equal(await input.inputValue(), draft);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log("PASS mobile: viewport resize, input, scroll, drawer and draft");
}
