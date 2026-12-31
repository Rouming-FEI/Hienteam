import { expect, it } from "vitest";
import { setupProjects, tick } from "./projectHarness";
import { taskRequest } from "../../src/project/task-board";
import type { IntakeSnapshot } from "../../../shared/intake";
import * as fs from "node:fs";
import * as path from "node:path";
import { IssueStore, locate } from "../../src/project/issues";

const plan = {
  title: "回归",
  steps: [{ id: "t1", text: "登录", role: "全栈开发", dependsOn: [] }],
};
const source = { kind: "issue", moduleId: "client", issueId: "login" };
const priority = "high";
const ref = ({ id, version }: { id: string; version: string }) => ({ id, version });

function prepare() {
  const h = setupProjects();
  const {
    project: { id: projectId },
    lead,
  } = h.create("demo");
  function send(request: unknown, pid = projectId) {
    return h.manager.changeTask(
      taskRequest.parse({ action: "intake", projectId: pid, request }),
    ) as IntakeSnapshot;
  }
  return { ...h, projectId, lead, send };
}

async function issueProject() {
  const h = prepare();
  await h.call(h.lead, "write_issue_group", { module: "client", title: "登录" });
  await h.call(h.lead, "write_issue_group", { module: "client", group: "auth", title: "授权" });
  await h.call(h.lead, "write_issues", {
    issues: [
      {
        module: "client",
        group: "auth",
        id: "login",
        state: "accepted",
        text: "登录后白屏",
        tags: ["回归"],
        evidence: "V",
        objectives: ["core/login"],
      },
    ],
  });
  const find = () => locate(h.manager.issueSets()[h.projectId]).byId.get("login");
  return { ...h, find };
}

it("does not partially merge stale selections; splits keep links to the original issue", async () => {
  const { send } = await issueProject();
  const [a, b] = send({ op: "add", texts: ["登录", "退出"], source, priority }).items;
  const edit = { op: "edit", item: ref(b), text: "退出登录", priority };
  const changed = send(edit).items.find((i) => i.id === b.id)!;
  const merge = { op: "merge", items: [ref(a), ref(b)], text: "账户", priority };
  expect(() => send(merge)).toThrow(/变化/);
  expect(send({ op: "read" }).items.find((i) => i.id === a.id)).toEqual(a);
  const result = send({ ...merge, items: [ref(a), ref(changed)] });
  const merged = result.items.find((i) => i.text === "账户")!;
  expect(merged.parents).toEqual([a.id, b.id]);
  const split = send({ op: "split", item: ref(merged), texts: ["手机", "电脑"] });
  const phone = split.items.find((i) => i.text === "手机")!;
  expect(phone).toMatchObject({ parents: [merged.id], sources: [source], priority });
  expect(split.items.find((i) => i.id === merged.id)?.state).toBe("closed");
  const parked = send({ op: "state", item: ref(phone), state: "parked" });
  expect(parked.items.find((i) => i.id === phone.id)?.state).toBe("parked");
});

it("rejects stale intake drafts before dispatch and sends accepted scope to the assigned Worker", async () => {
  const { manager, send, projectId, objectives, workers, session } = prepare();
  const [item] = send({ op: "add", texts: ["登录"], priority }).items;
  const scopes = { t1: { paths: "src/auth", owner: "Lin", criteria: "测试通过且可回滚" } };
  const start = (version: string) =>
    manager.changeTask(
      taskRequest.parse({
        projectId,
        action: "startPlan",
        planId: "12345678",
        requirement: "支持登录",
        plan,
        intake: { items: [{ id: item.id, version }], scopes },
      }),
    );
  const [edited] = send({ op: "edit", item: ref(item), text: "密码登录", priority }).items;
  expect(() => start(item.version)).toThrow(/变化/);
  expect(objectives()).toEqual([]);
  start(edited.version);
  await tick();
  const prompt = session(workers()[0]).sent[0];
  expect(prompt).toContain("测试通过且可回滚");
  expect(prompt).toContain("src/auth");
  const current = send({ op: "read" });
  expect(current.items[0].areas).toEqual(["plan-12345678"]);
  expect(current.scopes["plan-12345678"]).toEqual(scopes);
});

it("shares only personal templates across projects and protects edits and deletes by version", () => {
  const { send, create } = prepare();
  const other = create("other").project.id;
  const value = { name: "回归", requirement: "{goal}", plan, automatic: false, worktrees: true };
  const save = { op: "save", scope: "personal", value };
  const [first] = send(save).templates;
  send({ ...save, scope: "project" });
  expect(send({ op: "read" }, other).templates).toEqual([first]);
  const update = { ...save, item: ref(first), value: { ...value, name: "回归二版" } };
  const [second] = send(update, other).templates;
  expect(() => send(update)).toThrow(/变化/);
  const remove = { op: "delete", scope: "personal", item: ref(first) };
  expect(() => send(remove)).toThrow(/变化/);
  expect(send({ ...remove, item: ref(second) }).templates).toMatchObject([{ scope: "project" }]);
});

it("keeps the original message when an accepted request is closed and later reopened", () => {
  const { send } = prepare();
  const origin = { kind: "message", workspaceId: "ws-1", messageId: "msg-2" };
  const [created] = send({ op: "add", texts: ["登录"], priority, source: origin }).items;
  const [accepted] = send({ op: "state", item: ref(created), state: "accepted" }).items;
  const [closed] = send({ op: "state", item: ref(accepted), state: "closed" }).items;
  expect(() => send({ op: "state", item: ref(accepted), state: "open" })).toThrow(/变化/);
  const [reopened] = send({ op: "state", item: ref(closed), state: "open" }).items;
  expect(reopened).toMatchObject({ state: "open", sources: [origin], id: created.id });
});

it("rejects stale issue actions and reopens only the state, preserving current evidence", async () => {
  const { send, call, lead, find } = await issueProject();
  const first = send({ op: "add", texts: ["用户调整后的需求"], source, priority });
  const reopen = {
    op: "reopenIssue",
    item: ref(first.items[0]),
    source,
    mode: "reopen",
    version: Object.values(first.issues!)[0].version,
  };
  await call(lead, "write_issues", { issues: [{ id: "login", tags: ["新标签"], evidence: "R" }] });
  expect(() => send(reopen)).toThrow(/变化/);
  const before = find()!.issue;
  const fresh = send({ op: "read" });
  send({ ...reopen, version: Object.values(fresh.issues!)[0].version });
  expect(find()!.issue).toEqual({ ...before, state: "open" });
  expect(find()!.issue.tags).toEqual(["新标签"]);
});

it("restores a closed issue from its original server snapshot and refuses a reused id", async () => {
  const { find, send, call, lead } = await issueProject();
  const before = find()!.issue;
  const [item] = send({ op: "add", texts: ["不要把需求写回问题"], source, priority }).items;
  const close = { ids: ["login"], fixed_by: "abc" };
  await call(lead, "close_issues", close);
  const closed = Object.values(send({ op: "read" }).issues!)[0];
  expect(closed.mode).toBe("restore");
  const restore = {
    op: "reopenIssue",
    item: ref(item),
    source,
    mode: "restore",
    version: closed.version,
  };
  expect(() => send({ ...restore, mode: "reopen" })).toThrow(/变化/);
  expect(find()).toBeUndefined();
  send(restore);
  expect(find()!.issue).toEqual({ ...before, state: "open" });
  expect(find()!.group?.id).toBe("auth");
  await call(lead, "close_issues", close);
  await call(lead, "write_issues", {
    issues: [
      { id: "login", module: "client", group: "auth", state: "accepted", text: "另一个问题" },
    ],
  });
  expect(() => send(restore)).toThrow(/变化|复用/);
  expect(Object.values(send({ op: "read" }).issues!)[0].mode).toBe("blocked");
  expect(find()!.issue).toMatchObject({ text: "另一个问题", state: "accepted" });
});

it("blocks reopening while another module duplicates the issue or is unreadable", async () => {
  const { send, find, base, projectId } = await issueProject();
  const first = send({ op: "add", source, priority, texts: ["回归检查"] });
  const reopen = {
    op: "reopenIssue",
    item: ref(first.items[0]),
    source,
    mode: "reopen",
    version: Object.values(first.issues!)[0].version,
  };
  const dir = path.join(base, ".agent-team", "projects", projectId, "issues");
  const store = new IssueStore(dir);
  const original = find()!.module;
  store.write({ ...original, id: "copy" });
  expect(() => send(reopen)).toThrow(/变化/);
  expect(store.get("client")).toEqual(original);
  store.remove("copy");
  fs.mkdirSync(path.join(dir, "broken.toml"));
  expect(() => send(reopen)).toThrow(/变化/);
  expect(store.get("client")).toEqual(original);
});
