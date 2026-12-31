import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { AUTO_RELOAD } from "../state/useServer";
import { groupWorkspaces } from "../sidebar/groups";
import type { Server, Workspace } from "../state/useServer";
import {
  clearPosition,
  readPosition,
  visitProject,
  rememberPosition,
  type Position,
} from "../project/location";

function homeFromUrl(startPage: "projects" | "session") {
  const query = new URLSearchParams(window.location.search);
  if (query.has("ws") || query.has("replay")) return null;
  return query.get("project") ?? (startPage === "projects" ? "" : null);
}

export function useWorkspaceNavigation(
  { workspaces, projects, startReplayDemo, deleteWorkspace }: Server,
  closeAgentPopover: () => void,
  setNotice: (msg: string) => void,
  startPage: "projects" | "session",
) {
  const [requestedProject, setRequestedProject] = useState(() => homeFromUrl(startPage));
  const atHome = requestedProject !== null;
  const [activeWsId, setActiveWsId] = useState<string | null>(() => {
    const requested = new URLSearchParams(window.location.search).get("ws");
    if (requested) return requested;
    try {
      return localStorage.getItem("activeWsId");
    } catch {
      return null;
    }
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // The drawer's overlay outlives it a moment: the second tap of a double
  // tap on a session lands on it, not on whatever the closing drawer uncovers.
  const [sidebarShield, setSidebarShield] = useState(false);
  useEffect(() => {
    if (sidebarOpen) {
      setSidebarShield(true);
      return;
    }
    const t = setTimeout(() => setSidebarShield(false), 400);
    return () => clearTimeout(t);
  }, [sidebarOpen]);
  const prevRunningRef = useRef<Record<string, boolean>>({});
  const [finishedStatus, setFinishedStatus] = useState<Record<string, "done" | "failed">>({});
  const sortedWorkspaces = useMemo(
    () =>
      [...workspaces].sort((a, b) => {
        const aTime = a.lastMessageAt ?? a.createdAt;
        const bTime = b.lastMessageAt ?? b.createdAt;
        return bTime - aTime;
      }),
    [workspaces],
  );
  const activeWs = workspaces.find((w) => w.id === activeWsId);
  const activeProject = activeWs?.projectLink
    ? projects.find((p) => p.id === activeWs.projectLink!.projectId)
    : undefined;
  // Independent sessions have no project of their own. Keep the last project
  // selected when visiting one, including across a reload.
  const [lastProjectId, setLastProjectId] = useState(() => {
    try {
      return localStorage.getItem("lastProjectId");
    } catch {
      return null;
    }
  });
  const liveProjects = useMemo(() => projects.filter((p) => p.archivedAt == null), [projects]);
  const preferred = atHome ? requestedProject : activeProject?.id;
  const homeProject =
    liveProjects.find((p) => p.id === preferred) ??
    liveProjects.find((p) => p.id === lastProjectId) ??
    liveProjects.find((p) => p.id === activeProject?.id) ??
    liveProjects[0];
  const homeId = homeProject?.id ?? "";
  const [position, setPosition] = useState<{ id: string; value: Position }>();
  const homePosition = useMemo(
    () => (position?.id === homeId ? position.value : readPosition(homeId)),
    [homeId, position],
  );
  const currentProjectId = atHome
    ? homeProject?.id
    : activeProject?.archivedAt == null
      ? activeProject?.id
      : undefined;
  useEffect(() => {
    if (!currentProjectId || currentProjectId === lastProjectId) return;
    setLastProjectId(currentProjectId);
    try {
      localStorage.setItem("lastProjectId", currentProjectId);
    } catch {}
  }, [currentProjectId, lastProjectId]);
  // Sidebar folder groups; explicit expand/collapse choices persist.
  const directory = useMemo(() => groupWorkspaces(workspaces, projects), [workspaces, projects]);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("wsGroupOverrides") ?? "{}") as Record<
        string,
        boolean
      >;
    } catch {
      return {};
    }
  });
  const toggleGroup = useCallback((key: string, expanded: boolean) => {
    setGroupOverrides((prev) => {
      const next = { ...prev, [key]: expanded };
      try {
        localStorage.setItem("wsGroupOverrides", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  // Switching into a workspace whose group was explicitly collapsed clears
  // that override once (e.g. jumping there from search), after which the
  // group can be collapsed again freely.
  useEffect(() => {
    if (atHome || !activeWsId) return;
    const g = directory.groups.find((grp) => grp.workspaces.some((w) => w.id === activeWsId));
    if (!g) return;
    setGroupOverrides((prev) => {
      if (prev[g.key] !== false) return prev;
      const next = { ...prev, [g.key]: true };
      try {
        localStorage.setItem("wsGroupOverrides", JSON.stringify(next));
      } catch {}
      return next;
    });
    // Deliberately keyed on the active workspace only: re-running on every
    // directory identity change would instantly undo a manual collapse.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWsId, atHome]);

  const select = useCallback(
    (id: string) => {
      setRequestedProject(null);
      setActiveWsId(id);
      setSidebarOpen(false);
      closeAgentPopover();
    },
    [closeAgentPopover],
  );

  const onSelectWorkspace = useCallback(
    (id: string) => {
      const url = new URL(window.location.href);
      if ((atHome || url.searchParams.has("ws")) && url.searchParams.get("ws") !== id) {
        clearPosition(url);
        url.searchParams.delete("project");
        url.searchParams.set("ws", id);
        window.history.pushState(window.history.state, "", url);
      }
      select(id);
    },
    [select, atHome],
  );
  const goHome = useCallback(
    (projectId = homeId, next?: Position, replace = false) => {
      const value = next ?? readPosition(projectId, false);
      if (atHome && !replace && !new URLSearchParams(location.search).has("project"))
        visitProject(homeId, homePosition, true);
      visitProject(projectId, value, replace);
      setRequestedProject(projectId);
      setPosition({ id: projectId, value });
      setSidebarOpen(false);
      closeAgentPopover();
    },
    [homeId, homePosition, atHome, closeAgentPopover],
  );
  useEffect(() => {
    const restore = () => {
      const id = new URLSearchParams(window.location.search).get("ws");
      if (id) select(id);
      else {
        setRequestedProject(homeFromUrl(startPage));
        const id = new URLSearchParams(location.search).get("project") ?? homeId;
        const value = readPosition(id);
        rememberPosition(id, value);
        setPosition({ id, value });
        setSidebarOpen(false);
        closeAgentPopover();
      }
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [select, startPage, closeAgentPopover, homeId]);
  // Links to other sessions (message senders, the board, the lead) can
  // outlive the session they point at.
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const openWorkspace = useCallback(
    (id: string) => {
      if (workspacesRef.current.some((w) => w.id === id)) onSelectWorkspace(id);
      else setNotice("该会话已不存在。");
    },
    [onSelectWorkspace, setNotice],
  );
  const onDeleteWorkspace = useCallback(
    (id: string) => {
      deleteWorkspace(id);
      setActiveWsId((cur) => (cur === id ? null : cur));
    },
    [deleteWorkspace],
  );
  const onReplayDemo = useCallback(() => {
    const wsId = startReplayDemo();
    setActiveWsId(wsId);
    setSidebarOpen(false);
  }, [startReplayDemo]);
  const clearFinished = useCallback((wsId: string) => {
    setFinishedStatus((prev) => {
      if (!(wsId in prev)) return prev;
      const next = { ...prev };
      delete next[wsId];
      return next;
    });
  }, []);

  // A session another device showed is no longer "finished" here either.
  const seenTicks = useRef<Record<string, number>>({});
  useEffect(() => {
    const seen: string[] = [];
    for (const ws of workspaces) {
      const tick = ws.seenTick ?? 0;
      if (tick !== (seenTicks.current[ws.id] ?? 0)) seen.push(ws.id);
      seenTicks.current[ws.id] = tick;
    }
    if (seen.length === 0) return;
    setFinishedStatus((prev) => {
      if (!seen.some((id) => id in prev)) return prev;
      const next = { ...prev };
      for (const id of seen) delete next[id];
      return next;
    });
  }, [workspaces]);

  const runningSnapshot = useMemo(
    () =>
      Object.fromEntries(workspaces.map((ws) => [ws.id, ws.agents.some((a) => a.busy)] as const)),
    [workspaces],
  );

  useEffect(() => {
    const updates: Record<string, "done" | "failed"> = {};
    for (const ws of workspaces) {
      const isRunning = runningSnapshot[ws.id];
      const wasRunning = prevRunningRef.current[ws.id];
      // Nothing unread: another device was showing it.
      if (wasRunning && !isRunning && (atHome || ws.id !== activeWsId) && (ws.unread ?? 0) > 0) {
        const lastAgent = [...ws.messages].reverse().find((m) => m.kind === "agent");
        updates[ws.id] = lastAgent?.status === "error" ? "failed" : "done";
      }
      prevRunningRef.current[ws.id] = isRunning;
    }
    if (Object.keys(updates).length > 0) {
      setFinishedStatus((prev) => ({ ...prev, ...updates }));
    }
  }, [runningSnapshot, activeWsId, atHome, workspaces]);
  useEffect(() => {
    if (activeWsId) {
      try {
        localStorage.setItem("activeWsId", activeWsId);
      } catch {}
    }
  }, [activeWsId]);

  useEffect(() => {
    if (atHome || activeWs || !sortedWorkspaces.length) return;
    const fallback = sortedWorkspaces[0].id;
    const url = new URL(window.location.href);
    if (url.searchParams.has("ws")) {
      url.searchParams.set("ws", fallback);
      history.replaceState(history.state, "", url);
    }
    select(fallback);
  }, [sortedWorkspaces, activeWs, select, atHome]);

  return {
    atHome,
    homeProject,
    homePosition,
    directory,
    goHome,
    activeWsId: atHome ? null : activeWsId,
    activeWs: atHome ? undefined : activeWs,
    activeProject: atHome ? undefined : activeProject,
    sidebarOpen,
    setSidebarOpen,
    sidebarShield,
    groupOverrides,
    toggleGroup,
    finishedStatus,
    clearFinished,
    onSelectWorkspace,
    openWorkspace,
    onDeleteWorkspace,
    onReplayDemo,
  };
}

// Marks the active session read when its Chat surface is actually visible and
// attended. Skips when Board, desktop Editor-only, or mobile full-screen
// document view covers the Chat so unread counts stay accurate.
export function useWorkspaceMarkSeen(
  activeWs: Workspace | undefined,
  connected: boolean,
  chatHidden: boolean,
  markSeen: (wsId: string) => void,
  clearFinished: (wsId: string) => void,
) {
  const attended = usePageAttended();
  const activeWsId = activeWs?.id ?? null;
  const activeBusy = activeWs?.agents.some((a) => a.busy) ?? false;
  const needsMark = (activeWs?.unread ?? 0) > 0;
  const marked = useRef("");
  useEffect(() => {
    if (!activeWsId || !attended || !connected || chatHidden) {
      marked.current = "";
      return;
    }
    const key = `${activeWsId} ${activeBusy}`;
    if (!needsMark && key === marked.current) return;
    marked.current = key;
    markSeen(activeWsId);
    clearFinished(activeWsId);
  }, [activeWsId, needsMark, activeBusy, attended, connected, chatHidden, markSeen, clearFinished]);
}
// The page is in front of the user: visible, focused, and touched in the
// last few minutes (a desktop left on reads nothing for the phone).
const IDLE_MS = 5 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
function usePageAttended(): boolean {
  const [present, setPresent] = useState(
    () => document.visibilityState === "visible" && document.hasFocus(),
  );
  // A page that reloaded itself waits for a touch.
  const [reloaded] = useState(() => {
    try {
      const yes = sessionStorage.getItem(AUTO_RELOAD) !== null;
      sessionStorage.removeItem(AUTO_RELOAD);
      return yes;
    } catch {
      return false;
    }
  });
  const [active, setActive] = useState(!reloaded);
  useEffect(() => {
    let idle: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const touched = () => {
      // Pointer moves come many a second; the timer restarts at most every 10s.
      if (Date.now() - last < 10_000 && idle) return;
      last = Date.now();
      setActive(true);
      clearTimeout(idle);
      idle = setTimeout(() => setActive(false), IDLE_MS);
    };
    const update = () => {
      const now = document.visibilityState === "visible" && document.hasFocus();
      setPresent(now);
      if (now) touched();
    };
    if (!reloaded) touched();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    for (const e of INPUT_EVENTS) window.addEventListener(e, touched, { passive: true });
    return () => {
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      for (const e of INPUT_EVENTS) window.removeEventListener(e, touched);
    };
  }, [reloaded]);
  return present && active;
}
