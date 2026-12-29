import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as http from "node:http";
import { once } from "node:events";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Server } from "../../src/server/server";
import { BrowserController } from "../../src/browser/setup";
import { QuotaMonitor } from "../../src/server/quota";
import { loadConfig } from "../../src/config/config";
import { listenHost, validateAccess } from "../../src/server/auth";

const credentials =
  '[auth]\nusername="user"\npassword="test password"\nsession_secret="test signing secret"\nmax_age_days=1\n';
let base: string;
let file: string;
let server: Server | undefined;
let url: string;
const sockets: WebSocket[] = [];
const browserInit = vi.fn(() => Promise.resolve());
beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hienteam-auth-")));
  file = path.join(base, "config.toml");
  fs.writeFileSync(path.join(base, "index.html"), "<html></html>");
  vi.stubEnv("AGENT_TEAM_HOST", "127.0.0.1");
  browserInit.mockClear();
  vi.spyOn(BrowserController.prototype, "init").mockImplementation(browserInit);
  vi.spyOn(BrowserController.prototype, "apply").mockResolvedValue();
  vi.spyOn(QuotaMonitor.prototype, "refreshIfStale").mockImplementation(() => {});
});
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  server?.close();
  server = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.promises.rm(base, { recursive: true, force: true, maxRetries: 4 });
});

async function start(config = credentials) {
  fs.writeFileSync(file, config);
  server = new Server(0, base, base);
  url = "http://127.0.0.1:" + (await server.listening);
}
async function login(password = "test password") {
  const res = await fetch(url + "/login", {
    method: "POST",
    body: new URLSearchParams({ username: "user", password }),
    redirect: "manual",
  });
  expect(res.status).toBe(302);
  return res.headers.get("set-cookie")!.split(";")[0];
}
function connect(cookie = "") {
  const ws = new WebSocket(url.replace("http:", "ws:") + "/ws", { headers: { Cookie: cookie } });
  sockets.push(ws);
  return ws;
}
async function frame(ws: WebSocket) {
  for (;;) {
    const [data] = (await once(ws, "message")) as [Buffer];
    const result = JSON.parse(data.toString()) as Record<string, unknown>;
    if (result.type !== "system_status") return result;
  }
}
function request(cookie = "") {
  return fetch(url + "/", { headers: { Cookie: cookie }, redirect: "manual" }).then(
    (r) => r.status,
  );
}

describe("service access policy", () => {
  it("defaults to loopback and requires configured credentials for every other bind", () => {
    expect(listenHost(undefined)).toBe("127.0.0.1");
    expect(listenHost(" localhost ")).toBe("127.0.0.1");
    for (const host of ["127.0.0.1", "::1"]) expect(() => validateAccess(host, null)).not.toThrow();
    fs.writeFileSync(file, credentials);
    const auth = loadConfig(base).auth!;
    // A reverse proxy can also sit in front of a loopback bind.
    expect(() => validateAccess("127.0.0.1", { ...auth, password: "changeme" })).toThrow(
      /password/,
    );
    for (const host of ["0.0.0.0", "::", "192.0.2.1", "workstation.local"]) {
      expect(() => validateAccess(host, null)).toThrow(/auth/);
      expect(() => validateAccess(host, auth)).not.toThrow();
      expect(() => validateAccess(host, { ...auth, password: "changeme" })).toThrow(/password/);
      expect(() =>
        validateAccess(host, { ...auth, session_secret: "generate-a-random-hex-string" }),
      ).toThrow(/session_secret/);
    }
  });
  it("checks the bind before starting browser setup, creating uploads or listening", () => {
    const listen = vi.spyOn(http.Server.prototype, "listen").mockImplementation(() => {
      throw new Error("unexpected listen");
    });
    vi.stubEnv("AGENT_TEAM_HOST", "0.0.0.0");
    fs.writeFileSync(file, "");
    expect(() => new Server(0, base, base)).toThrow(/auth/);
    expect(fs.existsSync(path.join(base, "uploads"))).toBe(false);
    expect(browserInit).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });
  it.each([
    "auth=false",
    "[auth]\nusername=1",
    credentials.replace("test password", "  "),
    credentials.replace("days=1", "days=nan"),
    credentials.replace("days=1", "days=0"),
    credentials.replace("days=1", "days=500000000"),
  ])("rejects malformed auth settings %#", (text) => {
    fs.writeFileSync(file, text);
    expect(() => loadConfig(base)).toThrow(/auth/);
  });
  it("allows direct anonymous loopback only and closes anonymous clients when login is enabled", async () => {
    await start("");
    expect(await request()).toBe(200);
    expect(
      (await fetch(url + "/", { headers: { "X-Forwarded-For": "192.0.2.1" }, redirect: "manual" }))
        .status,
    ).toBe(403);
    const ws = connect();
    expect(await frame(ws)).toMatchObject({ type: "init" });
    const closed = once(ws, "close");
    fs.writeFileSync(file, credentials);
    expect((await closed)[0]).toBe(1008);
    expect(await request()).toBe(302);
  }, 8000);
  it.each(["", credentials + '\n[codex]\nsandbox="danger-full-access"\n'])(
    "requires restart before disabling auth or changing sandbox %#",
    async (replacement) => {
      await start();
      const cookie = await login();
      const ws = connect(cookie);
      expect(await frame(ws)).toMatchObject({ type: "init" });
      fs.writeFileSync(file, replacement);
      const message = await frame(ws);
      expect(message.type).toBe("error");
      expect(message.message).toContain("restart");
      expect(await request()).toBe(302);
      expect(await request(cookie)).toBe(200);
    },
    8000,
  );
  it("keeps the working config on bad reload, then revokes cookies and sockets on rotation", async () => {
    await start();
    expect(await request()).toBe(302);
    const denied = connect();
    expect((await once(denied, "error"))[0]).toBeInstanceOf(Error);
    const cookie = await login();
    const ws = connect(cookie);
    expect(await frame(ws)).toMatchObject({ type: "init" });
    fs.writeFileSync(file, '[auth]\nusername="user"\npassword="private fragment"\n');
    const error = await frame(ws);
    expect(error).toMatchObject({ type: "error" });
    expect(JSON.stringify(error)).not.toContain("private fragment");
    expect(await request(cookie)).toBe(200);
    expect(await request()).toBe(302);
    ws.send(JSON.stringify({ type: "ping" }));
    expect(await frame(ws)).toMatchObject({ type: "pong" });
    const closed = once(ws, "close");
    fs.writeFileSync(file, credentials.replace("test password", "new password"));
    expect((await closed)[0]).toBe(1008);
    expect(await request(cookie)).toBe(302);
    expect(await request(await login("new password"))).toBe(200);
  }, 11000);
  it("stops an expired connection before it can send or receive more data", async () => {
    await start();
    const cookie = await login();
    const ws = connect(cookie);
    expect(await frame(ws)).toMatchObject({ type: "init" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400_001);
    expect(await request(cookie)).toBe(302);
    const closed = once(ws, "close");
    ws.send(JSON.stringify({ type: "ping" }));
    expect((await closed)[0]).toBe(1008);
  });
});
