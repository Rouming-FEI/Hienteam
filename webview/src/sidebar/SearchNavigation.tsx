import type { HistorySearch } from "../shell/useHistorySearch";

export function SearchNavigation({
  search,
  onShowResults,
}: {
  search: HistorySearch;
  onShowResults: () => void;
}) {
  const { jump, searchHits, hitIndex, connected } = search;
  if (!jump) return null;
  const loading = jump.state === "loading";
  const paused = jump.state === "paused";
  if (jump.fromSearch ? hitIndex < 0 || !search.resultsCollapsed : !loading && !paused) return null;
  const move = (delta: number) => {
    const hit = searchHits?.[hitIndex + delta];
    if (hit) search.openHit(hit.workspaceId, hit.messageId);
  };

  return (
    <nav className="search-navigation" aria-label={jump.fromSearch ? "搜索结果导航" : "定位消息"}>
      {jump.fromSearch && searchHits && (
        <>
          <button
            type="button"
            aria-label="返回搜索结果"
            onClick={() => {
              search.showResults();
              onShowResults();
            }}
          >
            返回结果
          </button>
          <span className="search-navigation-query" title={search.searchQuery}>
            {search.searchQuery}
          </span>
          <button
            type="button"
            aria-label="上一条结果"
            disabled={hitIndex <= 0}
            onClick={() => move(-1)}
          >
            上一条
          </button>
          <span className="search-position" aria-live="polite">
            {hitIndex + 1} / {searchHits.length}
          </span>
          <button
            type="button"
            aria-label="下一条结果"
            disabled={hitIndex + 1 >= searchHits.length}
            onClick={() => move(1)}
          >
            下一条
          </button>
        </>
      )}
      {(loading || paused || jump.state === "missing") && (
        <span className="search-progress" role="status">
          {jump.state === "missing"
            ? "消息已不存在"
            : !connected
              ? "离线，等待重新连接"
              : paused
                ? `已加载 ${jump.pages} 页`
                : jump.pages
                  ? `正在查找第 ${jump.pages} 页…`
                  : "正在定位消息…"}
          {paused && (
            <button
              type="button"
              className="search-continue"
              disabled={!connected}
              onClick={search.continueJump}
            >
              继续查找
            </button>
          )}
          {!jump.fromSearch && (
            <button type="button" onClick={() => search.setJump(null)}>
              取消定位
            </button>
          )}
        </span>
      )}
    </nav>
  );
}
