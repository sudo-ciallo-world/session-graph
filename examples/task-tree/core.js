// A tiny in-page replacement for the local service. It keeps one graph in memory, applies the same graph-core
// functions as the real one and sends the same change rows.
import { applySemanticPatch, createUserNode, deleteUserNode, moveUserNode, patchUserNode, restoreDeletedNode } from "/graph-core.js";
import { applyManualNodeDrop } from "/priority-core.js";
import { updateAcceptance } from "/acceptance-core.js";
import { conversations, dragGraph, finishedCards, fullGraph, modelRoles, openingGraph, reopenedCard, usageRows, wronglyClosed } from "./data.js";

let graph = ({ opening: openingGraph, drag: dragGraph }[globalThis.SG_SCENE] || fullGraph)(), seq = 1;
const listeners = new Set();
export const snapshot = () => structuredClone({ seq, graph, conversations: conversations(), inbox: { version: 1, items: [] }, priorityPreferences: "" });
export const listen = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const current = () => graph;

// Same change stream as the service: one row per changed card, edge or graph field.
export function commit(change) {
  const before = graph, next = structuredClone(graph), result = change(next);
  graph = result?.nodes ? result : next;
  const send = row => { row.seq = ++seq; for (const fn of listeners) fn(structuredClone(row)); };
  for (const entity of ["nodes", "edges"])
    for (const id of new Set([...Object.keys(before[entity]), ...Object.keys(graph[entity])]))
      if (JSON.stringify(before[entity][id]) !== JSON.stringify(graph[entity][id])) {
        send({ entity, id, data: graph[entity][id] ?? null });
        // Like the service, the chats behind a card travel in their own row.
        const refs = graph[entity][id]?.auto?.messageRefs;
        if (entity === "nodes" && before.nodes[id] && JSON.stringify(before.nodes[id].auto?.messageRefs) !== JSON.stringify(refs)) send({ entity: "meta", id: `refs:${id}`, data: { refs } });
      }
  for (const key of Object.keys(graph))
    if (!["nodes", "edges"].includes(key) && JSON.stringify(before[key]) !== JSON.stringify(graph[key])) send({ entity: "meta", id: `graph:${key}`, data: { value: graph[key] } });
}
// What a model update does in the real service. Fields the user set by hand are kept.
export const modelUpdate = patch => commit(g => applySemanticPatch(g, patch).graph);
const drops = {};
// The page sends the same messages it sends to the extension. Each one runs the matching graph-core function.
const actions = {
  SG_SET_ACCEPTANCE: p => { commit(g => { updateAcceptance(g, p.changes); }); },
  SG_REPARENT_NODE: p => { commit(g => applyManualNodeDrop(g, p).graph); drops[p.mutationKey] = p.mutationVersion; },
  SG_GET_DROP_RECEIPT: p => ({ version: drops[p.key] }),
  SG_PATCH_NODE: p => run(g => patchUserNode(g, p.nodeId, p.patch)),
  SG_CREATE_NODE: p => run(g => createUserNode(g, p)),
  SG_MOVE_NODE: p => run(g => moveUserNode(g, p.nodeId, p.direction)),
  SG_DELETE_NODE: p => run(g => deleteUserNode(g, p.nodeId)),
  SG_UNDELETE_NODE: p => run(g => restoreDeletedNode(g, p.undo)),
  SG_RESTORE_ACCEPTED: p => { bringBack(p.nodeId); },
  SG_MODELS_GET: () => ({ roles: models }),
  SG_MODELS_SET: ({ role, ...option }) => ({ role: Object.assign(models[role], option) }),
  SG_AGENT_CLOSURE_RECOVERY: p => {
    if (p.action !== "restore") return { candidates: lost };
    const ids = p.candidates.map(item => item.nodeId);
    commit(g => { for (const item of lost) if (ids.includes(item.nodeId)) g.nodes[item.nodeId] = reopenedCard({ id: item.nodeId, type: "Task", title: item.title, parentId: "trip" }); });
    lost = lost.filter(item => !ids.includes(item.nodeId));
    return { restored: ids };
  },
};
// The pages behind the More button.
let finished = finishedCards(), lost = wronglyClosed();
const models = modelRoles();
function bringBack(id) {
  const done = finished.find(item => item.id === id);
  if (done) finished = finished.filter(item => item !== done);
  commit(g => { if (done) g.nodes[id] = reopenedCard(done); else updateAcceptance(g, [{ nodeId: id, accepted: false }]); });
}
// Cards the visitor has just marked done come first, then the made-up older ones.
function finishedPage(query) {
  const chats = conversations();
  const mine = Object.values(graph.nodes).filter(node => node.user?.accepted).map(node => {
    const chat = node.auto.messageRefs?.[0]?.conversationId || "", parentId = node.user.parentId ?? node.auto.parentId;
    return { id: node.id, version: 1, type: node.type, title: node.user.title || node.auto.title, summary: "", acceptedAt: node.user.acceptedAt, completedBy: "", parentId,
      parentTitle: graph.nodes[parentId]?.auto.title || "", conversationId: chat.replace("chatgpt:", ""), conversationTitle: chats[chat]?.title || "", createdBy: "semantic" };
  });
  const text = query.trim().toLowerCase();
  const cards = [...mine, ...finished].filter(item => !text || `${item.title} ${item.conversationTitle}`.toLowerCase().includes(text));
  return { cards: cards.sort((a, b) => b.acceptedAt - a.acceptedAt), next: null };
}
export function read(url) {
  if (url.pathname === "/graph-ui") return snapshot();
  if (url.pathname === "/usage") return { rows: usageRows() };
  if (url.pathname === "/cards/finished") return finishedPage(url.searchParams.get("q") || "");
  return null;
}
function run(change) {
  let extra;
  commit(g => { const { graph: next, ...rest } = change(g); extra = rest; return next; });
  return extra;
}
export async function handle({ type, payload = {} }) {
  const ok = { ok: true, items: [], tasks: [], goals: [], state: {} };
  try { return { ...ok, ...actions[type]?.(payload) }; }
  catch (error) { return { ok: false, error: error.message }; }
}
