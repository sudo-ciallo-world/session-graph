import { compactSignature, messageSignature, signatureMatches } from "./evidence-summary.js";
import { isNodeInActiveTaskScope } from "./graph-core.js";

export const AGENT_CONTENT_VERSION = 1;
export const CONTENT_CHUNK_CHARS = 16000;

export function initializeAgentContent(evidence, now = Date.now()) {
  if (!evidence.id?.startsWith("herdr:") ||
      evidence.semantic?.contentVersion === AGENT_CONTENT_VERSION) return false;
  evidence.semantic ||= {};
  Object.assign(evidence.semantic, {
    contentVersion: AGENT_CONTENT_VERSION, processedSignatures: {},
    chunkProgress: {}, contentRecords: {}, backfillStartedAt: now,
    backfillCompletedAt: null, retryCount: 0, nextRetryAt: 0, lastError: "", retryable: true,
  });
  return true;
}

export function pendingContentMessages(evidence) {
  return Object.values(evidence.messages || {}).filter(message =>
    !message.auto?.streaming && String(message.source?.text || "").trim() &&
    !signatureMatches(evidence.semantic?.processedSignatures?.[message.id], message)
  ).sort((a, b) => (a.source?.locator?.ordinal ?? a.auto?.order ?? 0) -
    (b.source?.locator?.ordinal ?? b.auto?.order ?? 0));
}

// Retry only unprocessed chunks. A release may recover these known legacy
// failures once; subsequent retries remain bounded until the user asks again.
export function recoverContentFailure(evidence, { manual = false } = {}) {
  const state = evidence.semantic ||= {};
  if (!pendingContentMessages(evidence).length) return false;
  const failed = state.retryable === false || Number(state.retryCount || 0) >= 3;
  if (!failed) return false;
  const invalidNode = state.lastErrorCode === "MODEL_INVALID_NODE" ||
    /模型引用了本批任务目录以外的节点/.test(state.lastError || "");
  const recovered = invalidNode ? state.nodeRecoveryVersion >= 1 : state.recoveryVersion >= 1;
  const known = invalidNode ? state.retryable === false :
    /本批正文以外的原文引用|模型请求失败|后台模型通道超时/.test(state.lastError || "");
  if (!manual && (recovered || !known)) return false;
  Object.assign(state, {
    recoveryVersion: 1, recoveryHint: state.lastError || "retry",
    ...(invalidNode ? { nodeRecoveryVersion: 1 } : {}),
    retryCount: 0, nextRetryAt: 0, retryable: true, lastError: "",
    ...(manual ? { manualRequested: true } : {}),
  });
  return true;
}

// Offsets are UTF-16 positions in the stored original, not synthetic message IDs.
export function contentBatch(evidence, maxMessages = 4, chunkChars = CONTENT_CHUNK_CHARS) {
  const batch = [];
  let remaining = 48000;
  for (const message of pendingContentMessages(evidence).slice(0, maxMessages)) {
    const text = String(message.source.text), signature = messageSignature(message);
    const progress = evidence.semantic?.chunkProgress?.[message.id];
    const start = progress && compactSignature(progress.signature) === signature ? progress.end : 0;
    let end = Math.min(text.length, start + Math.min(chunkChars, remaining));
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    if (end === start) break;
    const previous = new Map();
    if (start) for (const fact of (evidence.semantic.contentRecords?.[message.id]?.parts || []).flatMap(p => p.facts)) {
      const old = previous.get(fact.node_id) || {};
      previous.set(fact.node_id, { ...old,
        ...Object.fromEntries(Object.entries(fact).filter(([, value]) => value != null)) });
    }
    batch.push({ id: message.id, role: message.source.role, signature,
      text: text.slice(start, end),
      source_chunk: { start, end, total_chars: text.length, final: end === text.length },
      previous_findings: [...previous.values()].map(fact => ({ ...fact,
        title: String(fact.title || "").slice(0, 160), summary: String(fact.summary || "").slice(0, 768) })),
    });
    remaining -= end - start;
    // Finish a long message before interpreting a later correction or answer.
    if (end < text.length || !remaining) break;
  }
  return batch;
}

export function contentBatchIsCurrent(evidence, batch) {
  return batch.every(part => {
    const message = evidence.messages[part.id];
    if (!message || message.auto?.streaming || messageSignature(message) !== part.signature) return false;
    const progress = evidence.semantic?.chunkProgress?.[part.id];
    return (progress && compactSignature(progress.signature) === part.signature ? progress.end : 0) === part.source_chunk.start;
  });
}

export function assertContentReferences(patch, batch) {
  const allowed = new Set(batch.map(part => part.id));
  for (const item of [...(patch.add_nodes || []), ...(patch.update_nodes || []), ...(patch.add_edges || [])]) {
    if ((item.source_message_ids || []).some(id => !allowed.has(id)))
      throw Object.assign(new Error("模型返回了本批正文以外的原文引用，未应用结果。"),
        { code: "MODEL_INVALID_REFERENCE", retryable: true });
  }
}

export function assertContentGraphScope(graph, patch, scopeIds) {
  const scope = new Set(scopeIds);
  const created = new Set((patch.add_nodes || []).filter(n => !graph.nodes[n.id]).map(n => n.id));
  const requireId = id => {
    if (!id || created.has(id)) return;
    if (!scope.has(id) || !graph.nodes[id])
      throw Object.assign(new Error(`模型引用了本批任务目录以外的节点 ${String(id).slice(0, 120)}，未应用结果。`),
        { code: "MODEL_INVALID_NODE", retryable: true });
    if (!isNodeInActiveTaskScope(graph, graph.nodes[id]))
      throw Object.assign(new Error("整理期间任务已完成或验收，将使用最新状态重新读取正文。"),
        { code: "SEMANTIC_SCOPE_CHANGED" });
  };
  for (const n of [...(patch.add_nodes || []), ...(patch.update_nodes || [])]) {
    requireId(n.id); requireId(n.parent_id);
  }
  for (const edge of patch.add_edges || []) { requireId(edge.from); requireId(edge.to); }
  for (const id of Object.values(patch.conversation_binding || {})) requireId(id);
}

export function commitContentBatch(evidence, batch, patch, now = Date.now()) {
  if (!contentBatchIsCurrent(evidence, batch)) return false;
  const state = evidence.semantic;
  state.chunkProgress ||= {};
  state.contentRecords ||= {};
  for (const part of batch) {
    const previous = state.contentRecords[part.id];
    const record = previous && compactSignature(previous.signature) === part.signature ? { ...previous, signature: part.signature } :
      { signature: part.signature, parts: [] };
    const facts = [...(patch.add_nodes || []), ...(patch.update_nodes || [])]
      .filter(node => node.source_message_ids?.includes(part.id))
      .map(node => ({ node_id: node.id, type: node.type || null, title: node.title,
        summary: node.summary, status: node.status, parent_id: node.parent_id }));
    record.parts.push({ ...part.source_chunk, facts });
    state.contentRecords[part.id] = record;
    if (part.source_chunk.final) {
      state.processedSignatures[part.id] = part.signature;
      delete state.chunkProgress[part.id];
    } else state.chunkProgress[part.id] = { signature: part.signature, end: part.source_chunk.end };
  }
  Object.assign(state, { retryCount: 0, nextRetryAt: 0, lastError: "", retryable: true });
  delete state.recoveryHint;
  if (!pendingContentMessages(evidence).length && !state.backfillCompletedAt)
    state.backfillCompletedAt = now;
  return true;
}

export function pruneContentRecords(evidence) {
  for (const key of ["processedSignatures", "chunkProgress", "contentRecords"]) {
    for (const id of Object.keys(evidence.semantic?.[key] || {}))
      if (!evidence.messages[id]) delete evidence.semantic[key][id];
  }
}

export function contentStatus(evidence) {
  const messages = Object.values(evidence.messages || {}).filter(m => String(m.source?.text || "").trim());
  const pending = pendingContentMessages(evidence).length;
  const current = evidence.semantic?.contentVersion === AGENT_CONTENT_VERSION;
  const processed = current ? messages.filter(m =>
    signatureMatches(evidence.semantic?.processedSignatures?.[m.id], m)).length : 0;
  return { version: evidence.semantic?.contentVersion || 0, messages: messages.length,
    processed, pending, error: evidence.semantic?.lastError || "",
    complete: current && Boolean(evidence.auto?.agentInitialComplete) &&
      evidence.auto?.agentScanComplete !== false && processed === messages.length };
}

export function sourceEvidence(evidence) {
  return Object.values(evidence.messages || {}).sort((a, b) => a.auto.order - b.auto.order)
    .flatMap(message => {
      const record = evidence.semantic?.contentRecords?.[message.id];
      if (!record || !signatureMatches(record.signature, message)) return [];
      return [{ conversation_id: evidence.id, message_id: message.id, role: message.source.role,
        order: message.auto.order, locator: message.source.locator,
        chunks: record.parts.map(({ start, end, total_chars, facts }) =>
          ({ start, end, total_chars, facts })) }];
    });
}
