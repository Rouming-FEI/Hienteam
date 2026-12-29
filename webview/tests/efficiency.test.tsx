import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { Efficiency } from "../src/project/Efficiency";

it("groups the same work by plan, task and model and filters by the contributor's role", () => {
  const first = {
    plan: "plan-reg",
    planTitle: "注册改版",
    objectiveId: "plan-reg/front",
    objectiveTitle: "页面",
    key: "plan-reg/front/t1",
    title: "注册表单",
    role: "前端",
    agent: "Lin",
    sessionId: "a",
    model: "first",
    input: 40,
    output: 20,
    cacheRead: 21,
    cacheWrite: 2,
    durationMs: 6000,
    tools: 3,
    retries: 1,
  };
  render(
    <Efficiency
      metrics={{
        tasks: [],
        usage: [],
        historical: 0,
        resources: [
          first,
          {
            ...first,
            sessionId: "b",
            agent: "Kai",
            model: "second",
            input: 4,
            role: "测试",
            recovery: true,
            rework: true,
          },
          {
            ...first,
            shared: true,
            key: undefined,
            plan: undefined,
            objectiveId: undefined,
            retries: 0,
            input: 123,
          },
        ],
      }}
    />,
  );
  const getRow = (name: RegExp) => within(screen.getByRole("row", { name }));
  const group = (value: string) =>
    fireEvent.change(screen.getByLabelText("资源分组"), { target: { value } });
  group("plan");
  expect(getRow(/注册改版/).getByText("84")).toBeTruthy();
  group("task");
  expect(getRow(/注册表单/).getByText("12 秒")).toBeTruthy();
  expect(getRow(/多任务共享/).getByText("143")).toBeTruthy();
  const filter = screen.getByLabelText("资源范围");
  fireEvent.change(filter, { target: { value: "retry" } });
  expect(screen.queryByRole("row", { name: /多任务共享/ })).toBeNull();
  fireEvent.change(filter, { target: { value: "rework" } });
  expect(getRow(/注册表单/).getByText("24")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "" } });
  group("model");
  expect(getRow(/^second /).getByText("24")).toBeTruthy();
  group("phase");
  expect(getRow(/^返工重试 /).getByText("24")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("统计角色"), { target: { value: "测试" } });
  group("role");
  expect(getRow(/^测试 /).getByText("24")).toBeTruthy();
  expect(screen.queryByRole("row", { name: /^前端 / })).toBeNull();
});
