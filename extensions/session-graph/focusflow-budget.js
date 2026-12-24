export const FOCUSFLOW_CONTEXT_MAX_CHARS = 120000;

export function focusFlowSerializedLength(value) {
  return JSON.stringify(value).length;
}

export function fitFocusFlowPayload(payload, maxChars = FOCUSFLOW_CONTEXT_MAX_CHARS) {
  const nodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
  while (focusFlowSerializedLength(payload) > maxChars) {
    let trimmed = false;
    for (let nodeIndex = nodes.length - 1; nodeIndex >= 0 && !trimmed; nodeIndex--) {
      const messages = Array.isArray(nodes[nodeIndex]?.source_messages)
        ? nodes[nodeIndex].source_messages
        : [];
      for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
        const message = messages[messageIndex];
        const text = String(message?.text || "");
        if (!text) {
          messages.splice(messageIndex, 1);
          trimmed = true;
          break;
        }
        const overflow = focusFlowSerializedLength(payload) - maxChars;
        const keep = Math.max(0, text.length - overflow - 256);
        if (keep > 0) {
          message.text = text.slice(0, keep);
          message.truncated = true;
        } else {
          messages.splice(messageIndex, 1);
        }
        trimmed = true;
        break;
      }
    }
    if (trimmed) {
      payload.truncated = true;
      continue;
    }
    if (nodes.length > 1) {
      nodes.pop();
      payload.truncated = true;
      continue;
    }
    // A long-lived task can collect over a thousand refs; keep the newest ones
    // (refs are appended in order) instead of failing the whole sync.
    const refs = Array.isArray(nodes[0]?.message_refs) ? nodes[0].message_refs : [];
    if (refs.length) {
      const overflow = focusFlowSerializedLength(payload) - maxChars;
      const average = focusFlowSerializedLength(refs) / refs.length;
      const drop = Math.min(refs.length, Math.max(1, Math.ceil((overflow + 256) / Math.max(1, average))));
      refs.splice(0, drop);
      payload.truncated = true;
      continue;
    }
    const summary = String(payload?.summary || "");
    if (summary) {
      const overflow = focusFlowSerializedLength(payload) - maxChars;
      payload.summary = summary.slice(0, Math.max(0, summary.length - overflow - 256));
      payload.truncated = true;
      continue;
    }
    throw new Error("任务上下文过大，请先缩短任务标题");
  }
  return payload;
}
