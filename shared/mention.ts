export const MENTION = /(?:^|\s)@(\S+)/g;

// Exact agent names and IDs can include punctuation. An unknown leading
// @name is an address error; other unmatched tokens like @scope/pkg are text.
export function recipientMention<T>(
  text: string,
  resolve: (token: string) => T | undefined | null,
) {
  if (!text.includes("@")) return;
  for (const match of text.matchAll(MENTION)) {
    const token = match[1];
    const agent = resolve(token);
    const start = match.index;
    if (!agent && (token.includes("/") || text.slice(0, start).trim())) continue;
    return { agent, token, start, end: start + match[0].length };
  }
}

export function withoutMention(text: string, { start, end }: { start: number; end: number }) {
  return (text.slice(0, start) + text.slice(end)).trim();
}
