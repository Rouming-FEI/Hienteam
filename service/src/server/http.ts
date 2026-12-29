import type * as http from "http";
import * as path from "path";
import type { Auth } from "./auth";
import { panelRequest, type PanelRequest } from "../project/task-board";
import { requestSchema, type ReviewService } from "../project/review";
import type { VoiceConfig } from "../config/config";
import { MediaPreviewCache } from "./media";
import type { VoiceContext } from "./voice";
import { Assets } from "./http/assets";
import { readJsonBody } from "./http/body";
import { Files, type FileSources } from "./http/files";
import { HtmlPreviews } from "./http/html-previews";
import { hasUiRequestHeader, isTrustedRequestOrigin } from "./http/request-policy";
import { handleSnapshot } from "./http/snapshots";
import { handleTranscribe } from "./http/transcription";
import { handleUpload, serveUpload } from "./http/uploads";
import {
  Previews,
  localRequest,
  matchWorkspacesToPreviews,
  parseUiRoute,
  type WorkspaceMatchInfo,
} from "./http/previews";
import { json, writeError } from "./http/response";

interface HttpOptions extends FileSources {
  auth: Auth;
  webDir: string;
  uploadsDir: string;
  baseDir: string;
  mediaCache?: MediaPreviewCache;
  voiceConfigOf?: () => VoiceConfig | null;
  voiceContextOf?: (workspaceId: string) => VoiceContext | undefined;
  previews?: Previews;
  workspacesOf?: () => WorkspaceMatchInfo[];
  demo?: boolean;
  reviews?: ReviewService;
  exportPending?: () => unknown[];
  changeTask?: (request: PanelRequest) => { action: string } | Promise<{ action: string }>;
}

function directLoopback(req: http.IncomingMessage): boolean {
  return (
    localRequest(req) &&
    !req.headers["x-forwarded-host"] &&
    !req.headers["x-forwarded-proto"] &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "")
  );
}

// Everything that is not the WebSocket: login, the app bundle, uploads,
// file previews and layout debug snapshots.
export class HttpHandler {
  private assets: Assets;
  private files: Files;
  private htmlPreviews: HtmlPreviews;
  private mediaCache: MediaPreviewCache;

  private readonly previews: Previews;
  private readonly auth: Auth;

  constructor(private readonly options: HttpOptions) {
    this.auth = options.auth;
    this.mediaCache = options.mediaCache ?? new MediaPreviewCache();
    this.assets = new Assets(options.webDir);
    this.previews = options.previews ?? new Previews();
    this.files = new Files(this.mediaCache, options, options.demo);
    this.htmlPreviews = new HtmlPreviews(options);
  }

  buildId(): string {
    return this.assets.buildId();
  }

  private legacy = new Map<string, string>();
  private sockets = new WeakMap<http.IncomingMessage, string>();

  async authorizeSocket(req: http.IncomingMessage) {
    if (!isTrustedRequestOrigin(req)) return false;
    if (!this.auth.enabled && !directLoopback(req)) return false;
    if (!this.auth.isAuthenticated(req)) return false;
    const { id, pathname } = parseUiRoute(
      decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname),
    );
    if (pathname !== "/ws" && pathname !== "/") return false;
    if (this.options.demo && id !== null) return false;
    const target =
      id === null
        ? this.assets
        : (await this.previews.list()).find((t) => t.info.id === id)?.assets;
    if (!target) return false;
    let build = target.buildId();
    if (pathname === "/") {
      const key = id ?? "production";
      build = this.legacy.get(key) ?? build;
      this.legacy.set(key, build);
    }
    this.sockets.set(req, build);
    return true;
  }

  socketBuild(req: http.IncomingMessage) {
    return this.sockets.get(req);
  }

  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    void this.route(req, res).catch((e: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      req.resume();
      res.statusCode = 500;
      res.end(String(e));
    });
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { demo, workspacesOf, changeTask, reviews, baseDir, uploadsDir } = this.options;
    const url = new URL(req.url ?? "/", "http://localhost");
    // Normalised before the auth check: "/icons/..%2findex.html" must not
    // count as a public icon.
    const decoded = decodeURIComponent(url.pathname);
    const full = path.posix.normalize(decoded);
    const { id, pathname } = parseUiRoute(full);
    if (
      demo &&
      (id !== null ||
        !localRequest(req) ||
        (!["GET", "HEAD"].includes(req.method ?? "") &&
          !((pathname === "/api/review" || pathname === "/api/tasks") && req.method === "POST")))
    ) {
      return json(res, 403, { error: "本地演示仅支持浏览项目和文字会话。" });
    }
    const redirect = (location: string) => {
      res.writeHead(302, { "Cache-Control": "no-store", Location: location });
      res.end();
    };
    if (
      (decoded.startsWith("/preview/") || id !== null) &&
      (decoded !== full || /%2f/i.test(url.pathname))
    )
      return json(res, 404, { error: "Invalid preview route" });
    if (!this.auth.enabled && !directLoopback(req)) {
      if (
        id !== null &&
        (pathname === "/" || pathname === "" || pathname === "/index.html") &&
        (req.headers["sec-fetch-dest"] === "document" || req.headers.accept?.includes("text/html"))
      ) {
        const ws = url.searchParams.get("ws");
        const prodHref =
          (pathname === "" ? "../" : "../../") + (ws ? `?ws=${encodeURIComponent(ws)}` : "");
        res.writeHead(403, {
          "Cache-Control": "private, no-store",
          "Content-Type": "text/html; charset=utf-8",
        });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>Preview unavailable</title><body style="margin:0;padding:24px;background:#282c34;color:#d7dae0;font:14px/1.5 system-ui,sans-serif"><p>UI previews are only available on loopback when authentication is disabled.</p><p><a href="${prodHref}" style="color:#a9bcf0">Return to Production</a></p></body>`,
        );
        return;
      }
      if (id !== null || pathname === "/api/ui") return json(res, 401, { error: "Unauthorized" });
      return json(res, 403, { error: "Anonymous access requires a direct loopback connection" });
    }
    // Capability-scoped HTML preview assets are served independently of cookie
    // authority and never fall through to app routes or login redirects.
    const htmlPreviewMatch = /^\/html-preview\/([^/]+)\/(.+)$/.exec(pathname);
    if (htmlPreviewMatch) {
      const rawTail = url.pathname
        .slice(url.pathname.indexOf("/html-preview/") + "/html-preview/".length)
        .replace(/^[^/]+\//, "");
      this.htmlPreviews.handleServe(req, res, htmlPreviewMatch[1], rawTail);
      return;
    }

    if (this.auth.enabled && full === "/login") return this.auth.handleLogin(req, res);
    const publicAsset = full === "/manifest.webmanifest" || full.startsWith("/icons/");
    const ui = pathname === "/api/ui";
    const isProtectedApi =
      pathname.startsWith("/api/") || pathname === "/upload" || pathname === "/debug/snapshot";
    if (isProtectedApi && !isTrustedRequestOrigin(req)) {
      return json(res, 403, { error: "Forbidden origin" });
    }
    if (!publicAsset && !this.auth.isAuthenticated(req)) {
      if (
        ui ||
        (isProtectedApi && hasUiRequestHeader(req)) ||
        (id !== null &&
          pathname !== "/" &&
          pathname !== "" &&
          pathname !== "/index.html" &&
          req.headers["sec-fetch-dest"] !== "document" &&
          !req.headers.accept?.includes("text/html"))
      )
        return json(res, 401, { error: "Unauthorized" });
      return redirect(id === null ? "login" : "../".repeat(full.split("/").length - 2) + "login");
    }
    const targets = !demo && (id !== null || ui) ? await this.previews.list() : [];
    const preview = targets.find((t) => t.info.id === id);
    if (id !== null) {
      if (!preview) {
        if (pathname === "/" || pathname === "/index.html") return redirect("../../" + url.search);
        if (pathname === "") return redirect("../" + url.search);
        return json(res, 404, { error: "Preview removed" });
      }
      if (pathname === "") return redirect(id + "/" + url.search);
    }
    if (req.method === "GET" && ui) {
      const productionBuildId = this.buildId();
      const workspaceMatches = matchWorkspacesToPreviews(targets, workspacesOf?.() ?? []);
      const enriched = targets.map((t) => ({
        ...t.info,
        workspaceIds: workspaceMatches.get(t.info.id) ?? [],
      }));
      const distinctPreviews = enriched.filter(
        (p) => !productionBuildId || !p.buildId || p.buildId !== productionBuildId,
      );
      const currentInfo = preview
        ? (enriched.find((p) => p.id === preview.info.id) ?? preview.info)
        : { id: "production", buildId: productionBuildId };
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          productionBuildId,
          current: currentInfo,
          previews: distinctPreviews,
        }),
      );
      return;
    }

    if (req.method === "GET" && pathname === "/api/unsaved") {
      if (!hasUiRequestHeader(req)) return json(res, 403, { error: "Missing UI header" });
      const workspaces = this.options.exportPending?.();
      if (!workspaces?.length) return json(res, 404, { error: "已无待恢复会话。" });
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", 'attachment; filename="unsaved-conversations.json"');
      return json(res, 200, { exportedAt: Date.now(), workspaces });
    }

    if (req.method === "POST" && (pathname === "/api/review" || pathname === "/api/tasks")) {
      if (!hasUiRequestHeader(req)) return json(res, 403, { error: "Missing UI header" });
      const body = await readJsonBody(req, res, pathname === "/api/tasks" ? 65536 : 16384, {
        tooLarge: "请求过长",
        invalid: "无效的请求",
      });
      if (body === undefined) return;

      const authorized = () => !res.destroyed && this.auth.isAuthenticated(req);
      if (!authorized()) return json(res, 401, { error: "请重新登录" });
      try {
        if (pathname === "/api/tasks") {
          if (!changeTask) return json(res, 404, { error: "任务看板暂不可用。" });
          const parsed = panelRequest.safeParse(body);
          if (!parsed.success) return json(res, 400, { error: "请检查任务内容、角色和依赖关系。" });
          const result = await changeTask(parsed.data);
          if (!authorized()) return json(res, 401, { error: "请重新登录" });
          return json(res, 200, result);
        }
        if (!reviews) return json(res, 404, { error: "任务验收暂不可用。" });
        const parsed = requestSchema.safeParse(body);
        if (!parsed.success) return json(res, 400, { error: "请检查任务、决策内容或修改意见。" });
        const result = await reviews.handle(parsed.data, authorized);
        if (!authorized()) return json(res, 401, { error: "请重新登录" });
        return json(res, 200, result);
      } catch (error) {
        const message =
          error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)
            ? error.message
            : "操作未完成，请检查目标状态后刷新。";
        return json(res, 409, { error: message });
      }
    }

    const onError = (error: unknown) => writeError(req, res, error);
    if (req.method === "POST" && pathname === "/debug/snapshot") {
      return handleSnapshot(baseDir, req, res).catch(onError);
    }

    if (req.method === "GET" && pathname === "/api/files/roots") {
      return this.files.handleRoots(url, res).catch(onError);
    }

    if (req.method === "GET" && pathname === "/api/files/list") {
      return this.files.handleList(url, res).catch(onError);
    }

    if (
      (req.method === "GET" && (pathname === "/api/file" || pathname === "/api/file/raw")) ||
      (req.method === "HEAD" && pathname === "/api/file/raw")
    ) {
      return this.files.handleFile(req, url, pathname === "/api/file/raw", res).catch(onError);
    }

    if (req.method === "POST" && pathname === "/api/html-previews") {
      if (!hasUiRequestHeader(req)) return json(res, 403, { error: "Missing UI header" });
      return this.htmlPreviews.handleCreate(req, res).catch(onError);
    }

    const revokeHtmlMatch =
      req.method === "DELETE" ? /^\/api\/html-previews\/([a-f0-9]{16,64})$/.exec(pathname) : null;
    if (revokeHtmlMatch) {
      if (!hasUiRequestHeader(req)) return json(res, 403, { error: "Missing UI header" });
      this.htmlPreviews.handleRevoke(revokeHtmlMatch[1], res);
      return;
    }

    if (req.method === "POST" && pathname === "/api/open") {
      return this.files.handleOpen(req, res).catch(onError);
    }

    if (req.method === "POST" && pathname === "/api/transcribe") {
      const { voiceConfigOf, voiceContextOf = () => undefined } = this.options;
      handleTranscribe(voiceConfigOf?.() ?? null, voiceContextOf, req, url, res);
      return;
    }

    if (req.method === "GET" && (pathname === "/api/diff" || pathname === "/api/diff/file")) {
      return this.files.handleDiff(url, pathname === "/api/diff/file", res);
    }

    if (req.method === "POST" && pathname === "/upload") {
      return handleUpload(uploadsDir, req, res).catch(onError);
    }

    if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/uploads/")) {
      return serveUpload(req, res, url, pathname, uploadsDir, this.mediaCache);
    }
    if (preview) return preview.assets.serve(req, res, pathname, preview.release);
    await this.assets.serve(req, res, pathname);
  }
}
