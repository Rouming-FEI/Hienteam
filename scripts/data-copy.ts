import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { verifyWorkspaceMetadata } from "../service/src/workspace/state";

const manifest = "hienteam-backup.json";
const history = ".agent-team/cache/history.db";
const include: Record<string, string[]> = {
  "": [".agent-team", "uploads"],
  ".agent-team": ["cache", "projects", "reviews", "team-templates.json"],
  ".agent-team/cache": ["history.db", "index.json", "workspaces", "settings.json"],
};

async function checksum(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function copyData(action: "backup" | "restore", source: string, target: string) {
  const base = await fs.realpath(source);
  const parent = await fs.realpath(path.dirname(path.resolve(target)));
  const dest = path.join(parent, path.basename(path.resolve(target)));
  const relative = path.relative(base, dest);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)) {
    throw new Error("Do not copy inside the source directory");
  }
  const restoring = action === "restore";
  let expected: unknown;
  if (restoring) {
    const file = path.join(base, manifest);
    if (!(await fs.lstat(file)).isFile()) throw new Error("Invalid manifest");
    const data = JSON.parse(await fs.readFile(file, "utf8")) as { version: number; files: unknown };
    if (data.version !== 1) throw new Error("Unsupported backup version");
    expected = data.files;
  }
  const files: [string, string][] = [];
  async function visit(dir: string) {
    const names = await fs.readdir(path.join(base, dir));
    const allowed = include[dir];
    for (const name of names.sort()) {
      if (allowed && !allowed.includes(name)) continue;
      const rel = dir ? `${dir}/${name}` : name;
      const from = path.join(base, rel);
      const to = path.join(dest, rel);
      const info = await fs.lstat(from);
      if (info.isDirectory()) {
        await fs.mkdir(to, { mode: 0o700 });
        await visit(rel);
        continue;
      }
      if (!info.isFile()) throw new Error(`Cannot copy a link or special file: ${rel}`);
      if (rel === history && !restoring) {
        const db = new DatabaseSync(from, { readOnly: true });
        try {
          await backup(db, to);
        } finally {
          db.close();
        }
      } else await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
      await fs.chmod(to, 0o600);
      files.push([rel, await checksum(to)]);
    }
  }
  // Exclusive creation: never merge into an existing installation, even an empty one.
  await fs.mkdir(dest, { mode: 0o700 });
  try {
    await visit("");
    if (restoring && JSON.stringify(expected) !== JSON.stringify(files))
      throw new Error("Backup integrity mismatch");
    if (!files.some(([file]) => file === ".agent-team/cache/index.json"))
      throw new Error("Missing workspace index");
    const count = verifyWorkspaceMetadata(dest);
    if (files.some(([file]) => file === history)) {
      const db = new DatabaseSync(path.join(dest, history), { readOnly: true });
      try {
        if (
          db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
          db.prepare("SELECT 1 FROM messages WHERE NOT json_valid(body) LIMIT 1").get()
        )
          throw new Error("History integrity check failed");
      } finally {
        db.close();
      }
    } else if (count) throw new Error("Missing history database");
    if (!restoring)
      await fs.writeFile(path.join(dest, manifest), JSON.stringify({ version: 1, files }), {
        mode: 0o600,
      });
    return files.length;
  } catch (error) {
    await fs.rm(dest, { recursive: true, force: true });
    throw error;
  }
}
