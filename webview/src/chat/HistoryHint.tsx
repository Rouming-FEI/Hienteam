// Top-of-list status for paginated history: what is happening while older
// messages load, and where the conversation begins.
export function HistoryHint({
  hasMore,
  loading,
  loaded,
  count,
}: {
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
  count: number;
}) {
  if (!loaded) {
    return (
      <div className="history-hint history-loading">
        <span className="spinner" /> 正在加载会话…
      </div>
    );
  }
  if (loading) {
    return (
      <div className="history-hint history-loading">
        <span className="spinner" /> 正在加载更早的消息…
      </div>
    );
  }
  if (hasMore) return <div className="history-hint">向上滚动查看更早的消息</div>;
  if (count > 0) return <div className="history-hint history-start">已到会话开头</div>;
  return null;
}
