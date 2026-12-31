import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { copyData } from "../../../scripts/data-copy";
import { HostRegistry } from "../../src/session/host";
import {
  closeHistory,
  loadAll,
  loadWorkspaceMessages,
  saveIndex,
  saveWorkspace,
} from "../../src/workspace/state";
import { Workspace } from "../../src/workspace/workspace";
import { FakeHost, FakeSession } from "./fakes";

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
  const personal = ".agent-team/workflow-templates.json";
  fs.writeFileSync(path.join(base, personal), '[{"title":"回归检查"}]');
  fs.writeFileSync(path.join(base, ".agent-team/cache/history-index.db"), "derived");
  await copyData("backup", base, copy);
  await copyData("restore", copy, restored);
  expect(loadAll(restored)[0].messages?.[0]).toMatchObject({
    status: "queued",
    content: "start here",
  });
  expect(fs.readFileSync(path.join(restored, "uploads/image.png"), "utf8")).toBe("example");
  expect(fs.readFileSync(path.join(restored, personal), "utf8")).toBe('[{"title":"回归检查"}]');
  expect(fs.existsSync(path.join(restored, ".agent-team/cache/history-index.db"))).toBe(false);
  expect(fs.existsSync(path.join(restored, "config.toml"))).toBe(false);
  await expect(copyData("restore", copy, base)).rejects.toThrow(/exist/i);
  expect(fs.readFileSync(path.join(base, "config.toml"), "utf8")).toBe("secret");
});

const temporary = ".agent-team/cache/workspaces/ws.json.4621-2.tmp";
const interrupted = '{"id":"ws","agents":[';

it("skips interrupted workspace writes on backup", async () => {
  const { base, copy, restored } = setup();
  fs.writeFileSync(path.join(base, temporary), interrupted);
  await copyData("backup", base, copy);
  expect(fs.readFileSync(path.join(base, temporary), "utf8")).toBe(interrupted);
  expect(fs.existsSync(path.join(copy, temporary))).toBe(false);
  await copyData("restore", copy, restored);
  expect(loadAll(restored)[0].messages?.[0].content).toBe("start here");
});

it("checksums then discards legacy workspace temporaries", async () => {
  const { base, copy, restored } = setup();
  await copyData("backup", base, copy);
  const manifest = path.join(copy, "hienteam-backup.json");
  const data = JSON.parse(fs.readFileSync(manifest, "utf8")) as { files: [string, string][] };
  const workspace = data.files.findIndex(([file]) => file.endsWith("/ws.json"));
  const hash = createHash("sha256").update(interrupted).digest("hex");
  data.files.splice(workspace + 1, 0, [temporary, hash]);
  fs.writeFileSync(manifest, JSON.stringify(data));
  fs.writeFileSync(path.join(copy, temporary), "changed");
  await expect(copyData("restore", copy, restored)).rejects.toThrow(/integrity/);
  expect(fs.existsSync(restored)).toBe(false);
  fs.writeFileSync(path.join(copy, temporary), interrupted);
  await copyData("restore", copy, restored);
  expect(fs.existsSync(path.join(restored, temporary))).toBe(false);
  expect(fs.readFileSync(path.join(copy, temporary), "utf8")).toBe(interrupted);
  expect(loadAll(restored)[0].messages?.[0].content).toBe("start here");
});

it.each(["backup", "restore"] as const)("scrubs providerEnv on %s", async (action) => {
  const { base, copy, restored } = setup();
  const ws = loadAll(base)[0];
  const ids = ["ws", "unindexed"];
  saveWorkspace(base, { ...ws, id: "unindexed", archivedAt: 1 });
  if (action === "restore") await copyData("backup", base, copy);
  const source = action === "backup" ? base : copy;
  const target = action === "backup" ? copy : restored;
  const originals = new Map<string, string>();
  const session = new FakeSession({
    cwd: ws.cwd,
    providerEnv: { ANTHROPIC_AUTH_TOKEN: "sk-old" },
  });
  for (const id of ids) {
    saveWorkspace(source, {
      ...ws,
      id,
      archivedAt: 1,
      messages: undefined,
      agents: [
        {
          id: "a",
          name: "A",
          avatar: "",
          color: "",
          model: "m",
          isDefault: true,
          account: "work",
          session: session.getState(),
        },
      ],
    });
    const file = `.agent-team/cache/workspaces/${id}.json`;
    originals.set(file, fs.readFileSync(path.join(source, file), "utf8"));
  }
  if (action === "restore") {
    await expect(copyData("restore", copy, restored)).rejects.toThrow(/integrity/);
    const manifest = path.join(copy, "hienteam-backup.json");
    const data = JSON.parse(fs.readFileSync(manifest, "utf8")) as { files: [string, string][] };
    for (const entry of data.files) {
      const raw = originals.get(entry[0]);
      if (raw) entry[1] = createHash("sha256").update(raw).digest("hex");
    }
    fs.writeFileSync(manifest, JSON.stringify(data));
  }
  await copyData(action, source, target);
  for (const [file, raw] of originals) {
    expect(fs.readFileSync(path.join(source, file), "utf8")).toBe(raw);
    const copied = fs.readFileSync(path.join(target, file), "utf8");
    expect(copied).not.toContain("sk-old");
    expect(copied).not.toContain("providerEnv");
    expect(JSON.parse(copied)).toMatchObject({ agents: [{ account: "work" }] });
  }
  if (action === "backup") await copyData("restore", copy, restored);
  for (const id of ids) expect(loadWorkspaceMessages(restored, id)).toEqual(ws.messages);
});

function workspaceWithAgent() {
  const { base, copy, restored } = setup();
  const host = new FakeHost();
  const registry = new HostRegistry();
  registry.register(host);
  const ws = Workspace.fromState(loadAll(base)[0], registry);
  const agent = ws.addAgent("A", "m", "", "", {});
  return { base, copy, restored, host, registry, ws, agent };
}

async function pendingUploads(state: string) {
  const fixture = workspaceWithAgent();
  const { base, ws, agent } = fixture;
  const images = ["image.png", "second.jpg"].map((file) => ({
    name: `original-${file}`,
    url: `uploads/${file}`,
    path: path.join(base, "uploads", file),
  }));
  fs.writeFileSync(images[1].path, "second");
  const content = `Compare ${images[0].path} with /other/uploads/second.jpg`;
  const literal = `[User attached image(s). Use the Read tool to view:\n${images[0].path}]\n\nexample`;
  if (state === "queued") await ws.sendMessage("busy");
  await ws.sendMessage(content, agent.id, images, {
    messageId: "1",
    agentId: null,
    content: literal,
  });
  await ws.sendMessage(literal);
  if (state === "paused") ws.pauseAgent(agent.id, Date.now() + 60_000, true);
  saveWorkspace(base, ws.getState());
  closeHistory(base);
  return { ...fixture, images, content, literal };
}

it.each(["queued", "paused"])("relocates %s uploads on restore", async (state) => {
  const { base, copy, restored, host, registry, agent, images, content, literal } =
    await pendingUploads(state);
  await copyData("backup", base, copy);
  fs.rmSync(base, { recursive: true });
  await copyData("restore", copy, restored);

  const saved = loadAll(restored)[0];
  expect(saved.messages?.find((m) => m.content === literal)?.queuedPrompt).toBe(literal);
  expect(saved.messages?.find((m) => m.images)?.content).toBe(content);
  expect(saveWorkspace(restored, saved)).toBe(false);
  const resumed = Workspace.fromState(saved, registry);
  if (state === "paused") resumed.retryLast(agent.id);
  else resumed.dequeueNext(agent.id);
  const prompt = host.lastSession!.sent[0];
  const files = images.map(({ url }) => fs.realpathSync(path.join(restored, url)));
  expect(prompt).toContain(files.join("\n"));
  expect(prompt).toContain(literal);
  expect(prompt).toContain(content);
});

it.each([
  ["queued", "one"],
  ["queued", "all"],
  ["paused", "one"],
  ["paused", "all"],
])("rejects %s prompts missing %s upload(s)", async (state, missing) => {
  const { base, copy, restored, images } = await pendingUploads(state);
  if (missing === "one") fs.rmSync(images[1].path);
  else fs.rmSync(path.join(base, "uploads"), { recursive: true });
  await copyData("backup", base, copy);
  await expect(copyData("restore", copy, restored)).rejects.toThrow(
    missing === "one" ? /second\.jpg/ : /image\.png|second\.jpg/,
  );
  expect(fs.existsSync(restored)).toBe(false);
});

it("keeps remote upload references independent of local filenames", async () => {
  const { base, copy, restored, ws } = workspaceWithAgent();
  await ws.sendMessage("busy");
  for (const name of ["image.png", "remote.jpg"]) {
    const url = `https://media.example.invalid/uploads/${name}`;
    await ws.sendMessage(name, undefined, [{ name, url, path: url }]);
  }
  saveWorkspace(base, ws.getState());
  await copyData("backup", base, copy);
  await copyData("restore", copy, restored);
  const saved = loadAll(restored)[0];
  expect(saved.messages?.filter((m) => m.images)).toEqual(ws.messages.filter((m) => m.images));
});

it("does not reject paused prose for a partial match with another input", async () => {
  const { base, copy, restored, ws, agent } = workspaceWithAgent();
  const images = ["missing.png", "other.png"].map((name) => ({
    name,
    url: `uploads/${name}`,
    path: path.join(base, "uploads", name),
  }));
  const text = `[User attached image(s). Use the Read tool to view:\n${images[0].path}\n/example]\n\nexample`;
  await ws.sendMessage(text);
  ws.pauseAgent(agent.id, Date.now() + 60_000, true);
  const other = ws.addAgent("B", "m", "", "", {});
  await ws.sendMessage("not pending", other.id, images);
  saveWorkspace(base, ws.getState());
  await copyData("backup", base, copy);
  await copyData("restore", copy, restored);
  expect(loadAll(restored)[0].agents[0].lastPrompt).toBe(text);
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
