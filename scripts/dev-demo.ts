import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { demoEnvironment } from "./demo-environment";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = fs.realpathSync.native(os.tmpdir());
const base = fs.mkdtempSync(path.join(temp, "hienteam-"));
const env = demoEnvironment(base);
let active: ChildProcess | undefined;
let stopping = false;
let restarting = false;

function stop() {
  stopping = true;
  if (active?.connected) active.disconnect();
  else active?.kill();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);
process.once("disconnect", stop);

async function run(args: string[], cwd: string, serve = false) {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: serve ? ["ignore", "inherit", "inherit", "ipc"] : ["ignore", "inherit", "inherit"],
  });
  active = child;
  child.on("message", (port) => {
    if (typeof port !== "number") return;
    env.AGENT_TEAM_PORT = String(port);
    process.send?.({ port, base });
    console.log("本地演示已就绪。输入 r 回车重启并保留进度，输入 q 回车退出并删除临时数据。");
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      // With inherited stdio, disconnecting IPC on Windows can deliver exit without close.
      child.once("exit", (code, signal) => {
        if (code === 0 || stopping) resolve();
        else reject(new Error("Demo process stopped: " + (signal ?? code)));
      });
    });
  } finally {
    active = undefined;
  }
}

async function main() {
  console.log("Preparing a temporary demo in", base);
  for (const key of ["HOME", "TEMP", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME"]) {
    fs.mkdirSync(env[key]!, { recursive: true });
  }
  fs.writeFileSync(path.join(base, "config.toml"), "[workspace]\narchive_after_days = 0\n");
  await run(["--import", "tsx", "scripts/seed-demo.ts", base, "--offline"], root);
  if (stopping) return;
  await run(
    [
      path.join(root, "node_modules/vite/bin/vite.js"),
      "build",
      "--outDir",
      env.AGENT_TEAM_WEB_DIR!,
      "--logLevel",
      "warn",
    ],
    path.join(root, "webview"),
  );
  if (stopping) return;
  const input = createInterface({ input: process.stdin, terminal: false });
  input.on("line", (line) => {
    const action = line.trim().toLowerCase();
    if (action === "q") stop();
    if (action === "r" && !stopping && active?.connected && env.AGENT_TEAM_PORT !== "0") {
      restarting = true;
      active.disconnect();
    }
  });
  try {
    do {
      restarting = false;
      await run(["--import", "tsx", "scripts/serve-demo.ts"], root, true);
    } while (restarting && !stopping);
  } finally {
    input.close();
  }
}

main()
  .finally(async () => {
    if (path.dirname(base) !== temp || fs.realpathSync.native(base) !== base) {
      throw new Error("Temporary directory changed; leaving it in place: " + base);
    }
    await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 6 });
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
