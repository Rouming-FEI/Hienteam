import { execFileSync } from "node:child_process";
import type { Handoff } from "../../../shared/handoff";
import type { TaskTree } from "../../../shared/teams";
import { checkEnv, clean } from "../repo/review";

export function brief(text: string) {
  return clean(text)
    .replace(/(\w+:\/\/)[^/\s@]+@/gi, "$1[已隐藏]@")
    .replace(
      /\b(?:basic\s+[a-z\d+/=]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|xox[baprs]-[\w-]+)\b/gi,
      "[已隐藏]",
    )
    .replace(/(--(?:token|password|api-key|secret)\s+).*/gi, "$1[已隐藏]")
    .trim()
    .slice(0, 1600);
}

export function checkoutScope(cwd?: string, tree?: TaskTree, base?: string): Handoff["scope"] {
  const scope: Handoff["scope"] = {
    cwd: cwd && brief(cwd),
    base: base && brief(base),
    branch: tree && brief(tree.branch),
    files: null,
  };
  if (!cwd) return scope;
  const run = (...args: string[]) =>
    execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd,
      env: checkEnv(),
      timeout: 1500,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).split("\0");
  try {
    const files = new Set<string>();
    for (const line of run(
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--no-renames",
      "--untracked-files=all",
      "--ignore-submodules=all",
    )) {
      if (line.startsWith("# branch.oid ")) {
        const head = line.slice(13);
        scope.head = head === "(initial)" ? undefined : brief(head);
      } else if (line.startsWith("# branch.head ")) {
        const branch = line.slice(14);
        scope.branch = branch === "(detached)" ? undefined : brief(branch);
      } else if (line.startsWith("? ")) files.add(line.slice(2));
      else if (line.startsWith("1 ") || line.startsWith("u ")) {
        const fields = line.startsWith("1 ") ? 8 : 10;
        files.add(line.split(" ").slice(fields).join(" "));
      }
    }
    if (base && scope.head && base !== scope.head) {
      if (!/^[a-f0-9]{7,64}$/i.test(base)) return scope;
      for (const file of run(
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        base,
        "HEAD",
        "--",
      )) {
        if (file) files.add(file);
      }
    }
    scope.files = [];
    for (const file of files) {
      if (scope.files.length === 100) {
        scope.omitted = files.size - scope.files.length;
        break;
      }
      scope.files.push(brief(file));
    }
  } catch {
    // A missing checkout or an oversized result is not evidence of a clean tree.
  }
  return scope;
}
