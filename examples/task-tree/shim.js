// Stands in for the browser extension and the local service, so the real task tree page runs from made-up data.
// Nothing here can reach a real extension, account, model or local service.
(() => {
  const query = new URLSearchParams(location.search);
  window.SG_LANG = query.get("lang") || (navigator.language.startsWith("zh") ? "zh" : "en");
  // opening: the 24 chats fly in. drag: move a card by hand. free: straight to the tree.
  window.SG_SCENE = query.get("scene") || (matchMedia("(prefers-reduced-motion: reduce)").matches ? "free" : "opening");
  document.documentElement.lang = window.SG_LANG === "zh" ? "zh-CN" : "en";
  localStorage.setItem("sg-main-view", "tree");
  const mem = { "ctg:taskquay:v1": { token: "demo" } };
  const pick = keys => keys == null ? { ...mem } : typeof keys === "string" ? (keys in mem ? { [keys]: mem[keys] } : {}) :
    Array.isArray(keys) ? Object.fromEntries(keys.filter(k => k in mem).map(k => [k, mem[k]])) :
    Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in mem ? mem[k] : d]));
  const ev = { addListener() {}, removeListener() {}, hasListener: () => false };
  const area = { get: async k => pick(k), set: async v => { Object.assign(mem, v); }, remove: async k => { for (const x of [].concat(k)) delete mem[x]; }, getKeys: async () => Object.keys(mem), onChanged: ev };
  const core = import("/demo/core.js");
  window.chrome = {
    runtime: { id: "demo", getURL: p => new URL(p, location.href).href, getManifest: () => ({ version: "demo" }), sendMessage: async m => (await core).handle(m), onMessage: ev, connect: () => ({ onMessage: ev, onDisconnect: ev, postMessage() {}, disconnect() {} }) },
    storage: { local: area, session: area, sync: area, onChanged: ev },
    tabs: { create: async () => {}, query: async () => [], onUpdated: ev, onActivated: ev, onRemoved: ev },
    permissions: { request: async () => false, contains: async () => true, onAdded: ev, onRemoved: ev }, windows: { getCurrent: async () => ({ id: 1 }) } };
  window.EventSource = class extends EventTarget {
    constructor() { super(); core.then(c => { this.off = c.listen(row => { const e = new Event("row"); e.data = JSON.stringify(row); this.dispatchEvent(e); }); this.onopen?.(); }); }
    close() { this.off?.(); }
  };
  const real = window.fetch.bind(window), json = v => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  window.fetch = async (u, o) => {
    const url = new URL(u, location.href);
    if (url.origin !== location.origin || url.pathname === "/graph-ui") { const answer = (await core).read(url); if (answer) return json(answer); }
    if (url.origin !== location.origin) return json({ ok: true, ticket: "demo", cards: [], items: [] });
    return real(u, o);
  };
})();
