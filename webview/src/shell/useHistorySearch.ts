import { useState, useEffect, useCallback, useMemo } from "react";
import type { SearchFilters } from "../../../shared/protocol/client";
import type { SearchHit, Server } from "../state/useServer";

const CHUNK_PAGES = 10;

interface Jump {
  wsId: string;
  msgId: string;
  fromSearch: boolean;
  state: "loading" | "paused" | "found" | "settled" | "missing" | "results";
  pages: number;
  limit: number;
  waitForPage?: number;
}

export interface HistorySearch {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  filters?: SearchFilters;
  setFilters: (filters: SearchFilters) => void;
  searchHits: SearchHit[] | null;
  error: string | null;
  connected: boolean;
  jump: Jump | null;
  setJump: (jump: Jump | null) => void;
  jumpToMessage: (wsId: string, msgId: string) => void;
  openHit: (wsId: string, msgId: string) => void;
  hitIndex: number;
  showResults: () => void;
  continueJump: () => void;
  resultsCollapsed: boolean;
}

export function useHistorySearch(
  { searchServer, searchResults, connected, generation, workspaces, projects }: Server,
  activeWsId: string | null,
  onSelectWorkspace: (id: string) => void,
): HistorySearch {
  const [request, setRequest] = useState<{
    query: string;
    filters?: SearchFilters;
    requestId: number;
  }>({ query: "", requestId: 0 });
  const [jump, setJump] = useState<Jump | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const { query: searchQuery, filters, requestId } = request;
  const query = searchQuery.trim();
  const setSearchQuery = useCallback((value: string) => {
    setJump(null);
    setCollapsed(false);
    setRequest((r) => ({
      query: value,
      filters: value ? r.filters : undefined,
      requestId: r.requestId + 1,
    }));
  }, []);
  const setFilters = useCallback((next: SearchFilters) => {
    setJump(null);
    setCollapsed(false);
    const filters = Object.values(next).some((value) => value != null) ? next : undefined;
    setRequest((r) => ({ ...r, filters, requestId: r.requestId + 1 }));
  }, []);

  const invalidRange =
    filters?.since != null && filters.until != null && filters.since >= filters.until;
  const missingScope =
    (filters?.projectId && !projects.some((p) => p.id === filters.projectId)) ||
    (filters?.workspaceId && !workspaces.some((w) => w.id === filters.workspaceId));
  const error = invalidRange
    ? "结束日期不能早于开始日期"
    : missingScope
      ? "所选项目或会话已删除，请重置筛选条件"
      : null;
  useEffect(() => {
    if (!query || !connected || error) return;
    const t = setTimeout(() => searchServer(query, requestId, filters), 200);
    return () => clearTimeout(t);
  }, [query, requestId, filters, error, searchServer, connected, generation]);

  const current = searchResults.requestId === requestId && searchResults.query === query;
  const searchHits = useMemo(() => {
    if (!current || error) return null;
    if (!searchResults.hits.length) return searchResults.hits;
    const ids = new Set<string>();
    for (const w of workspaces) {
      if (!filters?.projectId || w.projectLink?.projectId === filters.projectId) ids.add(w.id);
    }
    return searchResults.hits.filter((h) => ids.has(h.workspaceId));
  }, [current, error, searchResults.hits, workspaces, filters]);
  const hitIndex = jump?.fromSearch
    ? (searchHits?.findIndex((h) => h.workspaceId === jump.wsId && h.messageId === jump.msgId) ??
      -1)
    : -1;

  const jumpToMessage = useCallback(
    (wsId: string, msgId: string, fromSearch = false) => {
      onSelectWorkspace(wsId);
      const cached = workspaces.find((w) => w.id === wsId);
      setJump({
        wsId,
        msgId,
        fromSearch,
        state: "loading",
        pages: 0,
        limit: CHUNK_PAGES,
        waitForPage:
          wsId !== activeWsId && cached?.messagesLoaded ? (cached.latestPageTick ?? 0) : undefined,
      });
    },
    [activeWsId, workspaces, onSelectWorkspace],
  );
  const openHit = (wsId: string, msgId: string) => {
    if (searchHits?.some((h) => h.workspaceId === wsId && h.messageId === msgId)) {
      setCollapsed(true);
      jumpToMessage(wsId, msgId, true);
    }
  };
  const showResults = () => {
    setCollapsed(false);
    if (jump?.fromSearch) setJump({ ...jump, state: "results" });
  };
  const continueJump = () => {
    if (jump?.state === "paused")
      setJump({ ...jump, state: "loading", limit: jump.pages + CHUNK_PAGES });
  };

  return {
    connected,
    searchQuery,
    setSearchQuery,
    filters,
    setFilters,
    searchHits,
    error:
      error ??
      (current && searchResults.filtersUnsupported ? "当前服务器不支持筛选，请重置筛选条件" : null),
    jump,
    setJump,
    jumpToMessage,
    openHit,
    hitIndex,
    showResults,
    continueJump,
    resultsCollapsed: collapsed && !!searchHits?.length,
  };
}
