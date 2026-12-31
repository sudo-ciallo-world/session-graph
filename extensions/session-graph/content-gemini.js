// Gemini web (gemini.google.com): how to find messages in the page. content.js does the rest.
// One question and its answer share a .conversation-container; the server id sits on that container
// (and as r_<id> on the answer). While an answer is still being set up there may be no id yet.
(() => {
  if (location.hostname !== "gemini.google.com") return;
  const user = "user-query";
  const assistant = "model-response";
  const selector = `${user}, ${assistant}`;
  const CHAT = /^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)\/([0-9a-z]{8,})\/?$/i;
  // The send button turns into the stop button while an answer is written (class "stop" in every language).
  const STOP = '.send-button.stop, input-area-v2 button[aria-label*="Stop"], input-area-v2 button[aria-label*="停止"]';
  const clean = text => String(text || "").replace(/\u00a0/g, " ").trim();
  const roots = (scope = document) => [
    ...(scope.matches?.(selector) ? [scope] : []), ...(scope.querySelectorAll?.(selector) || [])
  ];
  const role = root => root.matches(user) ? "user" : "assistant";
  const turnId = root => {
    const id = root.closest(".conversation-container")?.id || "";
    if (/^[0-9a-f]{8,}$/i.test(id)) return id;
    return root.querySelector('message-content[id*="r_"], .markdown[id*="r_"]')?.id.match(/r_([0-9a-f]{8,})/i)?.[1] || null;
  };
  const DROP = 'button, [role="button"], gem-icon-button, model-thoughts, thinking-overlay, .cdk-visually-hidden, ' +
    'source-footnote, sources-carousel, sources-carousel-inline, .hide-from-message-actions, code-block .code-block-decoration, style, script';
  // Block ends become line breaks: textContent alone glues paragraphs and list items together.
  const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr, br, hr";
  function readable(source) {
    const copy = source.cloneNode(true);
    copy.querySelectorAll(DROP).forEach(node => node.remove());
    copy.querySelectorAll("[data-math]").forEach(node => { node.textContent = node.getAttribute("data-math"); });
    copy.querySelectorAll(BLOCKS).forEach(node => node.after("\n"));
    return clean(copy.textContent).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  }
  globalThis.__sessionGraphPageAdapter = {
    rootSelector: selector,
    lazyHistory: true,
    stopSelector: STOP,
    attributes: ["id"],
    conversationId(href) {
      const match = new URL(href).pathname.match(CHAT);
      return match ? `gemini:${match[1]}` : null;
    },
    title() {
      const title = clean(document.title).replace(/\s*[-–—|]\s*(?:Google\s+)?Gemini\s*$/i, "");
      if (title && !/^(?:google\s+)?gemini$/i.test(title)) return title;
      const first = roots().find(node => role(node) === "user");
      return first ? this.text(first).slice(0, 100) || "Gemini 网页会话" : "Gemini 网页会话";
    },
    isNewChat: () => /^\/(?:u\/\d+\/)?(?:app|gem\/[^/]+)?\/?$/.test(location.pathname),
    isSendEvent(event) {
      const target = event.target instanceof Element ? event.target : null;
      return event.type === "submit" || event.type === "click" &&
        Boolean(target?.closest('button.send-button, button[aria-label*="Send"], button[aria-label*="发送"], gem-icon-button.send-button')) ||
        event.type === "keydown" && event.key === "Enter" && !event.shiftKey && !event.isComposing &&
        Boolean(target?.closest('rich-textarea, textarea, [contenteditable="true"]'));
    },
    collectRoots: roots,
    normalizeRoot: node => node?.closest?.(selector) || null,
    role,
    text(root) {
      if (role(root) === "user") {
        const lines = [...root.querySelectorAll(".query-text-line")].map(line => clean(line.textContent));
        if (lines.length) return lines.join("\n").trim();
        // A browser add-on may have redrawn the bubble without Gemini's own line nodes.
        const query = root.querySelector(".query-text") || root.querySelector(".system-message-user-text") || root.querySelector(".query-content");
        return query ? readable(query) : "";
      }
      // Only the formal answer: the thinking panel renders its own message-content.
      return [...root.querySelectorAll("message-content")]
        .filter(part => !part.closest("model-thoughts, thinking-overlay"))
        .map(readable).filter(Boolean).join("\n\n");
    },
    locator(root, ordinal) {
      const id = turnId(root);
      // No id yet: wait for it instead of creating a second copy of the same message later.
      return id ? { id: `${id}:${role(root)}`, locator: { kind: "gemini-turn", value: id, ordinal } }
        : { id: null, locator: { kind: "pending-message-id", value: "", ordinal } };
    },
    // Not aria-busy: it is also true for a moment while an old chat is being drawn, which made
    // simply opening the chat look like a reply that had just finished.
    streaming: () => document.querySelector(STOP),
    findMessage(node) {
      const { kind, value, ordinal } = node.locator || {};
      if (kind === "gemini-turn") {
        const turn = document.getElementById(value);
        const wanted = String(node.messageId || "").endsWith(":user") ? user : assistant;
        const found = turn?.querySelector(wanted) || turn?.querySelector(selector);
        if (found) return found;
      }
      return Number.isInteger(ordinal) ? roots()[ordinal] || null : null;
    }
  };
})();
