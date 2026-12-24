// Extract explicit Markdown structure only; never invent steps from prose.
import {
  FOCUSFLOW_CONTEXT_MAX_CHARS,
  focusFlowSerializedLength,
} from "./focusflow-budget.js";

export const SOURCE_MESSAGE_MAX_CHARS = 10000;

export function extractSourceSteps(text) {
  const steps = [];
  let fenced = false;
  let heading = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const section = line.match(/^\s{0,3}#{1,6}\s+(.+)/);
    if (section) { heading = section[1].trim(); continue; }
    const item = line.match(/^(\s*)(?:[-*+]|\d+[.)、])\s+(.+)/);
    if (item) {
      steps.push({ title: item[2].replace(/^\[[ xX]\]\s*/, "").replace(/\*\*/g, "").trim(),
        text: line.trim(), section: heading });
    } else if (steps.length && line.trim()) {
      steps.at(-1).text += "\n" + line.trim();
    }
  }
  return steps;
}

function messageTime(message) {
  const raw = message?.source?.capturedAt ?? message?.source?.createdAt ?? message?.auto?.updatedAt;
  const value = typeof raw === "number" ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw || "");
  return Number.isFinite(value) ? value : 0;
}

export async function attachSourceMessages(payloads, loadEvidence) {
  const cache = new Map();
  for (const task of payloads) {
    // Keep the original text once per task, on its root node. Backend already
    // persists nodes and supplies them verbatim to the execution planner.
    const refs = [];
    const seen = new Set();
    const remainingBudget = FOCUSFLOW_CONTEXT_MAX_CHARS -
      focusFlowSerializedLength(task) - 2000;
    let remaining = Math.max(0, Math.min(SOURCE_MESSAGE_MAX_CHARS, remainingBudget));
    for (const node of task.nodes || []) {
      for (const ref of node.message_refs || []) {
        const key = `${ref.conversationId}:${ref.messageId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!cache.has(ref.conversationId)) cache.set(ref.conversationId, await loadEvidence(ref.conversationId));
        const message = cache.get(ref.conversationId)?.messages?.[ref.messageId];
        if (message?.source?.text) refs.push({ ref, message, at: messageTime(message) });
      }
    }
    // The budget goes to the newest messages first: an old, long thread must
    // not starve the conversation the task is currently being worked in.
    const order = refs.map((_, index) => index)
      .sort((a, b) => (refs[b].at - refs[a].at) || (b - a));
    const texts = new Map();
    for (const index of order) {
      if (remaining <= 0) break;
      const text = refs[index].message.source.text.slice(0, remaining);
      remaining -= text.length;
      texts.set(index, text);
    }
    const messages = refs.flatMap(({ ref, message }, index) => {
      if (!texts.has(index)) return [];
      const original = message.source.text, text = texts.get(index);
      return [{ ...ref, role: message.source.role, text,
        truncated: text.length !== original.length, originalLength: original.length }];
    });
    if (task.nodes?.[0]) task.nodes[0].source_messages = messages;
  }
  return payloads;
}
