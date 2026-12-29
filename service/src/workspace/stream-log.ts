import * as fs from "node:fs";
import * as path from "node:path";
import type { ServerConfig } from "../config/config";

const BUFFER_LIMIT = 256 * 1024;

// Best-effort traces. Unlike history, these must never stall a turn on a failed write.
export class StreamLog {
  readonly stats = { events: 0, writes: 0, bytes: 0, dropped: 0, writeMs: 0 };
  private readonly root: string;
  private readonly pending = new Map<string, { lines: string[]; bytes: number }>();
  private bytes = 0;
  private timer?: NodeJS.Timeout;

  constructor(
    base: string,
    private readonly config: () => ServerConfig = () => ({}),
  ) {
    this.root = path.join(base, ".agent-team", "logs");
  }

  append(id: string, entry: unknown): void {
    this.stats.events++;
    const line = JSON.stringify(entry) + "\n";
    const bytes = Buffer.byteLength(line);
    let batch = this.pending.get(id);
    if (!batch) {
      batch = { lines: [], bytes: 0 };
      this.pending.set(id, batch);
    }
    batch.lines.push(line);
    batch.bytes += bytes;
    this.bytes += bytes;
    if (this.bytes >= BUFFER_LIMIT) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 200).unref();
  }

  discard(id: string): void {
    this.bytes -= this.pending.get(id)?.bytes ?? 0;
    this.pending.delete(id);
    if (!this.pending.size) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  flush(id?: string): void {
    if (id === undefined) {
      for (const key of this.pending.keys()) this.flush(key);
      return;
    }
    const batch = this.pending.get(id);
    if (!batch) return;
    this.discard(id);
    const start = performance.now();
    try {
      const dir = path.join(this.root, id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, "stream.jsonl");
      const limit = (this.config().log_max_mb ?? 0) * 1024 * 1024;
      if (limit) {
        const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
        if (size && size + batch.bytes > limit)
          fs.renameSync(file, path.join(dir, "stream.1.jsonl"));
      }
      fs.appendFileSync(file, batch.lines.join(""), { mode: 0o600 });
      this.stats.writes++;
      this.stats.bytes += batch.bytes;
    } catch {
      this.stats.dropped += batch.lines.length;
    } finally {
      this.stats.writeMs += performance.now() - start;
    }
  }

  async prune(): Promise<void> {
    const days = this.config().log_retention_days;
    if (!days) return;
    const cutoff = Date.now() - days * 86400_000;
    try {
      for await (const entry of await fs.promises.opendir(this.root)) {
        if (!entry.isDirectory()) continue;
        for (const name of ["stream.jsonl", "stream.1.jsonl"]) {
          const file = path.join(this.root, entry.name, name);
          const info = fs.lstatSync(file, { throwIfNoEntry: false });
          if (info?.isFile() && info.mtimeMs < cutoff) fs.unlinkSync(file);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.error("[logs] retention failed", error);
    }
  }
}
