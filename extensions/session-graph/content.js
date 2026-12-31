(() => {
  const CONTENT_RUNTIME_VERSION = 16;
  const ADAPTED = ["claude.ai", "gemini.google.com"].includes(location.hostname);
  const adapter = ADAPTED ? globalThis.__sessionGraphPageAdapter : null;
  // A late/reinjected Claude or Gemini adapter must never inherit a ChatGPT-only runtime.
  if (ADAPTED && !adapter) return;
  const previousRuntime = globalThis.__chatGptSessionGraphRuntime;
  // 2026-11-23: after an extension reload the old copy stays in the page but is cut off
  // ("Extension context invalidated", sends silently dropped). Only a still-connected copy may
  // keep the page; an orphaned one (or an old one without alive()) is replaced.
  if (previousRuntime?.version === CONTENT_RUNTIME_VERSION && previousRuntime.adapter === adapter
      && previousRuntime.alive?.()) {
    return;
  }
  try {
    previousRuntime?.dispose?.();
  } catch {}
  const runtimeRef = chrome.runtime;
  const alive = () => { try { return !!runtimeRef?.id; } catch { return false; } };
  const currentRuntime = { version: CONTENT_RUNTIME_VERSION, adapter, dispose: null, alive };
  globalThis.__chatGptSessionGraphRuntime = currentRuntime;
  globalThis.__chatGptSessionGraphLoaded = true;

  // The app shell groups user + assistant in one data-turn-key wrapper.
  // Capture its message units separately, not the combined turn.
  const UNIT_SELECTOR = '[data-content-search-unit-key$=":user"], ' +
    '[data-content-search-unit-key$=":assistant"], [data-content-search-unit-key$=":tool"]';
  const ROOT_SELECTOR = adapter?.rootSelector ||
    `[data-turn-id], [data-testid^='conversation-turn-'], ${UNIT_SELECTOR}`;
  const MESSAGE_SELECTOR = adapter?.rootSelector || `[data-message-author-role], ${UNIT_SELECTOR}`;
  const STOP_SELECTOR = adapter?.stopSelector || '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]';
  const FLUSH_DELAY_MS = 650;
  const BOOT_POLL_MS = 250;
  const BOOT_FALLBACK_MS = 12000;

  const rootMeta = new WeakMap();
  const sentSignatures = new Map();
  const captureRetries = new Set();
  let captureGeneration = 0;
  // DOM message -> the conversation it was sent under (see belongsHere).
  const rootOwner = new WeakMap();
  const pendingRoots = new Set();
  let observer = null;
  let observedTarget = null;
  let flushTimer = null;
  let streamCheckTimer = null;
  let healthTimer = null;
  let lastHref = location.href;
  let registeredRoots = [];
  let needsReregister = false;
  let bootTimer = null;
  let newChatSubmittedAt = 0;
  let sawLocalChat = false;
  // Gemini draws an old chat's history seconds after the page is ready, sometimes in pieces. Until the user
  // sends something or an answer is being written, what appears is history, not a new reply (0 = off).
  const HISTORY_WINDOW_MS = 60000;
  let historyUntil = 0;
  let sentAt = 0; // the user may send before the history is even on screen
  function drawingHistory() {
    if (!historyUntil) return false;
    if (performance.now() > historyUntil || document.querySelector(STOP_SELECTOR)) historyUntil = 0;
    return historyUntil > 0;
  }

  function cleanText(value) {
    return String(value || "").replace(/\u00a0/g, " ").trim();
  }

  function compactTitle() {
    if (adapter) return adapter.title();
    const title = cleanText(document.title)
      .replace(/\s*[-–—|]\s*ChatGPT\s*$/i, "")
      .replace(/^ChatGPT\s*[-–—|]\s*/i, "");
    return title || "ChatGPT";
  }

  function conversationIdFromHref(href) {
    if (adapter) return adapter.conversationId(href);
    const match = new URL(href).pathname.match(/\/c\/([^/?#]+)/);
    const id = match ? decodeURIComponent(match[1]) : null;
    // /c/local-chatgpt:<uuid> is only shown until the server assigns the real id.
    return id && !id.startsWith("local-") ? id : null;
  }
  function conversationIdFromUrl() {
    return conversationIdFromHref(location.href);
  }
  function rememberNewChatSend(event) {
    if (adapter) {
      if (adapter.isSendEvent(event)) {
        historyUntil = 0;
        sentAt = performance.now();
        if (!conversationIdFromUrl() && adapter.isNewChat()) newChatSubmittedAt = performance.now();
      }
      return;
    }
    if (conversationIdFromUrl() || location.pathname !== "/") return;
    const target = event.target instanceof Element ? event.target : null;
    const composer = target?.closest('form[data-type="unified-composer"], form[data-chatgpt-composer]');
    if (!composer) return;
    const sendButton = target.closest(
      'button[data-testid="send-button"], button[aria-label*="Send"], button[aria-label*="发送"]'
    );
    if (event.type === "submit" || (event.type === "click" && sendButton) ||
        (event.type === "keydown" && event.key === "Enter" && !event.shiftKey &&
          !event.isComposing && target.closest('textarea, input, [contenteditable="true"]'))) {
      newChatSubmittedAt = performance.now();
    }
  }
  function baselineAfterNavigation(previousHref) {
    const from = conversationIdFromHref(previousHref), to = conversationIdFromUrl();
    sentAt = 0;
    if (!adapter && location.pathname.startsWith("/c/") && !to) sawLocalChat = true;
    if (!from && !to) return true; // still waiting for the real id
    const liveNewChat = !from && Boolean(to) && (sawLocalChat ||
      (newChatSubmittedAt && performance.now() - newChatSubmittedAt < 60000));
    newChatSubmittedAt = 0;
    sawLocalChat = false;
    return !liveNewChat;
  }
  // Right after switching chats the URL is already new while the old messages are still on screen.
  // An unchanged element that was sent for another conversation must not be filed under this one.
  function belongsHere(root, message) {
    const id = conversationIdFromUrl(), owner = rootOwner.get(root);
    if (owner && owner.id !== id && owner.text === message.text) return false;
    if (id) rootOwner.set(root, { id, text: message.text });
    return true;
  }
  document.addEventListener("submit", rememberNewChatSend, true);
  document.addEventListener("click", rememberNewChatSend, true);
  document.addEventListener("keydown", rememberNewChatSend, true);

  function normalizeRoot(node) {
    if (adapter) return adapter.normalizeRoot(node);
    if (!node || node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }
    const unit = node.closest?.(UNIT_SELECTOR);
    if (unit) return unit;
    const roleNode = node.closest?.("[data-message-author-role]");
    const turn = (roleNode || node).closest?.("[data-testid^='conversation-turn-']") ||
      (roleNode || node).closest?.("[data-turn-id]");
    return turn || roleNode || null;
  }

  function collectRoots(root = document) {
    if (adapter) return adapter.collectRoots(root);
    const unique = new Set();
    if (root.matches?.(MESSAGE_SELECTOR) || root.matches?.(ROOT_SELECTOR)) {
      const normalized = normalizeRoot(root);
      if (normalized && ["user", "assistant", "tool"].includes(messageRole(normalized))) unique.add(normalized);
    }
    // A turn marker elsewhere in the document must not suppress role-only
    // messages. Prefer the role nodes and normalize nested turn wrappers once.
    const roles = root.querySelectorAll?.(MESSAGE_SELECTOR) || [];
    const candidates = roles.length ? roles : root.querySelectorAll?.(ROOT_SELECTOR) || [];
    candidates.forEach((node) => {
      const normalized = normalizeRoot(node);
      if (normalized && ["user", "assistant", "tool"].includes(messageRole(normalized))) {
        unique.add(normalized);
      }
    });

    return Array.from(unique).sort((a, b) => {
      if (a === b) return 0;
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1;
    });
  }

  function messageRole(root) {
    if (adapter) return adapter.role(root);
    return (
      root.getAttribute("data-message-author-role") ||
      root.getAttribute("data-content-search-unit-key")?.split(":").at(-1) ||
      root.querySelector("[data-message-author-role]")?.getAttribute(
        "data-message-author-role"
      ) ||
      root.getAttribute("data-turn") ||
      "unknown"
    );
  }

  function cssEscape(value) {
    if (globalThis.CSS?.escape) {
      return CSS.escape(String(value));
    }
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function locatorForRoot(root, ordinal) {
    if (adapter) return adapter.locator(root, ordinal);
    if (root.matches(UNIT_SELECTOR)) {
      const selected = root.querySelector("[data-chatgpt-selection-message-id]");
      const selectedId = selected?.getAttribute("data-chatgpt-selection-message-id");
      if (selectedId && !selectedId.includes("placeholder")) {
        return { id: selectedId, locator: { kind: "selection-message-id", value: selectedId, ordinal } };
      }
      const turn = root.closest("[data-turn-key]");
      const turnId = turn?.getAttribute("data-turn-key");
      if (messageRole(root) === "user" && turnId) {
        return { id: turnId, locator: { kind: "turn-key", value: turnId, ordinal } };
      }
      const ids = root.getAttribute("data-chatgpt-search-message-ids")?.trim().split(/\s+/);
      const id = ids?.find(value => value && !value.includes("placeholder"));
      if (id) return { id, locator: { kind: "unit-key",
        value: root.getAttribute("data-content-search-unit-key"), ordinal } };
      // Wait for a stable assistant identity rather than creating a second
      // reminder when a placeholder acquires its real message id.
      return { id: null, locator: { kind: "pending-message-id", value: "", ordinal } };
    }
    const messageNodes = [
      ...(root.matches?.("[data-message-id]") ? [root] : []),
      ...root.querySelectorAll("[data-message-id]")
    ];
    const messageNode = messageNodes.find(
      (node) =>
        !String(node.getAttribute("data-message-id")).includes("placeholder")
    );
    const messageId = messageNode?.getAttribute("data-message-id");
    if (messageId) {
      return {
        id: messageId,
        locator: {
          kind: "message-id",
          value: messageId,
          ordinal
        }
      };
    }

    if (
      messageNodes.some((node) =>
        String(node.getAttribute("data-message-id")).includes("placeholder")
      )
    ) {
      return {
        id: null,
        locator: {
          kind: "pending-message-id",
          value: "",
          ordinal
        }
      };
    }

    const turnId =
      root.getAttribute("data-turn-id") ||
      root.querySelector("[data-turn-id]")?.getAttribute("data-turn-id");
    if (turnId) {
      return {
        id: turnId,
        locator: {
          kind: "turn-id",
          value: turnId,
          ordinal
        }
      };
    }

    const testId =
      root.getAttribute("data-testid") ||
      root
        .querySelector("[data-testid^='conversation-turn-']")
        ?.getAttribute("data-testid");
    if (testId) {
      return {
        id: testId,
        locator: {
          kind: "test-id",
          value: testId,
          ordinal
        }
      };
    }

    const role = messageRole(root);
    return {
      id: `ordinal:${role}:${ordinal}`,
      locator: {
        kind: "ordinal",
        value: String(ordinal),
        ordinal
      }
    };
  }

  function registerRoots() {
    registeredRoots = collectRoots(document);
    let previousId = null;

    registeredRoots.forEach((root, ordinal) => {
      const located = locatorForRoot(root, ordinal);
      rootMeta.set(root, {
        id: located.id,
        locator: located.locator,
        ordinal,
        parentId: previousId
      });
      if (located.id) {
        previousId = located.id;
      }
    });

    return registeredRoots;
  }

  function messageText(root, role) {
    if (adapter) return adapter.text(root);
    if (root.matches(UNIT_SELECTOR)) {
      const content = root.querySelector(role === "user"
        ? "[data-user-message-bubble]"
        : '[data-markdown-text-style="assistant-message"]');
      // Never include the role heading, thinking UI or action buttons.
      return cleanText(content?.textContent);
    }
    const roleNode =
      (root.getAttribute("data-message-author-role") === role ? root : null) ||
      root.querySelector(`[data-message-author-role="${cssEscape(role)}"]`);
    if (!roleNode) {
      return "";
    }

    const contentNode =
      (role === "user"
        ? roleNode.querySelector(".whitespace-pre-wrap")
        : roleNode.querySelector(".markdown")) ||
      roleNode.querySelector("[data-message-content]") ||
      roleNode;

    return cleanText(contentNode.textContent);
  }

  function lastRoot() {
    return registeredRoots[registeredRoots.length - 1] || null;
  }

  function isLastAssistantStreaming(root, role) {
    if (adapter) return role === "assistant" && root === lastRoot() && Boolean(adapter.streaming(root));
    return (
      role === "assistant" &&
      root === lastRoot() &&
      Boolean(
        document.querySelector(STOP_SELECTOR)
      )
    );
  }

  function extractMessage(root) {
    let meta = rootMeta.get(root);
    if (!meta) {
      registerRoots();
      meta = rootMeta.get(root);
    }
    if (!meta) {
      return null;
    }

    const latestLocated = locatorForRoot(root, meta.ordinal);
    if (latestLocated.id !== meta.id) {
      registerRoots();
      meta = rootMeta.get(root);
    }
    if (!meta?.id) {
      return null;
    }

    const role = messageRole(root);
    if (!["user", "assistant", "tool"].includes(role)) {
      return null;
    }

    return {
      id: meta.id,
      role,
      text: messageText(root, role),
      parentId: meta.parentId,
      locator: meta.locator,
      url: location.href,
      streaming: isLastAssistantStreaming(root, role),
      capturedAt: Date.now()
    };
  }

  function signature(message) {
    return [
      message.role,
      message.parentId || "",
      message.text,
      Number(message.streaming)
    ].join("\u001f");
  }

  // The stop control often lives outside <main>, which is the observed message
  // subtree. Check only while the final assistant turn is streaming so its
  // transition to complete is captured even without another message mutation.
  function trackStreamCompletion() {
    const root = lastRoot();
    const meta = root && rootMeta.get(root);
    const streaming = meta && messageRole(root) === "assistant" &&
      sentSignatures.get(meta.id)?.endsWith("\u001f1");
    if (!streaming) {
      clearTimeout(streamCheckTimer);
      streamCheckTimer = null;
      return;
    }
    if (streamCheckTimer) return;
    streamCheckTimer = setTimeout(() => {
      streamCheckTimer = null;
      if (location.href === lastHref) {
        const current = lastRoot();
        scheduleRoot(current, isLastAssistantStreaming(current, "assistant") ? FLUSH_DELAY_MS : 80);
      }
    }, 450);
  }

  function sessionPayload(messages = []) {
    return {
      conversationId: conversationIdFromUrl(),
      url: location.href,
      title: compactTitle(),
      visible: document.visibilityState === "visible",
      messages
    };
  }

  async function send(type, payload) {
    try {
      return await chrome.runtime.sendMessage({ type, payload });
    } catch (error) {
      if (!String(error).includes("Extension context invalidated")) {
        console.debug("[Session Graph]", error);
      }
      return null;
    }
  }

  function cancelCaptureRetries() {
    captureGeneration++;
    for (const timer of captureRetries) clearTimeout(timer);
    captureRetries.clear();
  }

  // Signatures suppress duplicate DOM mutations while the worker is writing.
  // Only an acknowledgement (including durable offline queueing) ends delivery.
  async function sendCapture(type, payload, attempt = 0, generation = captureGeneration) {
    const reply = await send(type, payload);
    if (reply?.ok || !payload.conversationId || !payload.messages.length ||
        generation !== captureGeneration || !alive()) return;
    const current = msg => sentSignatures.get(msg.id) === signature(msg);
    if (attempt >= 5) {
      for (const msg of payload.messages) if (current(msg)) sentSignatures.delete(msg.id);
      return;
    }
    const timer = setTimeout(() => {
      captureRetries.delete(timer);
      if (generation !== captureGeneration || !alive() ||
          conversationIdFromUrl() !== payload.conversationId) return;
      const messages = payload.messages.filter(current);
      if (messages.length) void sendCapture(type, { ...payload, messages }, attempt + 1, generation);
    }, 1000 * 2 ** attempt);
    captureRetries.add(timer);
  }

  async function fullSnapshot(baseline = false) {
    if (adapter?.lazyHistory && conversationIdFromUrl()) {
      if (baseline) historyUntil = sentAt ? 0 : performance.now() + HISTORY_WINDOW_MS;
      else baseline = drawingHistory();
    }
    const roots = registerRoots();
    const messages = roots.map(root => {
      const message = extractMessage(root);
      return message && belongsHere(root, message) ? message : null;
    }).filter(Boolean);
    messages.forEach((message) => {
      sentSignatures.set(message.id, signature(message));
    });
    await sendCapture("SG_SESSION_SNAPSHOT", { ...sessionPayload(messages), baseline });
    trackStreamCompletion();
  }

  function scheduleFlush(delay = FLUSH_DELAY_MS) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flushPending, delay);
  }

  function scheduleRoot(root, delay) {
    if (root) {
      if (!rootMeta.has(root)) {
        needsReregister = true;
      }
      pendingRoots.add(root);
    }
    scheduleFlush(delay);
  }

  async function flushPending() {
    flushTimer = null;

    if (location.href !== lastHref) {
      const baseline = baselineAfterNavigation(lastHref);
      lastHref = location.href;
      pendingRoots.clear();
      cancelCaptureRetries();
      sentSignatures.clear();
      needsReregister = false;
      await fullSnapshot(baseline);
      return;
    }

    if (needsReregister) {
      registerRoots();
      needsReregister = false;
    }

    const messages = [];
    for (const root of pendingRoots) {
      const message = extractMessage(root);
      if (!message || !belongsHere(root, message)) {
        continue;
      }
      const nextSignature = signature(message);
      if (sentSignatures.get(message.id) === nextSignature) {
        continue;
      }
      sentSignatures.set(message.id, nextSignature);
      messages.push(message);
    }
    pendingRoots.clear();

    if (messages.length) {
      await sendCapture("SG_MESSAGE_BATCH", { ...sessionPayload(messages), ...(drawingHistory() && { baseline: true }) });
    }
    trackStreamCompletion();
  }

  function rootsWithin(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }
    const roots = new Set();
    const direct = normalizeRoot(node);
    if (direct) {
      roots.add(direct);
    }
    collectRoots(node).forEach((root) => roots.add(root));
    return Array.from(roots);
  }

  function handleMutations(mutations) {
    let foundMessageMutation = false;
    let structureChanged = false;
    let streamStateChanged = false;

    for (const mutation of mutations) {
      const targetRoot = normalizeRoot(
        mutation.target.nodeType === Node.ELEMENT_NODE
          ? mutation.target
          : mutation.target.parentElement
      );
      if (targetRoot) {
        scheduleRoot(targetRoot);
        foundMessageMutation = true;
      }

      mutation.addedNodes.forEach((node) => {
        const roots = rootsWithin(node);
        if (roots.length) {
          structureChanged = true;
          foundMessageMutation = true;
          roots.forEach(root => scheduleRoot(root));
        }
        if (
          node.nodeType === Node.ELEMENT_NODE &&
          (node.matches?.(
            '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]'
          ) ||
            node.querySelector?.(
              '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]'
            ))
        ) {
          streamStateChanged = true;
        }
      });

      mutation.removedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE && node.matches?.(ROOT_SELECTOR)) {
          structureChanged = true;
        }
        if (
          node.nodeType === Node.ELEMENT_NODE &&
          (node.matches?.(
            '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]'
          ) ||
            node.querySelector?.(
              '[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="停止"]'
            ))
        ) {
          streamStateChanged = true;
        }
      });
    }

    if (structureChanged) {
      needsReregister = true;
      scheduleRoot(lastRoot());
    } else if (!foundMessageMutation && streamStateChanged) {
      scheduleRoot(lastRoot());
    }

    if (location.href !== lastHref) {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flushPending, 80);
    }
  }

  function selectorFromLocator(locator) {
    if (!locator) {
      return null;
    }
    const value = cssEscape(locator.value);
    if (locator.kind === "message-id") {
      return `[data-message-id="${value}"], [data-chatgpt-selection-message-id="${value}"]`;
    }
    if (locator.kind === "selection-message-id") return `[data-chatgpt-selection-message-id="${value}"]`;
    if (locator.kind === "turn-key") return `[data-turn-key="${value}"] [data-content-search-unit-key$=":user"]`;
    if (locator.kind === "unit-key") return `[data-content-search-unit-key="${value}"]`;
    if (locator.kind === "turn-id") {
      return `[data-turn-id="${value}"]`;
    }
    if (locator.kind === "test-id") {
      return `[data-testid="${value}"]`;
    }
    return null;
  }

  function findMessageElement(node) {
    if (adapter) return adapter.findMessage(node);
    const locatorSelector = selectorFromLocator(node.locator);
    let element = locatorSelector
      ? document.querySelector(locatorSelector)
      : null;

    if (!element && node.messageId) {
      const id = cssEscape(node.messageId);
      element = document.querySelector(
        `[data-message-id="${id}"], [data-chatgpt-selection-message-id="${id}"], [data-turn-id="${id}"], [data-turn-key="${id}"], [data-testid="${id}"]`
      );
    }

    if (!element && Number.isInteger(node.locator?.ordinal)) {
      element = collectRoots(document)[node.locator.ordinal] || null;
    }

    return normalizeRoot(element) || element;
  }

  function revealElement(element) {
    element.scrollIntoView({
      // A background tab may never run the animation, so place the reply at once when the tab is hidden.
      behavior: document.hidden ? "instant" : "smooth",
      block: "center",
      inline: "nearest"
    });
    element.animate(
      [
        { outline: "0 solid rgba(16,185,129,0)" },
        { outline: "4px solid rgba(16,185,129,.72)" },
        { outline: "0 solid rgba(16,185,129,0)" }
      ],
      { duration: 1500, easing: "ease-out" }
    );
  }

  function scrollToMessage(node) {
    const existing = findMessageElement(node);
    if (existing) {
      revealElement(existing);
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      const target = document.querySelector("main") || document.body;
      const timeoutId = setTimeout(() => {
        waitObserver.disconnect();
        resolve(false);
      }, 10000);
      const waitObserver = new MutationObserver(() => {
        const element = findMessageElement(node);
        if (!element) {
          return;
        }
        clearTimeout(timeoutId);
        waitObserver.disconnect();
        revealElement(element);
        resolve(true);
      });
      waitObserver.observe(target, { childList: true, subtree: true });
    });
  }

  function handleRuntimeMessage(message, _sender, sendResponse) {
    if (message?.type === "SG_CAPTURE_SNAPSHOT") {
      fullSnapshot(true)
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type !== "SG_SCROLL_TO_MESSAGE") {
      return false;
    }
    scrollToMessage(message.node || {})
      .then((found) => sendResponse({ ok: true, found }))
      .catch((error) =>
        sendResponse({ ok: false, found: false, error: error.message })
      );
    return true;
  }
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);

  function sendMeta() {
    send("SG_SESSION_META", sessionPayload([]));
  }

  function attachObserver() {
    if (observer) {
      observer.disconnect();
    }
    const target = document.querySelector("main") || document.body;
    if (!target) {
      return;
    }
    observedTarget = target;
    observer = new MutationObserver(handleMutations);
    observer.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-message-id", "data-turn-id", "data-testid", "data-message-author-role",
        "data-content-search-unit-key", "data-turn-key", "data-chatgpt-selection-message-id",
        "data-chatgpt-search-message-ids", ...(adapter?.attributes || [])]
    });
  }

  function checkObservation() {
    const target = document.querySelector("main") || document.body;
    const replaced = target && target !== observedTarget;
    const navigated = location.href !== lastHref;
    if (!replaced && !navigated) return;
    if (replaced) attachObserver();
    let baseline = false;
    if (navigated) {
      baseline = baselineAfterNavigation(lastHref);
      lastHref = location.href;
      pendingRoots.clear();
      cancelCaptureRetries();
      sentSignatures.clear();
      needsReregister = false;
    }
    // Only a replaced message container or SPA navigation needs a full scan.
    // Ordinary stream updates continue through the narrow observer.
    fullSnapshot(navigated ? baseline : false).catch(() => {});
  }

  function arm() {
    if (observer) {
      return;
    }
    attachObserver();
    document.addEventListener("visibilitychange", sendMeta);
    window.addEventListener("focus", sendMeta);
    healthTimer = setInterval(checkObservation, 1200);
    fullSnapshot(true);
  }

  function start() {
    const begun = performance.now();
    const tryArm = () => {
      if (observer) {
        return true;
      }
      // New chats start empty. Observe them immediately, but let existing
      // conversations load their initial history before establishing a baseline.
      const emptyNewChat = (adapter ? adapter.isNewChat() : location.pathname === "/") &&
        Boolean(document.querySelector("main"));
      const hasMessages = Boolean(document.querySelector(
        `${ROOT_SELECTOR}, ${MESSAGE_SELECTOR}`
      ));
      if (emptyNewChat || hasMessages || performance.now() - begun >= BOOT_FALLBACK_MS) {
        if (bootTimer) {
          clearInterval(bootTimer);
          bootTimer = null;
        }
        arm();
        return true;
      }
      return false;
    };

    if (tryArm()) {
      return;
    }
    bootTimer = setInterval(tryArm, BOOT_POLL_MS);
  }

  currentRuntime.dispose = () => {
    cancelCaptureRetries();
    observer?.disconnect();
    observer = null;
    if (flushTimer) clearTimeout(flushTimer);
    if (streamCheckTimer) clearTimeout(streamCheckTimer);
    if (healthTimer) clearInterval(healthTimer);
    if (bootTimer) clearInterval(bootTimer);
    document.removeEventListener("visibilitychange", sendMeta);
    window.removeEventListener("focus", sendMeta);
    document.removeEventListener("submit", rememberNewChatSend, true);
    document.removeEventListener("click", rememberNewChatSend, true);
    document.removeEventListener("keydown", rememberNewChatSend, true);
    try {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    } catch {}
  };
  start();
})();
