import * as crypto from "crypto";
import * as fs from "fs";
import type * as http from "http";
import * as path from "path";
import { json } from "./response";

export async function readJsonBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  limit: number,
  errors: { tooLarge: string; invalid: string },
): Promise<unknown> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > limit) {
      req.resume();
      return json(res, 413, { error: errors.tooLarge });
    }
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts, bytes).toString());
  } catch {
    return json(res, 400, { error: errors.invalid });
  }
}

export async function readJsonForm(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  limit: number,
) {
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
    json(res, 415, { error: "Send JSON" });
    return;
  }
  const body = await readJsonBody(req, res, limit, { tooLarge: "Too large", invalid: "Not JSON" });
  if (body === undefined) return;
  return (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
}

export async function saveBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  limit: number,
): Promise<number | undefined> {
  const tmp = path.join(path.dirname(file), `.partial-${crypto.randomUUID()}`);
  const handle = await fs.promises.open(tmp, "wx", 0o600);
  let size = 0;
  let published = false;
  try {
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) break;
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (size <= limit && req.complete && !res.destroyed) {
      await fs.promises.rename(tmp, file);
      published = true;
      return size;
    }
  } finally {
    if (!published) await fs.promises.rm(tmp, { force: true });
  }
  if (size > limit) {
    req.resume();
    res.statusCode = 413;
    res.end();
  }
}
