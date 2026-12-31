import { useLayoutEffect, useRef } from "react";
import type { Period } from "./digest";
import type { StartedPlan } from "./usePlanDraft";

const views = [
  "overview",
  "plan",
  "tasks",
  "history",
  "agents",
  "quality",
  "team",
  "collab",
  "budget",
  "intake",
  "release",
] as const;
export type ProjectView = (typeof views)[number];
export type ProjectPage = "project" | "inbox" | "sessions";
export interface Position {
  page?: ProjectPage;
  view: ProjectView;
  period?: Period;
  filter?: StartedPlan;
  single?: boolean;
  goal?: string;
  task?: string;
  query?: string;
  owner?: string;
  lane?: string;
}
const keys = ["page", "view", "period", "plan", "goal", "task", "owner", "lane", "single"];
const key = (id: string) => "hienteam.view." + id;

export function clearPosition(url: URL) {
  for (const k of keys) url.searchParams.delete(k);
}

export function readPosition(id: string, fromUrl = true): Position {
  const params = new URLSearchParams(location.search);
  let saved: Partial<Position> | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(key(id)) ?? "null") as Partial<Position> | null;
  } catch {
    /* Private browsing. */
  }
  const explicit = fromUrl && (!params.has("project") || params.get("project") === id);
  const entry = (
    history.state as {
      projectPosition?: { id: string; query?: string; filter?: StartedPlan };
    } | null
  )?.projectPosition;
  if (!explicit || (!keys.some((k) => params.has(k)) && entry?.id !== id)) {
    if (saved?.view && views.includes(saved.view)) return { ...saved, view: saved.view };
    return { view: "overview" };
  }
  const page = params.get("page");
  const area = params.get("plan");
  const period = params.get("period");
  const lane = params.get("lane");
  const matching = entry?.id === id ? entry : undefined;
  const goal = params.get("goal") || undefined;
  return {
    page: page === "sessions" || page === "inbox" ? page : "project",
    view:
      views.find((v) => v === params.get("view")) ??
      (area || goal || params.has("task") ? "tasks" : "overview"),
    filter: area
      ? matching?.filter?.area === area
        ? matching.filter
        : { area, title: area }
      : undefined,
    goal,
    task: params.get("task") || undefined,
    owner: params.get("owner") || undefined,
    query: matching?.query,
    lane: lane && ["todo", "doing", "review", "done"].includes(lane) ? lane : undefined,
    period:
      period === "away" || period === "today" || period === "week" || period === "all"
        ? period
        : undefined,
    single: params.has("single"),
  };
}
export function visitProject(id: string, position: Position, replace = false) {
  const url = new URL(location.href);
  const q = url.searchParams;
  q.delete("ws");
  clearPosition(url);
  if (id) q.set("project", id);
  else q.delete("project");
  if (position.page && position.page !== "project") q.set("page", position.page);
  if (position.view !== "overview") q.set("view", position.view);
  if (position.filter) q.set("plan", position.filter.area);
  for (const k of ["period", "goal", "task", "owner", "lane"] as const) {
    if (position[k]) q.set(k, position[k]);
  }
  if (position.single) q.set("single", "1");
  const state = {
    ...(history.state as Record<string, unknown> | null),
    projectPosition: { id, query: position.query, filter: position.filter },
  };
  if (replace || url.href === location.href) history.replaceState(state, "", url);
  else history.pushState(state, "", url);
  rememberPosition(id, position);
}
export function rememberPosition(id: string, position: Position) {
  try {
    sessionStorage.setItem(key(id), JSON.stringify(position));
  } catch {
    /* History state still works without storage. */
  }
}

export function useScrollMemory(id: string, position: Position) {
  const ref = useRef<HTMLElement>(null);
  const zone = [id, position.page ?? "project", position.view, position.filter?.area ?? ""].join(
    ":",
  );
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>(
      ":scope > :not(header), .task-stack, .home-overview, .history-list",
    );
    nodes.forEach((node, i) => {
      try {
        node.scrollTop = Number(sessionStorage.getItem(`scroll:${zone}:${i}`));
      } catch {
        /* Optional. */
      }
    });
    return () =>
      nodes.forEach((node, i) => {
        try {
          sessionStorage.setItem(`scroll:${zone}:${i}`, String(node.scrollTop));
        } catch {
          /* Optional. */
        }
      });
  }, [zone]);
  return ref;
}
