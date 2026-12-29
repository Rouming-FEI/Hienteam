import * as crypto from "crypto";
import type * as http from "http";
import { resolveWorkspaceFile } from "../../repo/files";
import {
  buildHtmlPreviewSnapshot,
  HtmlPreviewError,
  type PreviewAsset,
} from "../../repo/html-preview";
import { resolveProjectPath } from "../../project/paths";
import { readJsonForm } from "./body";
import type { FileSources } from "./files";
import { json } from "./response";

export type HtmlPreviewMode = "static" | "interactive";

interface HtmlPreviewGrant {
  id: string;
  capability: string;
  expiresAt: number;
  mode: HtmlPreviewMode;
  assets: Map<string, PreviewAsset>;
  cspOriginBase: string | null;
}

const GRANT_TTL_MS = 5 * 60_000;
const MAX_ACTIVE_GRANTS = 16;
const CAPABILITY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const SAFE_ORIGIN_BASE_RE = /^https?:\/\/[a-zA-Z0-9._:\-[\]]+(?:\/[a-zA-Z0-9._~%-]+)*\/$/;
const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=()";

function decodeAssetPath(rawPath: string): string | null {
  if (!rawPath || rawPath.length > 512 || rawPath.includes("\0") || rawPath.includes("\\")) {
    return null;
  }
  const segments = rawPath.split("/");
  const decoded: string[] = [];
  for (const seg of segments) {
    if (!seg) return null;
    let d: string;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (!d || d === "." || d === ".." || d.includes("/") || d.includes("\\") || d.includes("\0")) {
      return null;
    }
    decoded.push(d);
  }
  return decoded.join("/");
}

function deriveOriginBase(req: http.IncomingMessage, clientBase?: string): string | null {
  const hostRaw =
    (Array.isArray(req.headers["x-forwarded-host"])
      ? req.headers["x-forwarded-host"][0]
      : req.headers["x-forwarded-host"]) ?? req.headers.host;
  const host = hostRaw?.split(",")[0]?.trim();
  if (!host || /[\s;'"\\/]/.test(host)) return null;

  const forwardedProto = Array.isArray(req.headers["x-forwarded-proto"])
    ? req.headers["x-forwarded-proto"][0]
    : req.headers["x-forwarded-proto"];
  const proto = forwardedProto?.split(",")[0]?.trim().toLowerCase() === "https" ? "https" : "http";

  if (clientBase) {
    try {
      const parsed = new URL(clientBase);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.host.toLowerCase() === host.toLowerCase() &&
        !parsed.pathname.includes("..")
      ) {
        const cleanPath = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
        const candidate = `${parsed.protocol}//${parsed.host}${cleanPath}`;
        if (SAFE_ORIGIN_BASE_RE.test(candidate)) return candidate;
      }
    } catch {
      // Fall back to server-derived origin below.
    }
  }

  const candidate = `${proto}://${host}/`;
  return SAFE_ORIGIN_BASE_RE.test(candidate) ? candidate : null;
}

function buildDocumentCsp(mode: HtmlPreviewMode, scopePrefix: string): string {
  const sandbox = mode === "interactive" ? "sandbox allow-scripts" : "sandbox";
  const scriptSrc = mode === "interactive" ? `'unsafe-inline' ${scopePrefix}` : "'none'";
  const connectSrc = mode === "interactive" ? scopePrefix : "'none'";
  return [
    sandbox,
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src 'unsafe-inline' ${scopePrefix}`,
    `img-src ${scopePrefix} data: blob:`,
    `font-src ${scopePrefix} data:`,
    `media-src ${scopePrefix} blob:`,
    `connect-src ${connectSrc}`,
    "worker-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "manifest-src 'none'",
  ].join("; ");
}

export class HtmlPreviews {
  private byCapability = new Map<string, HtmlPreviewGrant>();
  private byId = new Map<string, HtmlPreviewGrant>();

  constructor(private readonly sources: FileSources) {}

  private remove(grant: HtmlPreviewGrant): void {
    this.byId.delete(grant.id);
    this.byCapability.delete(grant.capability);
  }

  private pruneExpired(now = Date.now()): void {
    for (const grant of this.byId.values()) {
      if (grant.expiresAt <= now) this.remove(grant);
    }
  }

  private resolveTarget(
    ws: string | undefined,
    project: string | undefined,
    input: string,
  ): { entryAbs: string; allowedRoots: string[] } | { status: number; error: string } {
    if (!input || input.length > 4096) {
      return { status: 400, error: "Invalid file path" };
    }
    if (project) {
      const paths = this.sources.projectOf?.(project);
      if (!paths) return { status: 404, error: "No such project" };
      const abs = resolveProjectPath(input, paths.root, paths.notesDir);
      if (!abs) return { status: 403, error: "Outside the project's repository and notes" };
      return { entryAbs: abs, allowedRoots: [paths.root, paths.notesDir] };
    }
    if (!ws) return { status: 400, error: "Missing workspace or project" };
    const cwd = this.sources.cwdOf?.(ws);
    if (!cwd) return { status: 404, error: "No such workspace" };
    const notes = this.sources.notesOf?.(ws);
    const entryAbs = resolveWorkspaceFile(cwd, input, notes);
    const allowedRoots = notes ? [cwd, notes] : [cwd];
    return { entryAbs, allowedRoots };
  }

  async handleCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readJsonForm(req, res, 32 * 1024);
    if (!body) return;
    const { ws, project, path: input, mode, baseUrl } = body;
    if (typeof input !== "string") return json(res, 400, { error: "Missing path" });
    const previewMode: HtmlPreviewMode = mode === "interactive" ? "interactive" : "static";
    const resolved = this.resolveTarget(
      typeof ws === "string" ? ws : undefined,
      typeof project === "string" ? project : undefined,
      input,
    );
    if ("status" in resolved) return json(res, resolved.status, { error: resolved.error });

    try {
      const snap = await buildHtmlPreviewSnapshot(resolved.entryAbs, resolved.allowedRoots);
      const now = Date.now();
      this.pruneExpired(now);
      if (this.byId.size >= MAX_ACTIVE_GRANTS) this.remove(this.byId.values().next().value!);
      const id = crypto.randomBytes(16).toString("hex");
      const capability = crypto.randomBytes(32).toString("base64url");
      const expiresAt = now + GRANT_TTL_MS;
      const cspOriginBase = deriveOriginBase(
        req,
        typeof baseUrl === "string" ? baseUrl : undefined,
      );
      const grant: HtmlPreviewGrant = {
        id,
        capability,
        expiresAt,
        mode: previewMode,
        assets: snap.assets,
        cspOriginBase,
      };
      this.byId.set(id, grant);
      this.byCapability.set(capability, grant);
      json(res, 200, {
        id,
        url: `html-preview/${capability}/${encodeURIComponent(snap.entryName)}`,
        mode: previewMode,
        expiresAt,
        assetCount: snap.assets.size,
        truncated: snap.truncated,
        singleFile: snap.singleFile,
        hasScripts: snap.hasScripts,
        hasExternalRefs: snap.hasExternalRefs,
      });
    } catch (error) {
      if (error instanceof HtmlPreviewError)
        return json(res, error.status, { error: error.message });
      throw error;
    }
  }

  handleRevoke(id: string, res: http.ServerResponse): void {
    const grant = this.byId.get(id);
    if (grant) this.remove(grant);
    json(res, 200, { revoked: true });
  }

  // Serves a single capability-scoped preview document or asset. Always fails
  // closed with 404 for unknown, expired, or out-of-scope requests.
  handleServe(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    capability: string,
    rawAssetPath: string,
  ): void {
    const fail = (status = 404) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(status === 405 ? "Method not allowed" : "Not found");
    };

    if (req.method !== "GET" && req.method !== "HEAD") return fail(405);
    if (!CAPABILITY_RE.test(capability)) return fail(404);

    this.pruneExpired();
    const grant = this.byCapability.get(capability);
    if (!grant) return fail(404);

    const key = decodeAssetPath(rawAssetPath);
    if (!key) return fail(404);

    const asset = grant.assets.get(key);
    if (!asset) return fail(404);

    res.statusCode = 200;
    res.setHeader("Content-Type", asset.contentType);
    res.setHeader("Content-Length", asset.body.length);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

    if (asset.ext === ".html" || asset.ext === ".htm") {
      const originBase = grant.cspOriginBase ?? deriveOriginBase(req);
      const scopePrefix = originBase ? `${originBase}html-preview/${grant.capability}/` : "'none'";
      res.setHeader("Permissions-Policy", PERMISSIONS_POLICY);
      res.setHeader("Content-Security-Policy", buildDocumentCsp(grant.mode, scopePrefix));
    } else if (asset.ext === ".svg") {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader(
        "Content-Security-Policy",
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      );
    } else {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }

    res.end(req.method === "HEAD" ? undefined : asset.body);
  }
}
