import { effectiveMessageRefs, effectiveSummary, effectiveTitle, effectiveType, isNodeHidden } from "./graph-core.js";
import { excludedMessageRefKeys, messageRefKey } from "./message-ref-policy.js";
import { isAgentTaskMessage } from "./herdr-source.js";
import { SOURCE_MESSAGE_MAX_CHARS } from "./source-steps.js";

export const TASK_MESSAGE_REF_LIMIT = 12;
const LOCAL_SESSION = /^herdr:(?:claude|codex):/;
const MAX_RECENT_MESSAGES = 512;
const MAX_TOPIC_CHARS = 1200;
const MAX_TERMS = 64;
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stop = new Set(("the and for with from this that have will task only test please into after before " +
  "then also should could would about your what which these those there their using use make research verified route " +
  "\u4efb\u52a1 \u95ee\u9898 \u5efa\u8bae \u65b9\u6848 \u6267\u884c \u5b8c\u6210 \u7ee7\u7eed " +
  "\u5efa\u7acb \u843d\u5b9e \u6574\u7406 \u76f8\u5173 \u9700\u8981 \u73b0\u5728 \u53ef\u4ee5 " +
  "\u5177\u4f53 \u5982\u4f55 \u8fd9\u4e2a \u4e00\u4e2a \u8fd9\u4e9b \u6211\u4eec \u4f60\u4eec " +
  "\u5176\u4ed6 \u662f\u5426 \u4ec0\u4e48 \u8fdb\u884c \u6839\u636e \u4e4b\u540e \u4e4b\u524d " +
  "\u516c\u5f00 \u6838\u9a8c").split(/\s+/));
const switchTopic = /(?:\banother (?:topic|task)\b|\bback to\b|\bunrelated\b|\bnew task\b|\u53e6\u4e00\u4e2a(?:\u95ee\u9898|\u4efb\u52a1|\u8bdd\u9898)|\u6362\u4e2a|\u56de\u5230|\u987a\u4fbf|\u65b0\u4efb\u52a1)/i;
const followup = /^(?:\s*\d+[.)\u3001]|\s*(?:yes|no|actually|instead|go ahead|agreed|ok)\b|\s*(?:\u540c\u610f|\u53ef\u4ee5|\u7ee7\u7eed|\u597d\u7684|\u4e0d\u5bf9|\u7ea0\u6b63|\u6539\u6210|\u6539\u4e3a|\u6211\u9009|\u5148|\u4e0d\u8981|\u4e0d\u518d))/i;
const numberedReply = /(?:^|\n)\s*\d+(?:[.)\u3001]|(?=[\u3400-\u9fff]))/;

function topicTerms(node) {
  // Negative boundary notes must not seed the excluded subject as a topic.
  const text = `${effectiveTitle(node)}\n${effectiveSummary(node)}`.slice(0, MAX_TOPIC_CHARS)
    .split(/[\n\u3002\uff0c,;]+/).filter(clause =>
      !/(?:do not|unrelated|exclude|\u4e0d\u518d\u6df7|\u65e0\u5173|\u6392\u9664)/i.test(clause)).join(" ").toLowerCase();
  const terms = new Set();
  for (const part of segmenter.segment(text)) {
    const word = part.segment;
    if (part.isWordLike && word.length >= 2 && !stop.has(word) && !/^\d+$/.test(word)) terms.add(word);
    if (terms.size >= MAX_TERMS) break;
  }
  return [...terms];
}

function topicMatch(text, terms) {
  let count = 0;
  for (const term of terms) {
    if (!text.includes(term)) continue;
    // Shared background words (e.g. German/research) alone cannot bridge topics.
    if (/\d/.test(term) || terms.length === 1 || ++count >= 2) return true;
  }
  return false;
}

function prepareEvidence(evidence, conversationId) {
  if (evidence?.id && evidence.id !== conversationId) return { rows: [], byId: new Map(), candidates: new Map() };
  const rows = Object.entries(evidence?.messages || {}).map(([id, message]) => ({
    id, message, conversationId, text: String(message.source?.text || ""),
    key: messageRefKey({ conversationId, messageId: id }),
    order: Number(message.source?.locator?.ordinal ?? message.auto?.order ?? 0),
  })).sort((a, b) => a.order - b.order);
  return { rows, byId: new Map(rows.map((row, index) => [row.id, index])), candidates: new Map() };
}

function candidates(prepared, anchors, terms) {
  const key = JSON.stringify([anchors.map(ref => ref.messageId), terms]);
  if (prepared.candidates.has(key)) return prepared.candidates.get(key);
  const { rows, byId } = prepared;
  const indices = new Set();
  for (let i = Math.max(0, rows.length - MAX_RECENT_MESSAGES); i < rows.length; i++) indices.add(i);
  // Even an old anchor keeps its initiating Q/A available after a long session.
  for (const ref of anchors) {
    const at = byId.get(ref.messageId);
    if (at == null) continue;
    for (let i = Math.max(0, at - 2); i <= Math.min(rows.length - 1, at + 2); i++) indices.add(i);
  }
  const selected = [];
  let related = false, previousIndex = -2, previousRole = "";
  const anchorIds = new Set(anchors.map(ref => ref.messageId));
  const matches = new Map();
  const matchesAt = i => {
    if (!matches.has(i)) {
      const row = rows[i];
      if (row && row.searchText === undefined) row.searchText = row.text.slice(0, SOURCE_MESSAGE_MAX_CHARS).toLowerCase();
      matches.set(i, topicMatch(row?.searchText || "", terms));
    }
    return matches.get(i);
  };
  for (const i of [...indices].sort((a, b) => a - b)) {
    const row = rows[i], role = row.message.source?.role;
    if (i !== previousIndex + 1) related = false;
    if (row.message.auto?.streaming || !row.text.trim() || !["user", "assistant"].includes(role) ||
        (role === "user" && !isAgentTaskMessage({ role, text: row.text }))) {
      related = false; previousIndex = i; previousRole = role; continue;
    }
    const direct = matchesAt(i);
    const reply = followup.test(row.text) || numberedReply.test(row.text);
    let kind = role === "assistant" ? "answer" : "question";
    if (role === "user") {
      const decision = related && previousRole === "assistant" && row.text.length <= 1200 &&
        reply && !switchTopic.test(row.text);
      // A cited answer can recover its immediately preceding question, but a
      // different explicit topic still breaks the neighboring-pair inference.
      const paired = !switchTopic.test(row.text) && i + 1 < rows.length &&
        anchorIds.has(rows[i + 1].id) && matchesAt(i + 1) &&
        row.text.length <= 1200 && reply;
      related = direct || decision || paired;
      if (decision || (direct && reply)) kind = "decision";
    } else {
      related = direct || (related && !switchTopic.test(row.text));
    }
    if (related) selected.push({ ...row, kind });
    previousIndex = i; previousRole = role;
  }
  prepared.candidates.set(key, selected);
  return selected;
}

// Event driven: runs only at an existing organize/update commit, never on a
// timer. Work is restricted to the supplied node IDs and their conversations;
// no graph enumeration/copy. Expected added computation <50ms per small batch.
export async function supplementTaskMessageRefs(graph, nodeIds, loadEvidence) {
  const cache = new Map(), topics = new Map(), changed = [];
  for (const id of new Set(nodeIds)) {
    const node = graph.nodes?.[id];
    if (!node || isNodeHidden(node) || !["Task", "Question"].includes(effectiveType(node))) continue;
    const excluded = excludedMessageRefKeys(node);
    const original = effectiveMessageRefs(node).filter(ref => !ref.contextSupplement);
    const anchors = original.filter(ref => LOCAL_SESSION.test(ref.conversationId));
    if (!anchors.length) continue;
    // Legacy nodes may already have more direct refs than the new cap. Preserve
    // those IDs, but do not spend time selecting additions that cannot fit.
    if (original.length >= TASK_MESSAGE_REF_LIMIT) {
      const refs = (node.auto?.messageRefs || []).filter(ref =>
        !ref?.contextSupplement && !excluded.has(messageRefKey(ref)));
      if (JSON.stringify(refs) !== JSON.stringify(node.auto?.messageRefs || [])) {
        node.auto.messageRefs = refs; changed.push(id);
      }
      continue;
    }
    const topic = `${effectiveTitle(node)}\n${effectiveSummary(node)}`;
    if (!topics.has(topic)) topics.set(topic, topicTerms(node));
    const terms = topics.get(topic);
    if (!terms.length) continue;
    const available = [];
    let usedChars = 0, hasSource = false;
    for (const conversationId of new Set(original.map(ref => ref.conversationId))) {
      if (!cache.has(conversationId)) cache.set(conversationId, Promise.resolve(loadEvidence(conversationId))
        .then(evidence => prepareEvidence(evidence, conversationId)));
      const prepared = await cache.get(conversationId);
      for (const ref of original.filter(ref => ref.conversationId === conversationId)) {
        usedChars += prepared.rows[prepared.byId.get(ref.messageId)]?.text.length || 0;
      }
      if (!LOCAL_SESSION.test(conversationId)) continue;
      const localAnchors = anchors.filter(ref => ref.conversationId === conversationId);
      if (!localAnchors.some(ref => prepared.rows[prepared.byId.get(ref.messageId)]?.text.trim())) continue;
      hasSource = true;
      available.push(...candidates(prepared, localAnchors, terms));
    }
    if (!hasSource) continue;
    const seen = new Set(original.map(messageRefKey));
    const recent = available.filter(row => !seen.has(row.key) && !excluded.has(row.key))
      .sort((a, b) => b.order - a.order);
    const supplements = [];
    let remaining = Math.max(0, SOURCE_MESSAGE_MAX_CHARS - usedChars);
    const take = row => {
      const ref = { conversationId: row.conversationId, messageId: row.id, contextSupplement: true };
      const key = row.key;
      if (seen.has(key) || supplements.length + original.length >= TASK_MESSAGE_REF_LIMIT ||
          row.text.length > remaining) return;
      seen.add(key); remaining -= row.text.length; supplements.push({ ref, row });
    };
    // Reserve evidence from all three categories before filling remaining slots.
    for (const kind of ["decision", "question", "answer"]) {
      const row = recent.find(row => row.kind === kind && row.text.length <= remaining);
      if (row) take(row);
    }
    for (const row of recent) {
      if (supplements.length + original.length >= TASK_MESSAGE_REF_LIMIT || !remaining) break;
      take(row);
    }
    const refs = [
      ...(node.auto?.messageRefs || []).filter(ref => !ref?.contextSupplement && !excluded.has(messageRefKey(ref))),
      ...supplements.sort((a, b) => a.row.order - b.row.order).map(item => item.ref),
    ];
    if (JSON.stringify(refs) === JSON.stringify(node.auto?.messageRefs || [])) continue;
    node.auto ||= {};
    node.auto.messageRefs = refs;
    changed.push(id);
  }
  return changed;
}
