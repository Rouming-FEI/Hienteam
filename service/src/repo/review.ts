import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

const exec = promisify(execFile);
const gitOptions = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotePath=false",
];
const diffOptions = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
const limit = 24000;

export function clean(text: string) {
  return stripVTControlCharacters(text)
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi,
      "[已隐藏密钥]",
    )
    .replace(
      /((?:password|passwd|token|secret|api[_-]?key|authorization|cookie|credential)["']?\s*[:=]\s*).*/gi,
      "$1[已隐藏]",
    )
    .replace(
      /\b(?:bearer\s+[\w.+/=-]+|sk-[\w-]{8,}|gh[pousr]_[\w-]+|github_pat_[\w-]+|AKIA[A-Z0-9]{16})/gi,
      "[已隐藏]",
    )
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[已隐藏]@");
}

export function checkEnv() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "ComSpec",
    "WINDIR",
    "PATHEXT",
    "TMP",
    "TEMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "TZ",
    "GIT_CONFIG_NOSYSTEM",
    "GIT_CONFIG_GLOBAL",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { ...env, CI: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file" };
}

export async function git(cwd: string, ...args: string[]) {
  const { stdout } = await exec("git", [...gitOptions, ...args], {
    cwd,
    env: checkEnv(),
    windowsHide: true,
    timeout: 12000,
    maxBuffer: 8 * 1024 * 1024,
    encoding: "utf8",
  });
  return stdout;
}

export function whitespaceCheck(base: string) {
  return ["git", ...gitOptions, ...diffOptions, "--check", base, "--"];
}

export async function snapshot(project: string, directory: string, start?: string) {
  const [root, cwd] = await Promise.all([fs.realpath(project), fs.realpath(directory)]);
  const trees = await git(root, "worktree", "list", "--porcelain", "-z");
  const registered = trees.split("\0\0").some((entry) => {
    const row = entry.split("\0")[0];
    return row.startsWith("worktree ") && path.relative(cwd, row.slice(9)) === "";
  });
  if (!registered) throw new Error("工作目录不在项目的 Git 工作树中");
  const refs = async () => (await git(cwd, "rev-parse", "HEAD")).trim();
  const [revision, status, index] = await Promise.all([
    git(cwd, "rev-parse", "HEAD", "--abbrev-ref", "HEAD", "--absolute-git-dir"),
    git(cwd, "status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all"),
    git(
      cwd,
      "diff",
      "--cached",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--no-ext-diff",
      "-z",
      "HEAD",
      "--",
    ),
  ]);
  const [head, branch, gitDir] = revision.trimEnd().split(/\r?\n/);
  if (!/^[0-9a-f]{40,64}$/.test(head) || !branch || !gitDir) throw new Error("无法确认工作树版本");
  const metadata = await fs.stat(gitDir, { bigint: true });
  const main = start ?? (root === cwd ? head : (await git(root, "rev-parse", "HEAD")).trim());
  const base = head === main ? head : (await git(cwd, "merge-base", main, head)).trim();
  if (start && base !== start) throw Error("当前提交不再包含任务基准，请先核对分支。");
  const hash = createHash("sha256").update(
    JSON.stringify([
      cwd,
      gitDir,
      String(metadata.ino),
      String(metadata.birthtimeNs),
      head,
      branch,
      base,
      status,
      index,
    ]),
  );
  const entries = status.split("\0").filter(Boolean);
  if (entries.length > 1500) throw new Error("未提交文件过多");
  const added: string[] = [];
  let bytes = 0;
  for (const line of entries) {
    const name = line.slice(3);
    const file = path.resolve(cwd, name);
    const relative = path.relative(cwd, file);
    if (
      !relative ||
      relative.startsWith(".." + path.sep) ||
      relative === ".." ||
      path.isAbsolute(relative)
    )
      throw new Error("无法确认文件位置");
    const meta = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!meta) {
      if (!line.slice(0, 2).includes("D")) throw new Error("文件已改变");
      continue;
    }
    if (meta.isSymbolicLink()) {
      hash.update(JSON.stringify([name, await fs.readlink(file)]));
      continue;
    }
    bytes += meta.size;
    if (
      !meta.isFile() ||
      bytes > 64 * 1024 * 1024 ||
      path.relative(file, await fs.realpath(file)) !== ""
    )
      throw new Error("无法安全读取变更文件");
    const data = await fs.readFile(file);
    hash.update(JSON.stringify([name, meta.mode, data.length])).update(data);
    if (line.startsWith("??") && added.length < 60) {
      const sensitive =
        /(^|\/)(?:\.env(?:\.|$)|.*\.(?:key|pem|pfx)$|id_rsa|credentials|config\.toml)/i.test(name);
      const content =
        sensitive || data.includes(0) || data.length > 16000
          ? "（内容未预览）"
          : data
              .toString()
              .split("\n")
              .map((s) => "+" + s)
              .join("\n");
      added.push("+++ " + name + "（未跟踪）\n" + content);
    }
  }
  const [patch, current] = await Promise.all([git(cwd, ...diffOptions, base, "--"), refs()]);
  hash.update(patch);
  if (head !== current) throw new Error("版本已改变");
  const raw = [patch, ...added].filter(Boolean).join("\n");
  const diff = clean(raw).slice(0, limit);
  return {
    cwd,
    dirty: entries.length,
    head,
    branch: branch.trim(),
    base,
    fingerprint: hash.digest("hex"),
    diff,
    truncated: raw.length > limit || added.length >= 60,
  };
}

export type CheckOutcome = {
  state: "passed" | "failed" | "timeout" | "cancelled";
  output: string;
  exitCode: number | null;
  durationMs: number;
};

export function executeCheck(cwd: string, command: string[], timeoutMs: number) {
  const start = Date.now();
  const windows = process.platform === "win32";
  const child = spawn(command[0] === "node" ? process.execPath : command[0], command.slice(1), {
    cwd,
    env: checkEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached: !windows,
  });
  let stopped: "cancelled" | "timeout" | undefined;
  let output = "";
  const append = (part: string) => {
    if (output.length < limit + 1) output += part.slice(0, limit + 1 - output.length);
  };
  child.stdout.setEncoding("utf8").on("data", append);
  child.stderr.setEncoding("utf8").on("data", append);
  function stop(reason: "cancelled" | "timeout") {
    if (stopped || child.exitCode !== null || child.signalCode !== null) return;
    stopped = reason;
    if (!child.pid) return;
    if (windows) {
      execFile(
        path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, timeout: 4000 },
        (err) => {
          if (err) child.kill();
        },
      );
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
  const finished = new Promise<CheckOutcome>((resolve) => {
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    child.on("error", (e: NodeJS.ErrnoException) => {
      output = e.code === "ENOENT" ? "找不到检查程序" : "无法启动或终止检查程序";
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        state: stopped ?? (code === 0 ? "passed" : "failed"),
        exitCode: code !== null && code >= 0 ? code : null,
        output: clean(output).slice(0, limit) + (output.length > limit ? "\n… 输出已截断" : ""),
        durationMs: Date.now() - start,
      });
    });
  });
  return { cancel: () => stop("cancelled"), finished };
}
