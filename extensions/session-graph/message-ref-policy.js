export const messageRefKey = ref => JSON.stringify([
  ref?.conversationId ?? ref?.conversation_id ?? "",
  ref?.messageId ?? ref?.message_id ?? "",
]);

export function excludedMessageRefKeys(node) {
  const keys = new Set();
  for (const owner of [node, node?.user, node?.auto]) {
    for (const refs of [owner?.excluded_refs, owner?.excludedRefs]) {
      if (Array.isArray(refs)) for (const ref of refs) keys.add(messageRefKey(ref));
    }
  }
  return keys;
}

// These links enrich exported evidence after a model call, not its next input.
export const modelMessageRefs = refs => refs.filter(ref => !ref?.contextSupplement);
