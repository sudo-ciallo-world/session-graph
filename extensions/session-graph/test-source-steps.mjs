import assert from "node:assert/strict";
import { extractSourceSteps, attachSourceMessages } from "./source-steps.js";
import {
  FOCUSFLOW_CONTEXT_MAX_CHARS,
  fitFocusFlowPayload,
  focusFlowSerializedLength,
} from "./focusflow-budget.js";
const text = "# 首日\n1. 建立 11 字段表\n   完成标志：表头齐全\n2. 在 45 分钟内逆向 5 个样本\n```\n- 不提取代码\n```\n";
const steps = extractSourceSteps(text);
assert.equal(steps.length, 2);
assert.equal(steps[0].section, "首日");
assert.match(steps[0].text, /完成标志/);
assert.match(steps[1].title, /45 分钟/);
const ref = { conversationId: "test", messageId: "reply" };
const payloads = [{ nodes: [{ message_refs: [ref] }, { message_refs: [ref] }] }];
let reads = 0;
await attachSourceMessages(payloads, async () => {
  reads++;
  return { messages: { reply: { source: { role: "assistant", text } } } };
});
assert.equal(reads, 1);
assert.equal(payloads[0].nodes[0].source_messages.length, 1);
assert.equal(payloads[0].nodes[0].source_messages[0].text, text);

const oversized = {
  title: "TEST ONLY 中文上下文",
  summary: "摘要".repeat(1000),
  nodes: [{
    id: "root",
    type: "Project",
    source_messages: [{ text: "中文证据".repeat(50000) }],
  }],
};
fitFocusFlowPayload(oversized);
assert.ok(focusFlowSerializedLength(oversized) <= FOCUSFLOW_CONTEXT_MAX_CHARS);
assert.equal(oversized.truncated, true);
assert.equal(payloads[0].nodes[0].source_messages[0].truncated, false);
// An old long thread listed first must not starve the newest conversation.
const old = Array.from({ length: 5 }, (_, i) => ({ conversationId: "TEST_ONLY_old", messageId: `o${i}` }));
const fresh = { conversationId: "claude:TEST_ONLY_new", messageId: "n0" };
const mixed = [{ nodes: [{ message_refs: old }, { message_refs: [fresh] }] }];
await attachSourceMessages(mixed, async id => id === "TEST_ONLY_old"
  ? { messages: Object.fromEntries(old.map((r, i) => [r.messageId,
      { source: { role: "assistant", text: "旧".repeat(4000), capturedAt: 1000 + i } }])) }
  : { messages: { n0: { source: { role: "assistant", text: "新对话步骤", capturedAt: 9000 } } } });
const kept = mixed[0].nodes[0].source_messages;
assert.equal(kept.at(-1).conversationId, "claude:TEST_ONLY_new", "newest message is kept, original order preserved");
assert.equal(kept.at(-1).text, "新对话步骤");
assert.deepEqual(kept.slice(0, -1).map(m => m.messageId), ["o2", "o3", "o4"], "the oldest messages are dropped first");
assert.ok(kept.reduce((n, m) => n + m.text.length, 0) <= 10000);
console.log("source steps: parsing, source text, deduplication, newest-first budget passed");
