import * as path from "node:path";

export function demoEnvironment(
  base: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const home = path.join(base, "profile");
  const tmp = path.join(base, "tmp");
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "TZ",
  ]) {
    if (source[key]) env[key] = source[key];
  }
  return {
    ...env,
    AGENT_TEAM_BASE_DIR: base,
    AGENT_TEAM_HOST: "127.0.0.1",
    AGENT_TEAM_PORT: "0",
    AGENT_TEAM_WEB_DIR: path.join(base, "web"),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    CODEX_HOME: path.join(home, ".codex"),
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
  };
}
