export const WEB_CHAT_PATTERNS = [
  "https://chatgpt.com/*", "https://chat.openai.com/*", "https://claude.ai/*"
];

export function webConversationId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.hostname === "claude.ai") {
      const match = url.pathname.match(/^\/chat\/([^/]+)\/?$/);
      return match ? `claude:${decodeURIComponent(match[1])}` : null;
    }
    if (["chatgpt.com", "chat.openai.com"].includes(url.hostname)) {
      const match = url.pathname.match(/\/c\/([^/]+)/);
      const id = match ? decodeURIComponent(match[1]) : null;
      // 2026-12-23: a new chat first shows /c/local-chatgpt:<uuid>, then swaps to its real id within
      // seconds. The placeholder is not a conversation; recording it left an empty twin card per chat.
      return id && !id.startsWith("local-") ? id : null;
    }
  } catch {}
  return null;
}

// 2026-12-23: sender.url keeps the address the document was loaded with. A chat started inside the page
// (pushState from "/") therefore always looked like the home page and every message was dropped.
// The tab URL follows in-page navigation.
export function senderConversationId(sender, claimed) {
  if (!claimed) return null;
  return [sender?.tab?.url, sender?.url].some(url => webConversationId(url) === claimed) ? claimed : null;
}

export function webSource(id) {
  const claude = String(id).startsWith("claude:");
  return {
    provider: claude ? "claude" : "chatgpt",
    label: claude ? "Claude 网页" : "GPT 网页",
    url: claude ? `https://claude.ai/chat/${encodeURIComponent(id.slice(7))}`
      : `https://chatgpt.com/c/${encodeURIComponent(id)}`
  };
}
