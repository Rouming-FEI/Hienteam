import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { delivery } from "./e2e-delivery";
import { projectJourney } from "./e2e-project";
import { files, mobile } from "./e2e-workbench";

const output = process.env.HIENTEAM_E2E_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const demo = fork(new URL("./dev-demo.ts", import.meta.url), {
  execArgv: ["--import", "tsx"],
  stdio: ["pipe", "inherit", "inherit", "ipc"],
});
const exit = once(demo, "exit");
async function ready() {
  const [info] = (await Promise.race([
    once(demo, "message", { signal: AbortSignal.timeout(90000) }),
    exit.then(([code]) => {
      throw new Error("Demo stopped: " + String(code));
    }),
  ])) as [{ port: number; base: string }];
  return info;
}

async function scenario(name: string, run: (page: Page) => Promise<void>, phone = false) {
  console.log("Testing", name);
  const page = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 960 },
    isMobile: phone,
    hasTouch: phone,
  });
  page.setDefaultTimeout(12000);
  const errors: Error[] = [];
  page.on("pageerror", (e) => errors.push(e));
  try {
    await run(page);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(await page.locator("body").ariaSnapshot({ timeout: 2500 }).catch(String));
    throw error;
  } finally {
    if (output) await page.screenshot({ path: path.join(output, name + ".png") });
    await page.close();
  }
}

try {
  const { base, port } = await ready();
  const url = `http://127.0.0.1:${port}/`;
  const restart = async () => {
    const listening = ready();
    demo.stdin!.write("r\n");
    assert.deepEqual(await listening, { base, port });
  };
  await scenario("delivery", (page) => delivery(page, url, restart));
  await scenario("files", (page) => files(page, url, base));
  await scenario("project", (page) => projectJourney(page, url));
  await scenario("mobile", (page) => mobile(page, url), true);
} finally {
  if (demo.connected) demo.disconnect();
  await browser.close();
  await exit;
  assert.equal(demo.exitCode, 0, "temporary server did not exit cleanly");
}
