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
      return match ? decodeURIComponent(match[1]) : null;
    }
  } catch {}
  return null;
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
