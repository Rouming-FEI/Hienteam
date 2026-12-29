import { useState, useEffect, useRef, useCallback } from "react";
import type { ClientMessage, SendMessage } from "../../../shared/protocol/client";
import type { InitMessage, ServerMessage } from "../../../shared/protocol/server";

// Liveness probing. Mobile browsers freeze the page when the screen turns off
// or the app goes to the background and the socket often dies underneath it
// without a close event, so the UI would sit on "working" forever. Probe on
// every return to the foreground and on a slow timer while visible; a probe
// with no answer means the socket is dead and gets replaced.
export const PROBE_TIMEOUT_MS = 5_000;
export const HEARTBEAT_MS = 30_000;
const RECONNECT_DELAY_MS = 2_000;
const RECEIPT_TIMEOUT_MS = 10_000;
const RECEIPT_DEADLINE_MS = 60_000;
const MAX_PENDING = 64;
const NOT_SENT = "Not connected: the message was not sent";
const BUSY = "Too many messages awaiting confirmation";
const UNCONFIRMED = "Delivery could not be confirmed. Check the conversation before resending.";

interface PendingInput {
  workspaceId: string;
  deadline: number;
  resolve: (error: string | null) => void;
  timer?: ReturnType<typeof setTimeout>;
}

// Set before the page reloads itself for a new build: nobody asked for that
// load, so it is no sign that someone is at the screen.
export const AUTO_RELOAD = "agentTeamAutoReload";

export function resolveWsUrl(href = window.location.href): string {
  const url = new URL("./ws", href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export function useConnection(enabled: boolean, receive: (frame: ServerMessage) => void) {
  const [generation, setGeneration] = useState<symbol | null>(null);
  const [initialized, setInitialized] = useState<symbol | null>(null);
  const [loginRequired, setLoginRequired] = useState(false);
  const authCheck = useRef<AbortController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const capabilities = useRef<InitMessage["capabilities"] | null>(null);
  const [pending] = useState(() => new Map<string, PendingInput>());
  const reconnectRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Pending liveness probe; cleared by any frame from the server.
  const probeRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Sends waiting for the pending probe's verdict.
  const probeWaitersRef = useRef<Array<() => void>>([]);
  const settleProbe = useCallback(() => {
    clearTimeout(probeRef.current);
    probeRef.current = undefined;
    const waiters = probeWaitersRef.current;
    probeWaitersRef.current = [];
    for (const wake of waiters) wake();
  }, []);

  const send = useCallback((data: ClientMessage): boolean => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return false;
    if (data.type === "view_workspace" && !capabilities.current?.viewWorkspace) return false;
    if (data.type === "lookup_message" && !capabilities.current?.messageReceipts) return false;
    wsRef.current.send(JSON.stringify(data));
    return true;
  }, []);

  const checkReceipt = useCallback(
    function check(clientMessageId: string, entry: PendingInput, lookup: boolean) {
      clearTimeout(entry.timer);
      const remaining = entry.deadline - Date.now();
      if (remaining <= 0) {
        pending.delete(clientMessageId);
        entry.resolve(UNCONFIRMED);
        return;
      }
      if (lookup) send({ type: "lookup_message", workspaceId: entry.workspaceId, clientMessageId });
      entry.timer = setTimeout(
        () => check(clientMessageId, entry, true),
        Math.min(remaining, RECEIPT_TIMEOUT_MS),
      );
    },
    [pending, send],
  );

  const connect = useCallback((): WebSocket => {
    authCheck.current?.abort();
    const ws = new WebSocket(resolveWsUrl());
    const id = Symbol();
    wsRef.current = ws;
    capabilities.current = null;

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      settleProbe();
      setGeneration(id);
    };
    ws.onclose = (event) => {
      // A socket we already gave up on (failed probe) must not schedule a
      // second reconnect on top of the replacement.
      if (wsRef.current !== ws) return;
      setGeneration(null);
      wsRef.current = null;
      settleProbe();
      if (event?.code === 1008) {
        setLoginRequired(true);
        return;
      }
      reconnectRef.current = setTimeout(connect, RECONNECT_DELAY_MS);
      // A refused upgrade hides the HTTP status. Check the same-origin UI
      // endpoint before treating a failed reconnect as a lost login.
      if (event?.code === 1006) {
        const check = new AbortController();
        authCheck.current = check;
        void fetch("./api/ui", { cache: "no-store", signal: check.signal })
          .then((res) => {
            if (!check.signal.aborted && res.status === 401) {
              clearTimeout(reconnectRef.current);
              setLoginRequired(true);
            }
          })
          .catch(() => {
            // An offline client stays on the normal reconnect path.
          });
      }
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      if (wsRef.current !== ws) return;
      let frame: ServerMessage;
      try {
        frame = JSON.parse(e.data as string) as ServerMessage;
      } catch {
        return;
      }
      if (!frame || typeof frame.type !== "string") return;
      settleProbe();
      if (frame.type === "init") {
        if (!frame.config || !Array.isArray(frame.workspaces)) return;
        capabilities.current = frame.capabilities;
        for (const [key, entry] of pending) {
          if (frame.capabilities?.messageReceipts) checkReceipt(key, entry, true);
          else {
            clearTimeout(entry.timer);
            pending.delete(key);
            entry.resolve(UNCONFIRMED);
          }
        }
        setLoginRequired(false);
        setInitialized(id);
      } else if (frame.type === "message_receipt") {
        if (!capabilities.current?.messageReceipts) return;
        const entry = pending.get(frame.clientMessageId);
        if (!entry || entry.workspaceId !== frame.workspaceId) return;
        if (frame.status === "accepted") {
          if (typeof frame.messageId !== "string" || !frame.messageId.trim()) return;
        } else if (
          frame.status !== "rejected" ||
          typeof frame.reason !== "string" ||
          !frame.reason.trim()
        ) {
          return;
        }
        pending.delete(frame.clientMessageId);
        clearTimeout(entry.timer);
        entry.resolve(frame.status === "accepted" ? null : frame.reason);
        return;
      }
      receive(frame);
    };
    return ws;
  }, [receive, settleProbe, pending, checkReceipt]);

  // Gives `ws` PROBE_TIMEOUT_MS to show it is alive: any frame, or for an
  // attempt still connecting, opening. Otherwise it is replaced by a new
  // attempt under the same deadline, since an attempt can hang in CONNECTING
  // for minutes after a network switch before the browser gives up.
  const watchSocket = useCallback(
    (ws: WebSocket, connecting: boolean) => {
      const watch = (sock: WebSocket, attempt: boolean) => {
        probeRef.current = setTimeout(() => {
          const dead = wsRef.current === sock && !(attempt && sock.readyState === WebSocket.OPEN);
          if (dead) {
            wsRef.current = null;
            sock.close();
            setGeneration(null);
          }
          settleProbe();
          if (dead) watch(connect(), true);
        }, PROBE_TIMEOUT_MS);
      };
      watch(ws, connecting);
    },
    [connect, settleProbe],
  );

  // Check that the socket still carries traffic; reconnect right away if it
  // is gone rather than waiting for the browser to notice.
  const probe = useCallback(() => {
    const ws = wsRef.current;
    if (!ws) {
      // Between attempts: skip the rest of the back-off.
      clearTimeout(reconnectRef.current);
      watchSocket(connect(), true);
      return;
    }
    if (probeRef.current) return;
    const state: number = ws.readyState;
    const connecting = state === WebSocket.CONNECTING;
    if (!connecting && state !== WebSocket.OPEN) return;
    if (!connecting) send({ type: "ping" });
    watchSocket(ws, connecting);
  }, [connect, watchSocket, send]);

  useEffect(() => {
    if (!enabled) return;
    connect();
    const onVisible = () => {
      if (document.visibilityState === "visible") probe();
    };
    document.addEventListener("visibilitychange", onVisible);
    // Back/forward cache restores and network changes bypass visibilitychange.
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("online", onVisible);
    const timer = setInterval(onVisible, HEARTBEAT_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("online", onVisible);
      clearInterval(timer);
      clearTimeout(reconnectRef.current);
      authCheck.current?.abort();
      // Detached first, or its onclose would schedule a reconnect.
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve(UNCONFIRMED);
      }
      pending.clear();

      settleProbe();
    };
  }, [enabled, connect, probe, settleProbe, pending]);
  // Another tab may complete login without a visibility or focus change.
  // Treat the notification only as a prompt to retry the authenticated socket.
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return;
    if (!loginRequired && !initialized) return;
    const channel = new BroadcastChannel("hienteam-session");
    if (loginRequired) {
      channel.addEventListener("message", (event) => {
        if (event.data === "connected") probe();
      });
    } else {
      channel.postMessage("connected");
    }
    return () => channel.close();
  }, [enabled, initialized, loginRequired, probe]);

  // A second login tab can leave this page visible but unfocused.
  useEffect(() => {
    if (!enabled || !loginRequired) return;
    window.addEventListener("focus", probe);
    return () => window.removeEventListener("focus", probe);
  }, [enabled, loginRequired, probe]);

  const sendWhenLive = useCallback(
    async (data: SendMessage): Promise<string | null> => {
      const owner = wsRef.current;
      if (pending.size + probeWaitersRef.current.length >= MAX_PENDING) return BUSY;
      if (probeRef.current) await new Promise<void>((r) => probeWaitersRef.current.push(r));
      if (
        owner !== wsRef.current ||
        owner?.readyState !== WebSocket.OPEN ||
        capabilities.current === null
      )
        return NOT_SENT;
      if (!capabilities.current?.messageReceipts) return send(data) ? null : NOT_SENT;
      const clientMessageId = crypto.getRandomValues(new Uint32Array(4)).join("-");
      // Once written, only a receipt can decide whether the draft was admitted.
      return new Promise<string | null>((resolve) => {
        const entry: PendingInput = {
          workspaceId: data.workspaceId,
          deadline: Date.now() + RECEIPT_DEADLINE_MS,
          resolve,
        };
        pending.set(clientMessageId, entry);
        if (!send({ ...data, clientMessageId })) {
          pending.delete(clientMessageId);
          resolve(NOT_SENT);
        } else checkReceipt(clientMessageId, entry, false);
      });
    },
    [send, pending, checkReceipt],
  );
  const snapshot = !initialized ? "loading" : initialized === generation ? "current" : "stale";
  return {
    connected: !!generation,
    loginRequired,
    generation,
    snapshot,
    send,
    sendWhenLive,
  } as const;
}
