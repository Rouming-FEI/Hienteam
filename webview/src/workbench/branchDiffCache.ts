import type { Changes } from "../panels/ChangesView";

// A null entry invalidates both the cached comparison and any SHA stored on a tab.
const cache = new Map<string, Changes | null>();
const pending = new Map<
  string,
  { controller: AbortController; result: Promise<Changes>; readers: number }
>();

export function checkoutIdentityKey(
  wsId: string,
  rootId: string | null,
  rootPath: string | null,
): string {
  return rootId ? `${wsId}:${rootId}:${rootPath ?? ""}` : "";
}

export function recordBranchDiffMeta(key: string, data: Changes): void {
  if (!Array.isArray(data.files)) data.files = [];
  if (key && data.against) cache.set(key, data);
}

export function invalidateBranchDiffMeta(key: string): void {
  cache.set(key, null);
}

export function clearBranchDiffMetaCache(): void {
  cache.clear();
}

async function loadChanges(query: string, signal: AbortSignal): Promise<Changes> {
  const res = await fetch(`api/diff?${query}&mode=branch`, { signal });
  const body = (await res.json()) as Changes & { error?: string };
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  if (!body.against) throw new Error("Could not resolve branch base commit");
  return body;
}

export async function resolveBranchDiffMeta(params: {
  wsId: string;
  rootId: string | null;
  rootPath: string | null;
  rootsApiSupported: boolean;
  signal: AbortSignal;
  refresh: boolean;
  against?: string;
}): Promise<Changes | null> {
  const { wsId, rootId, rootPath, rootsApiSupported, signal } = params;
  const key = checkoutIdentityKey(wsId, rootId, rootPath);
  const requestKey = key || `${wsId}:dir:${rootPath ?? "."}`;
  let request = pending.get(requestKey);
  if (!request) {
    if (!params.refresh) {
      const cached = cache.get(key);
      if (cached || (cached === undefined && params.against)) return cached ?? null;
    }
    const query =
      rootsApiSupported && rootId
        ? `ws=${encodeURIComponent(wsId)}&root=${encodeURIComponent(rootId)}`
        : `ws=${encodeURIComponent(wsId)}&dir=${encodeURIComponent(rootPath ?? ".")}`;
    const controller = new AbortController();
    const result = loadChanges(query, controller.signal).then((changes) => {
      if (!controller.signal.aborted) recordBranchDiffMeta(key, changes);
      return changes;
    });
    request = { controller, result, readers: 0 };
    pending.set(requestKey, request);
  }

  // Explorer and the editor share a comparison, but either can leave independently.
  request.readers++;
  const cancel = () => {
    if (--request.readers === 0) {
      pending.delete(requestKey);
      request.controller.abort();
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await request.result;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (pending.get(requestKey) === request) pending.delete(requestKey);
  }
}
