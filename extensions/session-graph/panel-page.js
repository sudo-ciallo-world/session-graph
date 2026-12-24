(() => {
  const PANEL_PAGE_VERSION = 20;
  if (globalThis.__sgPanelPageVersion === PANEL_PAGE_VERSION || window.top !== window) return;
  globalThis.__sgPanelPageCleanup?.();
  globalThis.__sgPanelPage = true;
  globalThis.__sgPanelPageVersion = PANEL_PAGE_VERSION;
  // An extension reload leaves the previous content script running in its old
  // isolated world. Older versions re-append their host as soon as it leaves
  // the DOM, and each re-append loads another full sidebar. So retire those
  // hosts in place instead of removing them: drop the iframe (which unloads
  // that sidebar) and keep an inert, hidden element connected.
  document.querySelectorAll("[data-sg-page-panel-host]").forEach(retireHost);
  document.querySelectorAll("[data-sg-page-panel-style]").forEach(node => node.remove());
  delete document.documentElement?.dataset.sgPagePanel;
  document.querySelectorAll("[data-sg-panel-prompt]").forEach(node => node.remove());
  // A page-owned surface needs no sidePanel.open user gesture and is already
  // mounted when returning to a loaded tab. Never wait for the worker to paint it.
  let host, frame;
  let nativeVisible = false;
  let dismissed = false;
  let disposed = false;
  let firstMountedMs = null;
  let mountCount = 0;
  let recoveryCount = 0;
  let layoutStyle = null;
  let previousPanelWidth = null;
  let appliedWidth = null;
  const extensionOrigin = `chrome-extension://${chrome.runtime.id}`;
  function retireHost(node) {
    node.removeAttribute("data-sg-page-panel-host");
    node.setAttribute("data-sg-page-panel-retired", "");
    if (node.shadowRoot) node.shadowRoot.replaceChildren(Object.assign(document.createElement("style"), {
      textContent: ":host { display:none !important; }"
    }));
    else node.remove();
  }
  // After a reload this script's context is invalidated: chrome.runtime.id is gone.
  const contextAlive = () => {
    try { return Boolean(chrome.runtime?.id); } catch { return false; }
  };
  const PANEL_WIDTH_VAR = "--sg-page-panel-width";
  // Claude pins its header and artifact pane to the viewport, so body padding
  // cannot move them. There the narrowed body becomes their containing block,
  // and the panel host lives outside body so it stays on the viewport edge.
  const CLAUDE_PAGE = /(^|\.)claude\.ai$/.test(location.hostname);
  const isExcludedUrl = () => CLAUDE_PAGE && location.pathname.startsWith("/artifact");
  const hostParent = () => CLAUDE_PAGE ? document.documentElement : document.body;
  const containLayout = () => {
    const root = document.scrollingElement || document.documentElement;
    return CLAUDE_PAGE && root.scrollHeight <= root.clientHeight + 1;
  };
  const started = performance.now();
  const cleanups = [];
  const listen = (target, event, fn) => {
    target.addEventListener(event, fn);
    cleanups.push(() => target.removeEventListener(event, fn));
  };
  let observedLocation = location.href;
  const refreshLocation = () => {
    const next = location.href;
    if (next === observedLocation) return;
    observedLocation = next;
    update();
  };
  listen(window, "popstate", refreshLocation);
  listen(window, "hashchange", refreshLocation);
  // ChatGPT changes conversations with history.pushState without emitting a
  // navigation event. Poll for those SPA location changes as well.
  const locationTimer = setInterval(() => {
    if (!contextAlive()) retire();
    else refreshLocation();
  }, 250);
  cleanups.push(() => clearInterval(locationTimer));
  function ensureLayoutStyle() {
    if (layoutStyle?.isConnected) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    layoutStyle = document.createElement("style");
    layoutStyle.setAttribute("data-sg-page-panel-style", "");
    layoutStyle.textContent = `
      html[data-sg-page-panel="open"] body {
        padding-right: var(${PANEL_WIDTH_VAR}, 380px) !important;
        box-sizing: border-box !important;
      }
      html[data-sg-page-panel="open"][data-sg-page-panel-layout="contain"] body {
        padding-right: 0 !important;
        width: calc(100% - var(${PANEL_WIDTH_VAR}, 380px)) !important;
        min-width: 0 !important;
        max-width: none !important;
        min-height: 100vh !important;
        margin-right: 0 !important;
        contain: layout !important;
      }
      html[data-sg-page-panel="open"] .stage-layout {
        width: 100% !important;
        max-width: 100% !important;
        min-width: 0 !important;
        box-sizing: border-box !important;
      }
      html[data-sg-page-panel="open"] #main {
        max-width: 100% !important;
        min-width: 0 !important;
        box-sizing: border-box !important;
      }
      html[data-sg-page-panel="open"] [data-app-shell-frame] {
        width: calc((100vw - var(${PANEL_WIDTH_VAR}, 380px)) /
          var(--codex-window-zoom, 1) - var(--debug-panel-width, 0px)) !important;
        min-width: 0 !important;
      }
      html[data-sg-page-panel="open"] [data-app-shell-titlebar] {
        inset-inline-end: calc(var(${PANEL_WIDTH_VAR}, 380px) /
          var(--codex-window-zoom, 1)) !important;
      }
      html:fullscreen[data-sg-page-panel="open"] body,
      html[data-sg-page-panel="open"] body:fullscreen {
        padding-right: 0 !important;
        width: auto !important;
        contain: none !important;
      }
      html:fullscreen [data-sg-page-panel-host],
      body:fullscreen [data-sg-page-panel-host] {
        visibility: hidden !important;
      }`;
    parent.append(layoutStyle);
  }
  function restoreLayout() {
    const root = document.documentElement;
    if (!root) return;
    delete root.dataset.sgPagePanelLayout;
    if (previousPanelWidth === null) return;
    if (previousPanelWidth) root.style.setProperty(PANEL_WIDTH_VAR, previousPanelWidth);
    else root.style.removeProperty(PANEL_WIDTH_VAR);
    previousPanelWidth = null;
    appliedWidth = null;
  }
  function syncLayout(show) {
    ensureLayoutStyle();
    const root = document.documentElement;
    if (!root) return;
    if (!show) {
      restoreLayout();
      return;
    }
    if (previousPanelWidth === null) {
      previousPanelWidth = root.style.getPropertyValue(PANEL_WIDTH_VAR);
    }
    if (containLayout()) root.dataset.sgPagePanelLayout = "contain";
    else delete root.dataset.sgPagePanelLayout;
    const width = `${Math.round(Math.min(380, innerWidth * (innerWidth < 760 ? .85 : .4)))}px`;
    if (appliedWidth !== width) {
      root.style.setProperty(PANEL_WIDTH_VAR, width);
      appliedWidth = width;
    }
  }
  function mount() {
    if (disposed || !document.body || document.hidden || isExcludedUrl()) return;
    // Keep one page-owned iframe and reserve its measured width in ChatGPT's
    // layout. The host remains fixed so it can survive SPA rerenders.
    if (host?.isConnected) return;
    if (host) {
      hostParent().append(host);
      recoveryCount += 1;
      host.dataset.recoveryCount = String(recoveryCount);
      return;
    }
    host = null;
    frame = null;

    host = document.createElement("aside");
    host.setAttribute("data-sg-page-panel-host", "");
    host.setAttribute("aria-label", "Session Graph 当前分支侧栏");
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all:initial !important; position:fixed !important; top:0 !important;
        right:0 !important; bottom:0 !important; width:min(380px,40vw) !important;
        z-index:2147483600 !important; display:block !important;
        background:#f5f7f6 !important; border-left:1px solid #d8dfdb !important;
        box-sizing:border-box !important; color-scheme:light; }
      :host([hidden]) { display:none !important; }
      @media(max-width:759px) { :host { width:min(380px,85vw) !important; } }
      iframe { display:block; width:100%; height:100%; border:0; background:#f5f7f6; }
      .loading { position:absolute; inset:0; padding:24px 18px;
        font:13px "Segoe UI",sans-serif; color:#65716b; background:#f5f7f6; }
      .loading[hidden] { display:none; }`;
    const loading = document.createElement("div");
    loading.className = "loading";
    loading.textContent = "当前分支 · 正在读取本地任务";
    frame = document.createElement("iframe");
    const mountedHost = host;
    const mountedFrame = frame;
    frame.title = "Session Graph 当前打开对话分支";
    frame.src = chrome.runtime.getURL("sidepanel.html?embedded=1");
    frame.addEventListener("load", () => {
      loading.hidden = true;
      mountedHost.dataset.frameLoadedMs = String(Math.round(performance.now() - started));
      mountedFrame.contentWindow?.postMessage({
        type: "SG_PANEL_VISIBILITY",
        visible: !mountedHost.hidden,
        url: location.href
      }, extensionOrigin);
    });
    shadow.append(style, frame, loading);
    hostParent().append(host);
    const mountedMs = Math.round(performance.now() - started);
    firstMountedMs ??= mountedMs;
    mountCount += 1;
    host.dataset.mountedMs = String(mountedMs);
    host.dataset.firstMountedMs = String(firstMountedMs);
    host.dataset.mountCount = String(mountCount);
    host.dataset.recoveryCount = String(recoveryCount);
  }
  function update() {
    if (disposed) return;
    if (!contextAlive()) {
      retire();
      return;
    }
    // Hide for excluded pages (e.g. claude.ai/artifact*) or any fullscreen element.
    // Keep the iframe mounted if already opened so leaving fullscreen or navigating back restores it.
    const show = !isExcludedUrl() && !document.hidden && !document.fullscreenElement && !nativeVisible && !dismissed;
    if (show) mount();
    if (host) host.hidden = !show;
    if (show && host) document.documentElement.dataset.sgPagePanel = "open";
    else delete document.documentElement.dataset.sgPagePanel;
    syncLayout(show && Boolean(host));
    frame?.contentWindow?.postMessage({
      type: "SG_PANEL_VISIBILITY",
      visible: show,
      url: location.href
    }, extensionOrigin);
  }
  function checkNative() {
    const revision = nativeRevision;
    try {
      chrome.runtime.sendMessage({ type: "SG_PANEL_READY" }).then(response => {
        if (revision === nativeRevision && typeof response?.nativeVisible === "boolean") {
          nativeVisible = response.nativeVisible;
          update();
        }
      }).catch(() => {});
    } catch {}
  }
  let nativeRevision = 0;
  listen(document, "visibilitychange", () => {
    if (!document.hidden) { dismissed = false; checkNative(); }
    update();
  });
  listen(window, "resize", update);
  listen(document, "fullscreenchange", update);
  listen(window, "pageshow", () => { update(); checkNative(); });
  listen(window, "message", event => {
    if (event.source !== frame?.contentWindow || event.origin !== extensionOrigin) return;
    if (event.data?.type === "SG_EMBEDDED_PANEL_CONTEXT_REQUEST") {
      frame.contentWindow.postMessage({ type: "SG_PANEL_PAGE_CONTEXT", url: location.href }, extensionOrigin);
    }
    if (event.data?.type === "SG_EMBEDDED_PANEL_CLOSE") { dismissed = true; update(); }
    if (event.data?.type === "SG_EMBEDDED_PANEL_RENDERED" && host) {
      host.dataset.renderedMs = String(Math.round(performance.now() - started));
    }
  });
  const onMessage = message => {
    if (message?.type === "SG_PANEL_NATIVE_VISIBILITY") {
      nativeRevision++;
      nativeVisible = Boolean(message.visible);
      update();
    }
  };
  chrome.runtime.onMessage.addListener(onMessage);
  cleanups.push(() => chrome.runtime.onMessage.removeListener(onMessage));
  // Observe only direct root/body children: body replacement and host removal,
  // never ChatGPT's full subtree.
  let bootstrapObserver;
  let rootObserver;
  let hostObserver;
  let observedHostParent;
  let bodySizeObserver;
  function watchHost() {
    if (disposed || !document.body || observedHostParent === document.body) return;
    hostObserver?.disconnect();
    observedHostParent = document.body;
    hostObserver = new MutationObserver(() => {
      if (disposed) return;
      if (!host?.isConnected) {
        update();
        return;
      }
      // Layout is CSS-driven; unrelated ChatGPT body mutations need no
      // measurements or inline writes.
    });
    hostObserver.observe(document.body, { childList: true });
    // A Claude page can start empty and become a scrolling document later.
    if (CLAUDE_PAGE && typeof ResizeObserver === "function") {
      bodySizeObserver?.disconnect();
      bodySizeObserver = new ResizeObserver(() => {
        if (!disposed && document.documentElement?.dataset.sgPagePanel === "open") syncLayout(true);
      });
      bodySizeObserver.observe(document.body);
    }
  }
  function watchRoot() {
    if (disposed || !document.documentElement || rootObserver) return;
    rootObserver = new MutationObserver(() => {
      watchHost();
      update();
    });
    rootObserver.observe(document.documentElement, { childList: true });
    watchHost();
  }
  if (!document.documentElement) {
    bootstrapObserver = new MutationObserver(() => {
      if (!document.documentElement) return;
      bootstrapObserver.disconnect();
      watchRoot();
      update();
    });
    bootstrapObserver.observe(document, { childList: true });
  } else {
    watchRoot();
  }
  function stopWatching() {
    disposed = true;
    cleanups.forEach(fn => { try { fn(); } catch {} });
    cleanups.length = 0;
    bootstrapObserver?.disconnect();
    rootObserver?.disconnect();
    hostObserver?.disconnect();
    bodySizeObserver?.disconnect();
  }
  // Orphaned by an extension reload: stop everything and leave the page layout
  // to the new instance, which owns the shared root attributes now.
  function retire() {
    if (disposed) return;
    stopWatching();
    if (host) retireHost(host);
    layoutStyle?.remove();
    host = frame = layoutStyle = null;
  }
  globalThis.__sgPanelPageCleanup = () => {
    stopWatching();
    restoreLayout();
    layoutStyle?.remove();
    layoutStyle = null;
    host?.remove();
    delete document.documentElement?.dataset.sgPagePanel;
  };
  update();
  checkNative();
})();
