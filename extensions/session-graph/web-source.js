// The web chats this extension reads. One place knows their hosts, address shapes and names.
export const WEB_CHAT_PATTERNS = [
  "https://chatgpt.com/*", "https://chat.openai.com/*", "https://claude.ai/*", "https://gemini.google.com/*"
];

const HOSTS = { "chatgpt.com": "chatgpt", "chat.openai.com": "chatgpt", "claude.ai": "claude", "gemini.google.com": "gemini" };
// Gemini: /app/<id>, a Gem's /gem/<gem>/<id>, and either one behind /u/<n> for the second signed-in account.
const GEMINI_CHAT = /^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)\/([0-9a-z]{8,})\/?$/i;

// "chatgpt" | "claude" | "gemini" for a supported chat site's address, otherwise "".
export function webProvider(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? HOSTS[url.hostname] || "" : "";
  } catch { return ""; }
}

export function webConversationId(value) {
  const provider = webProvider(value);
  if (!provider) return null;
  try {
    const { pathname } = new URL(value);
    if (provider === "claude") {
      const match = pathname.match(/^\/chat\/([^/]+)\/?$/);
      return match ? `claude:${decodeURIComponent(match[1])}` : null;
    }
    if (provider === "gemini") {
      const match = pathname.match(GEMINI_CHAT);
      return match ? `gemini:${match[1]}` : null;
    }
    const match = pathname.match(/\/c\/([^/]+)/);
    const id = match ? decodeURIComponent(match[1]) : null;
    // 2026-12-23: a new chat first shows /c/local-chatgpt:<uuid>, then swaps to its real id within
    // seconds. The placeholder is not a conversation; recording it left an empty twin card per chat.
    return id && !id.startsWith("local-") ? id : null;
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

const SITES = {
  chatgpt: { label: "GPT 网页", short: "GPT", kind: "gpt_web", url: id => `https://chatgpt.com/c/${encodeURIComponent(id)}` },
  claude: { label: "Claude 网页", short: "Claude", kind: "claude_web", url: id => `https://claude.ai/chat/${encodeURIComponent(id.slice(7))}` },
  gemini: { label: "Gemini 网页", short: "Gemini", kind: "gemini_web", url: id => `https://gemini.google.com/app/${encodeURIComponent(id.slice(7))}` },
};

export function webSite(provider) { return SITES[provider] || SITES.chatgpt; }

export function webSource(id) {
  const value = String(id);
  const provider = value.startsWith("claude:") ? "claude" : value.startsWith("gemini:") ? "gemini" : "chatgpt";
  const site = SITES[provider];
  return { provider, kind: site.kind, label: site.label, url: site.url(value) };
}
