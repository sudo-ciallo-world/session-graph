import { messageSignature, signatureMatches } from "./evidence-summary.js";
import { isNodeInActiveTaskScope } from "./graph-core.js";

// Transcripts of closed conversations are dropped 7 days after the conversation
// was last active (user rule, 2026-11-13). Titles, extracted cards, signatures
// and message IDs stay, so a resumed session never re-analyzes old messages.
export const EVIDENCE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function lastActivity(evidence, session) {
  let at = Math.max(Number(evidence.source?.lastSeen) || 0, Number(evidence.auto?.updatedAt) || 0,
    Number(session?.closedAt) || 0, Number(session?.observedAt) || 0);
  for (const message of Object.values(evidence.messages || {}))
    at = Math.max(at, Number(message.auto?.updatedAt) || 0, Number(message.source?.capturedAt) || 0);
  return at;
}

function referencedByOpenWork(graph, conversationId) {
  const bound = graph.bindings?.[conversationId]?.taskId;
  if (bound && graph.nodes?.[bound] && isNodeInActiveTaskScope(graph, graph.nodes[bound])) return true;
  for (const node of Object.values(graph.nodes || {})) {
    if (!(node.auto?.messageRefs || []).some(ref => ref.conversationId === conversationId)) continue;
    if (isNodeInActiveTaskScope(graph, node)) return true;
  }
  return false;
}

export function evidencePrunable(graph, evidence, now = Date.now()) {
  const id = evidence?.id;
  if (!id || id === "ctg-inbox") return false;
  const messages = Object.values(evidence.messages || {});
  if (!messages.some(m => String(m.source?.text || ""))) return false;
  const session = graph.agentSessions?.[id];
  if (id.startsWith("herdr:")) {
    if (session && session.open !== false) return false;
  } else if (Object.keys(evidence.openTabs || {}).length) return false;
  if (now - lastActivity(evidence, session) < EVIDENCE_RETENTION_MS) return false;
  // Never drop text the model has not read yet.
  const processed = evidence.semantic?.processedSignatures || {};
  if (messages.some(m => m.auto?.streaming || (String(m.source?.text || "").trim() &&
    !signatureMatches(processed[m.id], m)))) return false;
  if (Object.keys(evidence.semantic?.chunkProgress || {}).length) return false;
  return !referencedByOpenWork(graph, id);
}

// Empties message text in place; returns the number of messages emptied.
export function pruneEvidenceText(evidence, now = Date.now()) {
  let count = 0;
  const state = evidence.semantic ||= {};
  for (const message of Object.values(evidence.messages || {})) {
    if (!String(message.source?.text || "")) continue;
    const signature = messageSignature(message);
    message.auto = { ...message.auto, prunedSignature: signature, prunedAt: now };
    message.source = { ...message.source, text: "" };
    if (state.processedSignatures) state.processedSignatures[message.id] = signature;
    delete state.contentRecords?.[message.id];
    count++;
  }
  if (count) evidence.auto = { ...evidence.auto, transcriptPrunedAt: now };
  return count;
}

// True when an incoming copy of a pruned message is the same content that was
// already processed, so it must stay pruned and unchanged.
export function prunedMessageUnchanged(existing, incoming) {
  const pruned = existing?.auto?.prunedSignature;
  if (!pruned) return false;
  return pruned === messageSignature({
    source: { role: incoming.role, parentId: incoming.parentId || null, text: String(incoming.text || "") },
    auto: { streaming: Boolean(incoming.streaming) },
  });
}
