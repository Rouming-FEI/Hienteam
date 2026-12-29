import { afterEach, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { copyData } from "../../../scripts/data-copy";
import { closeHistory, loadAll, saveIndex, saveWorkspace } from "../../src/workspace/state";

const dirs: string[] = [];
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "data-copy-"));
  dirs.push(root);
  const base = path.join(root, "data");
  const copy = path.join(root, "copy");
  const restored = path.join(root, "restored");
  fs.mkdirSync(path.join(base, "uploads"), { recursive: true });
  fs.writeFileSync(path.join(base, "uploads", "image.png"), "example");
  fs.writeFileSync(path.join(base, "config.toml"), "secret");
  saveIndex(base, ["ws"]);
  saveWorkspace(base, {
    id: "ws",
    name: "workspace",
    project: "p",
    cwd: root,
    hostId: "local",
    createdAt: 1,
    agents: [],
    messages: [
      {
        id: "1",
        kind: "user",
        agentId: null,
        content: "start here",
        timestamp: 1,
        status: "queued",
      },
    ],
  });
  return { base, copy, restored };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    for (const name of ["data", "restored"]) closeHistory(path.join(dir, name));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("restores WAL history and attachments to a new location without copying credentials or the derived index", async () => {
  const { base, copy, restored } = setup();
  fs.writeFileSync(path.join(base, ".agent-team/cache/history-index.db"), "derived");
  await copyData("backup", base, copy);
  await copyData("restore", copy, restored);
  expect(loadAll(restored)[0].messages?.[0]).toMatchObject({
    status: "queued",
    content: "start here",
  });
  expect(fs.readFileSync(path.join(restored, "uploads/image.png"), "utf8")).toBe("example");
  expect(fs.existsSync(path.join(restored, ".agent-team/cache/history-index.db"))).toBe(false);
  expect(fs.existsSync(path.join(restored, "config.toml"))).toBe(false);
  await expect(copyData("restore", copy, base)).rejects.toThrow(/exist/i);
  expect(fs.readFileSync(path.join(base, "config.toml"), "utf8")).toBe("secret");
});

it("refuses a backup that would silently lose a workspace on startup", async () => {
  const { base, copy } = setup();
  fs.writeFileSync(path.join(base, ".agent-team/cache/workspaces/ws.json"), '{"id":"other"}');
  await expect(copyData("backup", base, copy)).rejects.toThrow(/workspace metadata/i);
  expect(fs.existsSync(copy)).toBe(false);
});

it("refuses incomplete backups, nested destinations and links instead of publishing a partial restore", async () => {
  const { base, copy, restored } = setup();
  await expect(copyData("backup", base, path.join(base, "uploads", "backup"))).rejects.toThrow(
    /inside/,
  );
  await copyData("backup", base, copy);
  fs.writeFileSync(path.join(copy, "uploads/image.png"), "changed");
  await expect(copyData("restore", copy, restored)).rejects.toThrow(/integrity/);
  expect(fs.existsSync(restored)).toBe(false);
  fs.symlinkSync(path.join(base, "config.toml"), path.join(base, "uploads/link"));
  await expect(copyData("backup", base, restored)).rejects.toThrow(/link/);
  expect(fs.existsSync(restored)).toBe(false);
});
