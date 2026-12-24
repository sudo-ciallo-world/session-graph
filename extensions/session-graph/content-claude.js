(() => {
  if (location.hostname !== "claude.ai") return;
  const user = '[data-testid="user-message"]';
  const assistant = '[data-testid="assistant-message"], .font-claude-response, .font-claude-response-body';
  const selector = `${user}, ${assistant}`;
  const clean = text => String(text || "").replace(/\u00a0/g, " ").trim();
  const roots = (scope = document) => {
    const candidates = [...(scope.matches?.(selector) ? [scope] : []), ...scope.querySelectorAll(selector)];
    return candidates.filter(node => !candidates.some(parent => parent !== node && parent.contains(node)));
  };
  const normalize = node => {
    let root = node?.closest?.(selector);
    while (root?.parentElement?.closest(selector)) root = root.parentElement.closest(selector);
    return root || null;
  };
  const role = root => root.matches(user) ? "user" : "assistant";
  globalThis.__sessionGraphPageAdapter = {
    rootSelector: selector,
    stopSelector: 'button[aria-label*="Stop"], button[aria-label*="停止"], button[data-testid="stop-button"]',
    attributes: ["data-is-streaming", "data-message-id", "data-message-uuid"],
    conversationId(href) {
      const url = new URL(href);
      const match = url.pathname.match(/^\/chat\/([^/]+)\/?$/);
      return match ? `claude:${decodeURIComponent(match[1])}` : null;
    },
    title() {
      const title = clean(document.title).replace(/\s*[-–—|]\s*Claude\s*$/i, "");
      if (title && !/^claude$/i.test(title)) return title;
      const heading = clean(document.querySelector('[data-testid="chat-title"]')?.textContent);
      const prompt = clean(roots().find(node => role(node) === "user")?.textContent);
      return heading || prompt.slice(0, 100) || "Claude 网页会话";
    },
    isNewChat: () => ["/", "/new"].includes(location.pathname),
    isSendEvent(event) {
      const target = event.target instanceof Element ? event.target : null;
      return event.type === "submit" || event.type === "click" &&
        Boolean(target?.closest('button[aria-label*="Send"], button[aria-label*="发送"], button[data-testid="send-button"]')) ||
        event.type === "keydown" && event.key === "Enter" && !event.shiftKey && !event.isComposing &&
        Boolean(target?.closest('textarea, [contenteditable="true"]'));
    },
    collectRoots: roots,
    normalizeRoot: normalize,
    role,
    text(root) {
      const formal = role(root) === "assistant" && (root.matches(".font-claude-response-body") ? root :
        root.querySelector(".font-claude-response-body"));
      const copy = (formal || root).cloneNode(true);
      copy.querySelectorAll('button, [role="button"], [data-testid*="thinking" i], [data-testid*="reasoning" i], [aria-hidden="true"], .sr-only, .thinking-block')
        .forEach(node => node.remove());
      const text = clean(copy.textContent);
      return role(root) === "assistant" ? text.replace(/^(?:Claude\s*已回复|Claude\s+(?:has\s+)?responded)\s*[：:]\s*/i, "") : text;
    },
    locator(root, ordinal) {
      const owner = root.closest("[data-message-id], [data-message-uuid]");
      const attr = owner?.hasAttribute("data-message-id") ? "data-message-id" : "data-message-uuid";
      const id = owner?.getAttribute(attr);
      return id ? { id, locator: { kind: attr, value: id, ordinal } }
        : { id: `ordinal:${role(root)}:${ordinal}`, locator: { kind: "ordinal", ordinal } };
    },
    streaming(root) {
      return root.closest('[data-is-streaming="true"]') ||
        root.querySelector('[data-is-streaming="true"]') ||
        document.querySelector(this.stopSelector);
    },
    findMessage(node) {
      const locator = node.locator || {};
      if (["data-message-id", "data-message-uuid"].includes(locator.kind)) {
        const element = document.querySelector(`[${locator.kind}="${CSS.escape(locator.value)}"]`);
        if (element) return normalize(element) || roots(element)[0] || element;
      }
      return Number.isInteger(locator.ordinal) ? roots()[locator.ordinal] || null : null;
    }
  };
})();
