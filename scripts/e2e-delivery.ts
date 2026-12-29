import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { Page } from "playwright";
import type { ServerMessage } from "../shared/protocol/server";
import type { ClientMessage } from "../shared/protocol/client";

export async function delivery(page: Page, url: string, restart: () => Promise<void>) {
  const sent: ClientMessage[] = [];
  let drop = false;
  let generation = 0;
  const reconnect = new EventEmitter();
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((raw) => {
      sent.push(JSON.parse(raw.toString()) as ClientMessage);
      server.send(raw);
    });
    server.onMessage((raw) => {
      const frame = JSON.parse(raw.toString()) as ServerMessage;
      if (frame.type === "init") {
        generation++;
        reconnect.emit("init");
      }
      if (drop && frame.type === "message_receipt" && frame.status === "accepted") {
        drop = false;
        void ws.close();
        void server.close();
        return;
      }
      ws.send(raw);
    });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "服务已连接" }).click();
  await page.getByText("运行诊断", { exact: true }).click();
  await page.getByRole("link", { name: "导出脱敏诊断" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "与 Lead 对话" }).click();
  const input = page.locator('textarea[name="chat-message"]');
  const send = page.getByRole("button", { name: "Send", exact: true });
  const queue = page.getByRole("button", { name: "Queue", exact: true });
  const bad = "@missing-target 保留输入";
  await input.fill(bad);
  await send.click();
  await page.getByText(/Agent not found/).waitFor();
  assert.equal(await input.inputValue(), bad);

  await input.fill("模拟耗时任务");
  await send.click();
  await queue.waitFor();
  const queued = "仅排队然后取消";
  await input.fill(queued);
  await queue.click();
  await page.getByText(queued, { exact: true }).waitFor();
  await page.getByTitle("Remove from queue").click();
  await page.getByText(queued, { exact: true }).waitFor({ state: "detached" });
  await send.waitFor();

  const marker = "回执丢失后不重复发送";
  const before = generation;
  drop = true;
  await input.fill(marker);
  await send.click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLTextAreaElement>('textarea[name="chat-message"]')?.value === "",
  );
  assert.ok(!drop && generation > before);
  assert.equal(sent.filter((f) => f.type === "send_message" && f.content === marker).length, 1);
  assert.ok(sent.some((f) => f.type === "lookup_message"));
  await send.waitFor();
  const draft = "重启时保留编辑内容";
  await input.fill(draft);
  await Promise.all([once(reconnect, "init", { signal: AbortSignal.timeout(15000) }), restart()]);
  assert.equal(await input.inputValue(), draft);
  await input.fill("");
  await page.reload();
  await page.getByText(marker, { exact: true }).waitFor();
  assert.equal(await page.getByText(marker, { exact: true }).count(), 1);
  assert.equal(await page.getByText(queued, { exact: true }).count(), 0);
  console.log("PASS delivery: reject, queue/cancel, lost receipt, reconnect, restart and draft");
}
