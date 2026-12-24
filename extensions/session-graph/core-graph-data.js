import { coreClient, subscribeCore } from "./core-client.js";

const client = coreClient();
// Same placeholder rules as sg-core ui-reads.mjs nameUntitled.
const PLACEHOLDER = new Set(["", "未命名节点", "未命名会话", "claude", "codex", "agy", "pi", "omp", "opencode", "gemini"]);
function sessionTitle(value) {
  const clean = typeof value === "string" ? value.replace(/^💤\s*/u, "").trim() : "";
  return PLACEHOLDER.has(clean.toLowerCase()) || /^[a-z]:\\.*\.(?:exe|cmd|bat|ps1)$/i.test(clean) ? "" : clean;
}
export function graphData(onSnapshot, onDelta) {
  let last, cancel;
  const read = async signal => {
    const state = await client.request("/graph-ui", { signal });
    last = state;
    return state;
  };
  function delta(change) {
    const graph = last?.graph, { id, entity, data } = change;
    if (!graph) return;
    if (entity === "nodes" || entity === "edges") {
      const table = graph[entity];
      if (data && !(entity === "nodes" && (data.visible === false || data.status === "completed"))) {
        const refs = table[id]?.auto?.messageRefs;
        // Keep the session name core filled in on the snapshot (ui-reads nameUntitled).
        const named = entity === "nodes" && !data.user?.title && !sessionTitle(data.auto?.title) ? table[id]?.auto?.title : "";
        table[id] = entity === "nodes" && (refs || named)
          ? { ...data, auto: { ...data.auto, ...(refs ? { messageRefs: refs } : {}), ...(named ? { title: named } : {}) } } : data;
      } else delete table[id];
    } else if (entity === "sessions") {
      if (data?.source === "herdr" && data.state !== "closed") graph.agentSessions[id] = { id, ...data };
      else delete graph.agentSessions[id];
      // 开着的网页对话（同 sg-core ui-reads.mjs openWebTab）。
      if (data?.source === "web" && data.state === "open" && data.webLastSeenAt) graph.tabToConversation = { ...graph.tabToConversation, [id]: id };
      else if (graph.tabToConversation?.[id]) { graph.tabToConversation = { ...graph.tabToConversation }; delete graph.tabToConversation[id]; }
      const card = data?.nodeId && graph.nodes[data.nodeId], title = sessionTitle(data?.title);
      if (card && title && !card.user?.title && !sessionTitle(card.auto?.title))
        graph.nodes[data.nodeId] = { ...card, auto: { ...card.auto, title } };
      if (data && !["closed", "unobserved"].includes(data.state)) {
        last.conversations[id] = { id, title: data.title, url: data.url, openTabs: [], messageCount: data.messageOrdinal ?? 0,
          pendingCount: graph.replyChecks[id] ? 1 : 0, binding: { taskId: data.nodeId } };
      } else delete last.conversations[id];
    } else if (entity === "meta") {
      if (id.startsWith("reply:")) {
        if (data && data.value) graph.replyChecks[id.slice(6)] = data.value;
        else delete graph.replyChecks[id.slice(6)];
      } else if (id.startsWith("refs:") && graph.nodes[id.slice(5)]) {
        const node = graph.nodes[id.slice(5)];
        graph.nodes[id.slice(5)] = { ...node, auto: { ...node.auto, messageRefs: data?.refs || [] } };
      } else if (id.startsWith("graph:") && Object.hasOwn(graph, id.slice(6))) graph[id.slice(6)] = data?.value;
      else if (id === "ctg:priority-settings:v1") last.priorityPreferences = data?.value?.preferenceText ?? "";
      else if (id === "ui:focus") graph.view = { ...graph.view, userFocusNodeId: data?.nodeId };
      else if (id === "ctg:inbox:v1") last.inbox = data?.value ?? { items: [] };
      else if (id.startsWith("inbox:")) {
        const items = last.inbox.items.filter(item => item.id !== id.slice(6));
        if (data && !data.removed) items.unshift(data);
        last.inbox = { ...last.inbox, items };
      }
    }
    last.seq = change.seq;
    onDelta(last, change);
  }
  return {
    read,
    connect() {
      cancel ??= subscribeCore({ client, stream: "graph",
        async snapshot(signal) { const state = await read(signal); onSnapshot(state); return state.seq; }, row: delta });
    },
    stop() { cancel?.(); cancel = null; },
  };
}

// 把一张已验收的卡拉回来。它原来的上级也收掉了时，挂到 parentId（用户当前选中的卡）下面。
export async function restoreAccepted(card, parentId = null) {
  let payload = { nodeId: card.id, expectedVersion: card.version };
  let outcome = await chrome.runtime.sendMessage({ type: "SG_RESTORE_ACCEPTED", payload });
  if (outcome?.error === "choose_parent") {
    if (!parentId) throw Error("它原来的上级也收掉了：先在图上选中一张卡当上级，再点拉回");
    payload = { ...payload, parentId };
    outcome = await chrome.runtime.sendMessage({ type: "SG_RESTORE_ACCEPTED", payload });
  }
  if (!outcome?.ok) throw Error(outcome?.error ?? "没拉回来");
}
