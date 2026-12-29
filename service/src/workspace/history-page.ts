import type { Message } from "./workspace";

function bound(history: Message[], time: number, includeTies: boolean, lo = 0): number {
  let hi = history.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const at = history[mid].timestamp;
    if (at < time || (includeTies && at === time)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function insertByTime(history: Message[], message: Message): void {
  if (!history.length || history[history.length - 1].timestamp <= message.timestamp) {
    history.push(message);
  } else {
    history.splice(bound(history, message.timestamp, true), 0, message);
  }
}

// All neighbours at the cursor are extra: the client only knows the millisecond
// of its oldest message, and drops duplicates by ID.
export function historyPage(
  history: Message[],
  before: number,
  limit: number,
): { messages: Message[]; hasMore: boolean } {
  if (before === Infinity) {
    return { messages: history.slice(-limit), hasMore: history.length > limit };
  }
  const older = bound(history, before, false);
  const end = bound(history, before, true, older);
  return { messages: history.slice(Math.max(0, older - limit), end), hasMore: older > limit };
}
