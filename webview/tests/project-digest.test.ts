import { it, expect } from "vitest";
import type { ProjectEvent } from "../../shared/collaboration";
import { periodEntries, reportText } from "../src/project/digest";

it("uses local midnight and Monday and an event cursor for two changes in one millisecond", () => {
  const now = new Date(2026, 0, 6, 11).getTime();
  const events: ProjectEvent[] = [
    { id: 5, kind: "merged", at: now, title: "接口" },
    { id: 4, kind: "pending", at: now, title: "页面" },
    { id: 3, kind: "done", at: new Date(2026, 0, 6).getTime(), title: "测试" },
    { id: 2, kind: "rework", at: new Date(2026, 0, 5).getTime(), title: "方案" },
    { id: 1, kind: "submitted", at: new Date(2026, 0, 4, 23, 59).getTime(), title: "协议" },
  ];
  expect(periodEntries(events, "today", now, 4).map((e) => e.id)).toEqual([5, 4, 3]);
  expect(periodEntries(events, "week", now, 4).map((e) => e.id)).toEqual([5, 4, 3, 2]);
  expect(periodEntries(events, "away", now, 4).map((e) => e.id)).toEqual([5]);
  const report = reportText("项目周报", events, [], []);
  expect(report).toContain("完成任务 2");
  expect(report).toContain("待合并");
  expect(report).toContain("方案");
  expect(
    reportText("项目日报", [{ id: 1, at: now, title: "派发项", kind: "started" }], [], []),
  ).toContain("派发项");
});

it("copies coordination, dispatch and agent updates exactly once per event", () => {
  const kinds: ProjectEvent["kind"][] = [
    "retry",
    "reassigned",
    "stalled",
    "assistance",
    "started",
    "suspended",
    "report",
    "submitted",
  ];
  const events = kinds.map((kind, id) => ({ kind, id, at: 1, title: `[${kind}]` }));
  const report = reportText("项目日报", events, [], []);
  for (const { title } of events) expect(report.split(title), title).toHaveLength(2);
});
