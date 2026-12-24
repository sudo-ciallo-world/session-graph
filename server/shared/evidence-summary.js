// Signatures used to store the whole message text, doubling the size of every
// transcript. They are now a short hash of the same joined string, so a stored
// legacy value converts to exactly the value messageSignature returns today.
const SIGNATURE_PREFIX = "s1:";

export function compactSignature(value) {
  const text = String(value ?? "");
  if (text.startsWith(SIGNATURE_PREFIX)) return text;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return SIGNATURE_PREFIX + (h2 >>> 0).toString(36) + "." + (h1 >>> 0).toString(36) + "." + text.length.toString(36);
}

export function messageSignature(message) {
  return compactSignature([
    message.source?.role || "", message.source?.parentId || "",
    message.source?.text || "", Number(message.auto?.streaming),
  ].join(""));
}

// Stored value vs. current message; tolerates legacy full-text values that were
// not migrated yet (pages may read storage before the worker rewrote it).
export function signatureMatches(stored, message) {
  return stored != null && compactSignature(stored) === messageSignature(message);
}

// Rewrites legacy full-text signatures in place. Returns true when changed.
export function compactEvidenceSignatures(evidence) {
  const state = evidence?.semantic;
  if (!state) return false;
  let changed = false;
  const fix = (holder, key) => {
    const value = holder?.[key];
    if (typeof value === "string" && !value.startsWith(SIGNATURE_PREFIX)) {
      holder[key] = compactSignature(value); changed = true;
    }
  };
  for (const id of Object.keys(state.processedSignatures || {})) fix(state.processedSignatures, id);
  for (const item of Object.values(state.chunkProgress || {})) fix(item, "signature");
  for (const item of Object.values(state.contentRecords || {})) fix(item, "signature");
  return changed;
}

export function summarizeEvidence(evidence, id = evidence.id) {
  const messages = Object.values(evidence.messages || {});
  const processed = evidence.semantic?.processedSignatures || {};
  return {
    id, title: evidence.auto?.title || evidence.source?.title || "",
    url: evidence.source?.url || "",
    lastSeen: evidence.source?.lastSeen || evidence.auto?.updatedAt,
    messageCount: messages.length,
    pendingCount: messages.filter(message => String(message.source?.text || "").trim() &&
      !signatureMatches(processed[message.id], message)).length,
  };
}

export function applyEvidenceSummaries(conversations, changes, graph) {
  let next = conversations;
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith("ctg:evidence:")) continue;
    const id = key.slice("ctg:evidence:".length);
    if (!conversations[id] && !graph?.conversationIds?.includes(id)) continue;
    if (next === conversations) next = { ...conversations };
    if (!change.newValue) { delete next[id]; continue; }
    next[id] = { ...next[id], ...summarizeEvidence(change.newValue, id),
      openTabs: next[id]?.openTabs || [],
      binding: graph?.bindings?.[id] || next[id]?.binding || null };
  }
  return next;
}
