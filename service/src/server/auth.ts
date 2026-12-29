import * as crypto from "crypto";
import type * as http from "http";
import type { AuthConfig } from "../config/config";

export function listenHost(value: string | undefined): string {
  const host = value?.trim();
  return !host || host.toLowerCase() === "localhost" ? "127.0.0.1" : host;
}

export function validateAccess(host: string, auth: AuthConfig | null): void {
  if (!auth) {
    if (host === "127.0.0.1" || host === "::1") return;
    throw new Error("A non-loopback AGENT_TEAM_HOST requires [auth] in config.toml");
  }
  for (const key of ["password", "session_secret"] as const) {
    const value = auth[key].trim().toLowerCase();
    if (!value || ["changeme", "generate-a-random-hex-string", "..."].includes(value)) {
      throw new Error(`Replace the example [auth] ${key} before enabling login`);
    }
  }
}

export function sameAuth(a: AuthConfig | null, b: AuthConfig | null): boolean {
  return (
    a?.username === b?.username &&
    a?.password === b?.password &&
    a?.session_secret === b?.session_secret &&
    a?.max_age_days === b?.max_age_days
  );
}

// Cookie sessions for the one configured user. The config is read on every
// call: config.toml hot-reloads.
export class Auth {
  constructor(private config: () => AuthConfig | null) {}

  get enabled(): boolean {
    return !!this.config();
  }

  isAuthenticated(req: http.IncomingMessage): boolean {
    return this.authenticatedUntil(req) > Date.now();
  }

  authenticatedUntil(req: http.IncomingMessage): number {
    const auth = this.config();
    if (!auth) return Infinity;
    const token = parseCookies(req.headers.cookie)["agent_team_session"];
    if (!token) return 0;
    const [user, time, sig, extra] = token.split(":");
    const expires = Number(time);
    if (
      extra !== undefined ||
      !sig ||
      user !== encodeURIComponent(auth.username) ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now()
    )
      return 0;
    const expected = Buffer.from(this.signToken(`${user}:${time}`, auth));
    const actual = Buffer.from(sig);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
      ? expires
      : 0;
  }

  handleLogin(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    if (req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(LOGIN_PAGE);
      return;
    }

    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 8192) {
          res.statusCode = 413;
          res.end();
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString();
        const params = new URLSearchParams(body);
        const auth = this.config();
        if (!auth) {
          res.writeHead(403).end();
          return;
        }
        if (params.get("username") === auth.username && params.get("password") === auth.password) {
          const cookie = this.makeSessionCookie(auth);
          const maxAge = auth.max_age_days * 86400;
          res.setHeader(
            "Set-Cookie",
            `agent_team_session=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
          );
          res.statusCode = 302;
          // Relative: the app may live under a reverse-proxy prefix, and a
          // home-screen app that navigates outside its manifest scope gets
          // Safari's toolbar back.
          res.setHeader("Location", "./");
          res.end();
        } else {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(LOGIN_PAGE.replace("<!--ERROR-->", '<p role="alert">用户名或密码错误</p>'));
        }
      });
      return;
    }

    res.statusCode = 405;
    res.end();
  }

  private signToken(payload: string, auth: AuthConfig): string {
    return crypto
      .createHmac("sha256", auth.session_secret)
      .update(JSON.stringify([payload, auth.password, auth.max_age_days]))
      .digest("hex");
  }

  private makeSessionCookie(auth: AuthConfig): string {
    const expires = Date.now() + auth.max_age_days * 86400 * 1000;
    const payload = `${encodeURIComponent(auth.username)}:${expires}`;
    const sig = this.signToken(payload, auth);
    return `${payload}:${sig}`;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const pair of header.split(";")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    result[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return result;
}

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Hienteam">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<title>登录 · Hienteam</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{color-scheme:dark;background:#0a1015;color:#d5dde5;font:15px "Segoe UI",system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;min-height:100dvh;padding:18px}
form{background:#12171c;border:1px solid #293139;border-radius:14px;padding:clamp(22px,6vw,32px);width:min(100%,380px);box-shadow:0 12px 40px rgb(0 0 0 / 30%)}
h1{font-size:22px;font-weight:650;margin-bottom:26px;color:#f2f5f9}
p{color:#f58189;margin-bottom:16px}
label{display:block;font-size:14px;margin-bottom:8px;color:#aeb9c5}
input,button{width:100%;height:44px;border-radius:9px;font:inherit}
input{padding:0 12px;border:1px solid #414a53;background:#0d1217;color:#f2f5f9;font-size:16px;margin-bottom:18px}
input:focus,button:focus-visible{outline:2px solid #62efbd;outline-offset:2px}
button{margin-top:6px;border:none;background:#62efbd;color:#071811;font-weight:600;cursor:pointer}
button:hover{background:#88f7cf}
button:active{background:#51cca1}
</style>
</head><body>
<form method="POST" action="login">
<h1>登录 Hienteam</h1>
<!--ERROR-->
<label for="user">用户名</label><input id="user" name="username" autocomplete="username" required>
<label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">登录</button>
</form>
</body></html>`;
