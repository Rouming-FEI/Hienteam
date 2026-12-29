import { it, expect } from "vitest";
import * as path from "path";
import * as os from "os";
import { demoEnvironment } from "../../../scripts/demo-environment";

it("builds the demo profile without inheriting the user's service or account settings", () => {
  const base = path.join(os.tmpdir(), "本地演示 [two words]");
  const user = {
    HOME: "personal",
    USERPROFILE: "personal",
    PATH: "tools",
    SystemRoot: "winroot",
    AGENT_TEAM_BASE_DIR: "real",
    AGENT_TEAM_HOST: "0.0.0.0",
    AGENT_TEAM_PORT: "9800",
    CODEX_HOME: "personal",
    GIT_DIR: "real",
    GIT_CONFIG_GLOBAL: "personal",
    GEMINI_API_KEY: "example",
    GH_TOKEN: "example",
    NODE_OPTIONS: "--inspect",
  };
  const env = demoEnvironment(base, user);
  expect(env).toMatchObject({
    PATH: "tools",
    SystemRoot: "winroot",
    AGENT_TEAM_BASE_DIR: base,
    AGENT_TEAM_HOST: "127.0.0.1",
    AGENT_TEAM_PORT: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
  });
  for (const key of ["GEMINI_API_KEY", "GH_TOKEN", "GIT_DIR", "NODE_OPTIONS"])
    expect(env).not.toHaveProperty(key);
  for (const key of [
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CONFIG_HOME",
    "CODEX_HOME",
    "GIT_CONFIG_GLOBAL",
    "TEMP",
    "TMP",
    "TMPDIR",
  ]) {
    expect(env[key]).toMatch(new RegExp("^.+"));
    expect(env[key]!.startsWith(base + path.sep)).toBe(true);
  }
  expect(user.HOME).toBe("personal");
});
