import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReleaseStatus } from "../../shared/release";
import { builtInTeams } from "../../shared/teams";
import { MOCK_PROJECTS } from "../src/dev/mockData";
import { GitCollaboration } from "../src/project/GitCollaboration";
import { ReleasePanel } from "../src/project/ReleasePanel";
import { GateSummary } from "../src/project/DeliveryPreview";

const area = "plan-abc";
const project = {
  ...MOCK_PROJECTS[0],
  team: {
    config: builtInTeams[0],
    paused: false,
    workers: {},
    runs: { [area]: { title: "发布", roles: {}, profiles: [], automatic: false, held: {} } },
  },
};
const status: ReleaseStatus = {
  area,
  title: "发布",
  version: "v1",
  state: "unverified",
  branch: "main",
  head: "abc123def",
  approved: 2,
  total: 2,
  code: 2,
  merged: 2,
  checks: [],
  configVersion: 1,
  canVerify: false,
  canDeliver: true,
};
afterEach(() => vi.unstubAllGlobals());

it("never starts checks on mount and hands failed verification to its original plan", async () => {
  const calls: string[] = [];
  const onRework = vi.fn();
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { request: { op: string } };
    calls.push(body.request.op);
    return Promise.resolve(
      Response.json({
        action: "collaboration",
        releases: [
          {
            ...status,
            state: "failed",
            canDeliver: false,
            canVerify: true,
            checks: ["登录回归"],
            receipt: {
              id: "run",
              startedAt: 1,
              configVersion: 1,
              head: "abc123def",
              branch: "main",
              results: [
                {
                  id: "x",
                  name: "登录回归",
                  head: "abc123def",
                  fingerprint: "test",
                  durationMs: 12,
                  state: "failed",
                  output: "不能登录",
                  command: "node --run test",
                  exitCode: 7,
                },
              ],
            },
          },
        ],
      }),
    );
  });
  render(<ReleasePanel project={project} ready fixture={false} onRework={onRework} />);
  fireEvent.click(await screen.findByRole("button", { name: "创建返工任务" }));
  expect(onRework).toHaveBeenCalledWith(area, expect.stringContaining("登录回归"), "v1");
  expect(screen.queryByRole("button", { name: "确认交付" })).toBeNull();
  expect(calls).toEqual(["releases"]);
});

it("requires confirmation for unverified manual delivery and sends the exact version", async () => {
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { request: unknown };
    requests.push(body.request);
    return Promise.resolve(Response.json({ action: "collaboration", releases: [status] }));
  });
  render(<ReleasePanel project={project} ready fixture={false} onRework={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "手动确认交付" }));
  expect(requests).toEqual([{ op: "releases" }]);
  fireEvent.click(screen.getByRole("button", { name: "确认交付" }));
  await waitFor(() =>
    expect(requests).toContainEqual({ op: "deliverRelease", area, version: "v1" }),
  );
});

it("does not present overall sign-off while a sibling is still pending merge", () => {
  render(
    <GateSummary
      projectId="p"
      gate={{
        mode: "autonomous",
        final: {
          title: "登录",
          requirement: "验证",
          steps: [{ text: "接口", state: "待合并", objectiveId: "a", taskId: "t1" }],
        },
      }}
    />,
  );
  expect(screen.getByText(/接口.*待合并/)).toBeTruthy();
  expect(screen.queryByText(/整体验收/)).toBeNull();
});

it("shows ignored files before offering any recycle confirmation", async () => {
  const execute = vi.fn(() =>
    Promise.resolve({
      recycle: {
        key: "a/t1",
        version: "v2",
        cwd: "/app",
        source: "feature",
        target: "main",
        sessions: [],
        files: ["!! build/keep.js"],
        blockers: ["仍有未处理文件"],
        count: 1,
      },
    }),
  );
  render(
    <GitCollaboration
      team={[]}
      busy={false}
      execute={execute}
      data={{
        accepted: [
          {
            key: "a/t1",
            phase: "merged",
            title: "登录",
            head: "abc123",
            branch: "feature",
            at: 1,
            dirty: 0,
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "回收工作树" }));
  expect(await screen.findByText(/build\/keep.js/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "确认回收" })).toBeNull();
  expect(execute).toHaveBeenCalledWith({ op: "recyclePreview", key: "a/t1" });
});

it("opens the failed source plan from a linked rework without eagerly loading intake", async () => {
  const onPlan = vi.fn();
  const runs = project.team.runs;
  const linked = {
    ...project,
    team: {
      ...project.team,
      runs: { ...runs, repair: { ...runs[area], title: "返工", reworkOf: area } },
    },
  };
  const fetch = vi.fn(() =>
    Promise.resolve(
      Response.json({
        action: "collaboration",
        releases: [status, { ...status, title: "返工", area: "repair" }],
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  render(
    <ReleasePanel project={linked} ready fixture={false} onRework={vi.fn()} onPlan={onPlan} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "原计划：发布" }));
  expect(onPlan).toHaveBeenCalledWith(area);
  expect(fetch).toHaveBeenCalledTimes(1);
});
