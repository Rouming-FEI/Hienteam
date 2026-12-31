import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { builtInTeams } from "../../shared/teams";
import type { Project } from "../../shared/protocol/projects";
import { BudgetPanel } from "../src/project/BudgetPanel";
import { Efficiency } from "../src/project/Efficiency";

const project: Project = {
  id: "p",
  name: "范围",
  root: "/tmp",
  leadWorkspaceId: null,
  createdAt: 1,
  objectives: [],
  team: {
    config: builtInTeams[0],
    paused: false,
    runs: {},
    workers: {},
    budgets: { project: { version: 3, rules: { mode: "block", tokens: 120 } } },
    budgetAlerts: [{ code: "tokens", message: "已使用 150 Token", blocked: true }],
  },
};
afterEach(() => vi.unstubAllGlobals());

it("sends the version of the reviewed grant and freezes stale drafts", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { action: string };
    if (body.action === "authorizeBudget") sent.push(body);
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ action: body.action, models: [] }),
    });
  });
  const { rerender } = render(<BudgetPanel project={project} ready fixture={false} />);
  fireEvent.click(screen.getByRole("button", { name: "授权下一次派发" }));
  await screen.findByText(/授权已提交/);
  expect(sent).toEqual([{ action: "authorizeBudget", projectId: "p", version: 3 }]);
  fireEvent.change(screen.getByLabelText("Token 上限"), { target: { value: "500" } });
  const team = {
    ...project.team!,
    budgets: { project: { ...project.team!.budgets!.project, version: 4 } },
  };
  rerender(<BudgetPanel project={{ ...project, team }} ready fixture={false} />);
  expect(screen.getByRole("button", { name: "保存策略" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(screen.getByLabelText<HTMLInputElement>("Token 上限").value).toBe("120");
});

it("keeps missing cycle history distinct from zero measured wait", () => {
  render(
    <Efficiency
      metrics={{
        historical: 0,
        usage: [],
        tasks: [
          {
            key: "k",
            title: "接入",
            role: "开发",
            agent: "a",
            model: "m",
            state: "done",
            accepted: true,
            durationMs: 3000,
            reworks: 0,
            submissions: 1,
          },
        ],
        cycles: {
          k: {
            execution: 3000,
            review: 0,
            dependency: null,
            dispatch: null,
            decision: null,
            recovery: null,
            merge: null,
            rework: null,
            total: null,
            firstPass: true,
          },
        },
      }}
    />,
  );
  const region = within(screen.getByRole("region", { name: "交付周期" }));
  expect(region.getByRole("row", { name: /等待验收/ }).textContent).toContain("0 秒");
  expect(region.getByRole("row", { name: /等待依赖/ }).textContent).toContain("—");
});
