import { beforeEach, afterEach, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { execFileSync } from "node:child_process";
import { snapshot, executeCheck } from "../../src/repo/review";
import { ReviewService, type ReviewTarget } from "../../src/project/review";

let cwd: string;
const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { windowsHide: true });
const write = (text: string, file = "a.txt") => fs.writeFileSync(path.join(cwd, file), text);
beforeEach(() => {
  cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "review [测试] ")));
  git("init", "-q");
  write("base\n");
  write(".agent-team/\nignored\n", ".gitignore");
  git("add", ".");
  git("-c", "user.name=demo", "-c", "user.email=test@localhost", "commit", "-qm", "base");
});
afterEach(() => fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 5 }));

it("binds evidence to HEAD, staged, unstaged and untracked contents", async () => {
  const read = () => snapshot(cwd, cwd);
  const base = await read();
  write("ignore", "ignored");
  expect((await read()).fingerprint).toBe(base.fingerprint);
  write("token=veryprivate\n");
  const dirty = await read();
  expect(dirty.diff).not.toContain("veryprivate");
  expect(dirty.diff).toContain("-base");
  git("add", "a.txt");
  const staged = await read();
  write("111", "b.txt");
  const one = await read();
  write("222", "b.txt");
  const two = await read();
  expect(new Set([base, dirty, staged, one, two].map((x) => x.fingerprint)).size).toBe(5);
  expect(two.diff).toContain("222");
  expect(two.head).toBe(base.head);
}, 15000);

it("reports failure, missing executables, cancellation and timeout without leaking credentials", async () => {
  const run = (argv: string[], ms = 6000) => executeCheck(cwd, argv, ms);
  const fail = await run([
    process.execPath,
    "-e",
    "console.log('Authorization: Bearer sensitive');process.exitCode=2",
  ]).finished;
  expect(fail).toMatchObject({ state: "failed", exitCode: 2 });
  expect(fail.output).not.toContain("sensitive");
  expect(await run(["hienteam-no-such-program"]).finished).toMatchObject({
    state: "failed",
    exitCode: null,
  });
  const long = [process.execPath, "-e", "setTimeout(()=>{},60000)"];
  expect((await run(long, 80).finished).state).toBe("timeout");
  const job = run(long);
  job.cancel();
  expect((await job.finished).state).toBe("cancelled");
}, 15000);

it("runs only configured tests for this root, remembers failure and invalidates a removed preset", async () => {
  const target: ReviewTarget = {
    projectId: "p",
    objectiveId: "o/test",
    taskId: "t",
    updatedAt: 1,
    root: cwd,
    cwd,
    session: "worker",
    text: "one",
    identity: "a",
  };
  const config = {
    name: "Unit",
    command: ["node", "--test", "sample.test.cjs"],
    root: cwd,
    timeout_seconds: 8,
  };
  const service = new ReviewService(
    cwd,
    [config, { ...config, root: path.dirname(cwd), name: "Other" }],
    () => target,
    () => {
      throw Error("unexpected decision");
    },
  );
  const inspect = async (s = service) => {
    const info = await s.handle({ ...target, action: "inspect" });
    if (!info.version) throw Error();
    return info;
  };
  async function run(state: string) {
    const data = await inspect();
    expect(data.checks.map((c) => c.name)).toEqual(["Git 空白检查", "Unit"]);
    await service.handle({
      ...target,
      action: "run",
      checkId: data.checks[1].id,
      version: data.version,
    });
    await expect.poll(async () => (await inspect()).check?.state, { timeout: 10000 }).toBe(state);
  }
  try {
    write("require('node:assert').equal(1,2)", "sample.test.cjs");
    await run("failed");
    const failed = await inspect();
    await service.handle({ ...target, action: "run", checkId: "git", version: failed.version });
    await expect
      .poll(async () => (await inspect()).check?.state, { timeout: 10000 })
      .toBe("passed");
    const mixed = await inspect();
    expect(mixed.results?.map((r) => [r.name, r.state])).toEqual([
      ["Unit", "failed"],
      ["Git 空白检查", "passed"],
    ]);
    expect(mixed.allPassed).toBe(false);
    await expect(
      service.handle({ ...target, action: "accept", version: mixed.version }),
    ).rejects.toThrow("手动验收");
    write("require('node:assert').equal(1,1)", "sample.test.cjs");
    expect((await inspect()).stale).toBe(true);
    await run("passed");
    const repaired = await inspect();
    expect(repaired.stale).toBe(false);
    expect(repaired.allPassed).toBe(false);
    expect(repaired.results?.find((r) => r.checkId === "git")?.stale).toBe(true);
    await service.handle({ ...target, action: "run", checkId: "all", version: repaired.version });
    await expect.poll(async () => (await inspect()).allPassed, { timeout: 10000 }).toBe(true);
    const batch = await inspect();
    expect(batch.results?.map((r) => r.name)).toEqual(["Git 空白检查", "Unit"]);
    expect(batch.results?.every((r) => !repaired.results?.some((old) => old.id === r.id))).toBe(
      true,
    );
    service.close();
    const next = new ReviewService(
      cwd,
      [],
      () => target,
      () => {
        throw Error();
      },
    );
    try {
      const old = await inspect(next);
      expect(old.check?.state).toBe("passed");
      expect(old.stale).toBe(true);
      target.identity = "new worker";
      expect((await inspect(next)).check).toBeUndefined();
    } finally {
      next.close();
    }
  } finally {
    service.close();
  }
}, 35000);

it("invalidates edits made by the command itself and never launches on inspect", async () => {
  const target: ReviewTarget = {
    projectId: "p",
    objectiveId: "o/test",
    taskId: "t",
    updatedAt: 12,
    root: cwd,
    cwd,
    session: "w",
    text: "demo",
    identity: "one",
  };
  const service = new ReviewService(
    cwd,
    [
      {
        name: "Unit",
        command: [process.execPath, "-e", "require('fs').writeFileSync('a.txt','changed')"],
        root: cwd,
        timeout_seconds: 5,
      },
    ],
    () => target,
    () => {
      throw Error("unexpected decision");
    },
  );
  const inspect = () => service.handle({ ...target, action: "inspect" });
  try {
    const first = await inspect();
    if (!first.version) throw Error();
    expect(first.check).toBeUndefined();
    const checkId = first.checks.find((c) => c.name === "Unit")!.id;
    await service.handle({ ...target, action: "run", checkId, version: first.version });
    await expect
      .poll(
        async () => {
          const res = await inspect();
          return "version" in res && res.check?.state;
        },
        { timeout: 8000 },
      )
      .toBe("passed");
    expect(await inspect()).toMatchObject({ stale: true });
  } finally {
    service.close();
  }
}, 12000);
