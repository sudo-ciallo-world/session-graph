// 2026-12-30: 「更多」菜单和它打开的一整块面板（左边导航，右边内容）。
// 设置、用量、完成历史、找回误验收以前各开各的窗，还会叠在一起，现在都住进这一块。
import { captureOrigin, sitesWithoutAccess } from "./web-capture-health.js";

const THEME_KEY = "sg-theme";
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* 只影响下次打开记不记得 */ } },
};

// 外观三态：样式表里只有「系统是深色就用这套」的写法，强制浅色 / 深色时改写那几条的条件。
const darkRules = [];
function collect(rules) {
  for (const rule of rules) {
    if (rule instanceof CSSMediaRule && /prefers-color-scheme:\s*dark/.test(rule.media.mediaText)) darkRules.push([rule, rule.media.mediaText]);
    else if (rule.styleSheet) { try { collect(rule.styleSheet.cssRules); } catch { /* 别处的样式表读不到就算了 */ } }
    else if (rule.cssRules) collect(rule.cssRules);
  }
}
export function applyTheme(theme) {
  if (!darkRules.length) for (const sheet of document.styleSheets) { try { collect(sheet.cssRules); } catch { /* 同上 */ } }
  for (const [rule, original] of darkRules) rule.media.mediaText = theme === "dark" ? "all" : theme === "light" ? "not all" : original;
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") { root.dataset.theme = theme; root.style.colorScheme = theme; }
  else { delete root.dataset.theme; root.style.colorScheme = ""; }
}

const SCOPE_HINT = {
  open: "开着的对话，加上等待中的和手动建的",
  all: "连对话已经关掉、还没做完的也列出来",
};

function segmented(group, attribute, pick) {
  const items = [...group.querySelectorAll(`[${attribute}]`)];
  group.addEventListener("click", event => {
    const item = event.target.closest(`[${attribute}]`);
    if (item) pick(item.getAttribute(attribute));
  });
  group.addEventListener("keydown", event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = items[(items.indexOf(document.activeElement) + step + items.length) % items.length];
    next.focus(); pick(next.getAttribute(attribute));
  });
  return value => {
    for (const item of items) {
      const on = item.getAttribute(attribute) === value;
      item.setAttribute("aria-checked", String(on));
      item.tabIndex = on ? 0 : -1;
    }
  };
}

export function installMoreMenu({ menu, viewFilter }) {
  const scope = menu.querySelector(".more-scope"), hint = menu.querySelector("#more-scope-hint");
  const paintScope = segmented(scope, "data-scope", value => {
    if (viewFilter.value === value) return;
    viewFilter.value = value;
    viewFilter.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
  });
  // 深链、搜索定位会直接改下拉的值，所以每次打开菜单都重读一遍。
  const sync = () => { paintScope(viewFilter.value); hint.textContent = SCOPE_HINT[viewFilter.value] || ""; };
  viewFilter.addEventListener("change", sync);
  const paintTheme = segmented(menu.querySelector(".more-theme"), "data-theme-pick", value => {
    store.set(THEME_KEY, value); applyTheme(value); paintTheme(value);
  });
  const theme = store.get(THEME_KEY) || "system";
  if (theme !== "system") applyTheme(theme);
  paintTheme(theme); sync();
  return { sync };
}

// 浏览器没放行的聊天网站各占一行，点了就弹浏览器自己的授权框；都放行了这一块不出现。
export function installCaptureAccess({ menu, permissions }) {
  const block = menu.querySelector(".more-access");
  if (!permissions?.contains) return { sync: async () => {} };
  async function sync() {
    const sites = await sitesWithoutAccess(permissions);
    block.hidden = !sites.length;
    block.replaceChildren(...sites.map(site => {
      const button = document.createElement("button");
      button.type = "button"; button.className = "more-access-row";
      const name = document.createElement("span"), action = document.createElement("b");
      name.textContent = site.optional ? `${site.name} 网页的对话还没接进来` : `${site.name} 网页的对话读不到了`;
      action.textContent = "允许读取";
      button.append(name, action);
      button.addEventListener("click", async () => {
        const allowed = await permissions.request({ origins: [captureOrigin(site.host)] }).catch(() => false);
        if (allowed) await sync(); else action.textContent = "没有授权，再试一次";
      });
      return button;
    }));
  }
  permissions.onAdded?.addListener(sync); permissions.onRemoved?.addListener(sync);
  sync().catch(() => {});
  return { sync };
}

export function installMorePanel({ drawer, closeButton, title, subtitle }) {
  const tabs = [...drawer.querySelectorAll("[data-more-tab]")];
  const pages = new Map([...drawer.querySelectorAll("[data-more-page]")].map(page => [page.dataset.morePage, page]));
  const shown = new Map(), hidden = new Map(), opened = [];
  const behind = [...document.querySelectorAll(".topbar, .workspace")];
  let current = "", returnTo = null;
  const fire = (map, id) => { for (const fn of map.get(id) || []) fn(); };
  const add = (map, id, fn) => map.set(id, [...(map.get(id) || []), fn]);

  function show(id) {
    if (!pages.has(id)) id = tabs[0].dataset.moreTab;
    const wasHidden = drawer.hidden;
    if (wasHidden) {
      returnTo = document.activeElement?.closest?.("#toolbar-more") ? document.querySelector("#toolbar-more > summary") : document.activeElement;
      drawer.hidden = false;
      for (const element of behind) element.inert = true;
      for (const fn of opened) fn();
    }
    if (current === id && !wasHidden) return;
    const previous = current; current = id;
    for (const [key, page] of pages) page.hidden = key !== id;
    for (const tab of tabs) {
      const on = tab.dataset.moreTab === id;
      tab.setAttribute("aria-current", on ? "page" : "false");
      if (on) { title.textContent = tab.dataset.title || tab.textContent.trim(); subtitle.textContent = tab.dataset.subtitle || ""; }
    }
    pages.get(id).closest(".more-body").scrollTop = 0;
    if (previous && previous !== id) fire(hidden, previous);
    fire(shown, id);
    if (wasHidden && !drawer.contains(document.activeElement)) closeButton.focus({ preventScroll: true });
  }
  function close() {
    if (drawer.hidden) return;
    const id = current; current = "";
    drawer.hidden = true;
    for (const element of behind) element.inert = false;
    fire(hidden, id);
    returnTo?.focus?.({ preventScroll: true });
  }
  for (const tab of tabs) tab.addEventListener("click", () => show(tab.dataset.moreTab));
  closeButton.addEventListener("click", close);
  drawer.addEventListener("pointerdown", event => { if (event.target === drawer) close(); });
  drawer.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape" && !event.isComposing) close();
  });
  return {
    show, close, onOpen: fn => opened.push(fn),
    get page() { return drawer.hidden ? "" : current; },
    // 给「完成历史」「找回误验收」用：内容由各自的模块画，开关和导航归面板。
    host: (id, trigger) => {
      trigger?.addEventListener("click", () => show(id));
      return { root: pages.get(id), open: () => show(id), close,
        onShow: fn => add(shown, id, fn), onHide: fn => add(hidden, id, fn) };
    },
  };
}
