import { writeFileSync } from "node:fs";
import * as path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { messageHash } from "../service/src/workspace/history-db";
import type { Message, WorkspaceState } from "../service/src/workspace/workspace";

const header = "[User attached image(s). Use the Read tool to view:\n";

export function relocateAttachments(
  db: DatabaseSync,
  dest: string,
  uploads: ReadonlySet<string>,
  paused: ReadonlyMap<string, WorkspaceState>,
) {
  function relocate(prompt: string, images: Message["images"]): string {
    if (!images?.length || !prompt.startsWith(header)) return prompt;
    const end = prompt.indexOf("]\n\n", header.length);
    if (end < 0) return prompt;
    const refs = prompt.slice(header.length, end).split("\n");
    if (refs.length !== images.length) return prompt;
    for (const [i, image] of images.entries()) {
      const file = path.basename(image.url);
      const ref = refs[i].replaceAll("\\", "/");
      if (!uploads.has(file) || !("/" + ref).endsWith(`/uploads/${file}`)) return prompt;
      refs[i] = path.join(dest, "uploads", file);
    }
    return header + refs.join("\n") + prompt.slice(end);
  }

  const queued = db.prepare(
    `SELECT session, id, body FROM messages
     WHERE kind = 'user' AND status = 'queued' AND json_type(body, '$.images') = 'array'`,
  );
  const update = db.prepare("UPDATE messages SET body = ?, hash = ? WHERE session = ? AND id = ?");
  db.exec("BEGIN");
  for (const row of queued.all()) {
    const message = JSON.parse(row.body as string) as Message;
    if (!message.queuedPrompt) continue;
    const prompt = relocate(message.queuedPrompt, message.images);
    if (prompt === message.queuedPrompt) continue;
    message.queuedPrompt = prompt;
    const body = JSON.stringify(message);
    update.run(body, messageHash(body), row.session, row.id);
  }
  db.exec("COMMIT");

  // A paused retry has no input ID. Match its header against sent attachments,
  // never against the user's text or another workspace's uploads.
  const sent = db.prepare(
    `SELECT body FROM messages
     WHERE session = ? AND kind = 'user' AND status = 'done' ORDER BY seq DESC`,
  );
  for (const [file, ws] of paused) {
    let changed = false;
    for (const agent of ws.agents) {
      if (agent.pausedUntil === undefined || !agent.lastPrompt?.startsWith(header)) continue;
      for (const row of sent.iterate(ws.id)) {
        const message = JSON.parse(row.body as string) as Message;
        if (message.content === agent.lastPrompt) break;
        const prompt = relocate(agent.lastPrompt, message.images);
        if (prompt === agent.lastPrompt) continue;
        agent.lastPrompt = prompt;
        changed = true;
        break;
      }
    }
    if (changed) writeFileSync(file, JSON.stringify(ws));
  }
}
