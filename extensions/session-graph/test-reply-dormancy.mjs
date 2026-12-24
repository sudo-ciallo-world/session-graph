import assert from "node:assert/strict";
import { emptyGraph, normalizeGraph } from "./graph-core.js";
import { recordReplyChecks, replyCheckRows, suspendReplyChecks } from "./reply-checks.js";
import { closeConversationTasks } from "./task-lifecycle.js";
import { encodeGraphSnapshot, decodeGraphSnapshot } from "./graph-storage.js";

const graph = emptyGraph();
const id = "TEST_ONLY_dormant";
const evidence = { source: { conversationId: id, title: "TEST ONLY dormant" }, messages: {} };
const answer = (messageId, text, ordinal = 1, streaming = false) => ({
  id: messageId, role: "assistant", text, locator: { ordinal }, streaming,
});
const remember = (target, messages) => {
  for (const message of messages) target.messages[message.id] = {
    source: { role: message.role, text: message.text, locator: message.locator },
    auto: { order: message.locator?.ordinal, streaming: Boolean(message.streaming) },
  };
};
const capture = (messages, snapshot = false) => {
  const changed = recordReplyChecks(graph, evidence, messages, snapshot, 100);
  remember(evidence, messages);
  return changed;
};
graph.nodes.task = {
  id: "task", type: "Task", auto: { title: "TEST ONLY task" },
  user: { waiting: true, manualWaiting: true, accepted: false },
};
graph.bindings[id] = { taskId: "task" };
capture([answer("old", "old reply")]);
assert.equal(replyCheckRows(graph).length, 1);
normalizeGraph(graph);
const userBefore = structuredClone(graph.nodes.task.user);
assert.equal(suspendReplyChecks(graph, new Set([id])), 1);
assert.equal(replyCheckRows(graph).length, 0, "sleep hides even a manually waiting conversation");
assert.equal(graph.consoleReviewReceipts, undefined, "sleep does not masquerade as human review");
assert.deepEqual(graph.nodes.task.user, userBefore);
assert.equal(suspendReplyChecks(graph, new Set([id])), 0, "reconciliation is idempotent");
assert.equal(closeConversationTasks(graph, id, new Set([id])), false,
  "a sleeping tab remains open for task lifecycle");
assert.equal(capture([], true), false, "empty bootstrap does not consume the wake barrier");
assert.equal(graph.replyChecks[id].awaitingBaseline, true);
capture([answer("while-asleep", "completed while asleep", 3)], true);
assert.equal(replyCheckRows(graph).length, 0, "wake baseline does not restore missed history");
assert.equal(graph.replyChecks[id].messageId, "while-asleep");
capture([answer("while-asleep", "completed while asleep", 3)], true);
assert.equal(replyCheckRows(graph).length, 0, "later unchanged snapshots cannot revive old history");
capture([answer("fresh", "new after wake", 5)]);
assert.equal(replyCheckRows(graph)[0].messageId, "fresh", "a new reply after wake alerts");
assert.deepEqual(graph.nodes.task.user, userBefore);

suspendReplyChecks(graph, new Set([id]));
capture([answer("fresh", "old reply regenerated while asleep", 5)], true);
assert.equal(replyCheckRows(graph).length, 0, "same-id changes while sleeping are baseline history");
capture([answer("fresh", "regenerating after wake", 5, true)]);
capture([answer("fresh", "regenerated after wake", 5)]);
assert.equal(replyCheckRows(graph).length, 1, "observed same-id regeneration after wake alerts");

suspendReplyChecks(graph, new Set([id]));
capture([answer("fresh", "prior reply", 5), answer("streaming", "partial", 7, true)], true);
assert.equal(replyCheckRows(graph).length, 0);
capture([answer("streaming", "completed after wake", 7)]);
assert.equal(replyCheckRows(graph)[0].messageId, "streaming",
  "a reply still streaming at wake alerts when it finishes");

suspendReplyChecks(graph, new Set([id]));
capture([answer("stream-only-after-wake", "partial", 0, true)], true);
assert.equal(replyCheckRows(graph).length, 0);
capture([answer("stream-only-after-wake", "finished after wake", 0)]);
assert.equal(replyCheckRows(graph)[0].messageId, "stream-only-after-wake",
  "partial history with reset ordinals cannot block a real post-wake completion");

const emptyId = "TEST_ONLY_empty_at_sleep";
suspendReplyChecks(graph, new Set([emptyId]));
const emptyEvidence = { source: { conversationId: emptyId }, messages: {} };
recordReplyChecks(graph, emptyEvidence, [answer("initial", "old on first wake")], true);
assert.equal(graph.replyChecks[emptyId].dismissed, true,
  "sleep establishes a barrier even without a previous reply record");
remember(emptyEvidence, [answer("initial", "old on first wake")]);
recordReplyChecks(graph, emptyEvidence, [answer("next", "new after wake", 3)], false);
assert.equal(graph.replyChecks[emptyId].dismissed, false);

const streamingId = "TEST_ONLY_stream_only";
suspendReplyChecks(graph, new Set([streamingId]));
const streamingEvidence = { source: { conversationId: streamingId }, messages: {} };
recordReplyChecks(graph, streamingEvidence, [answer("stream", "partial", 1, true)], true);
remember(streamingEvidence, [answer("stream", "partial", 1, true)]);
recordReplyChecks(graph, streamingEvidence, [answer("stream", "finished")], false);
assert.equal(graph.replyChecks[streamingId].dismissed, false);

suspendReplyChecks(graph, new Set([id]));
for (let i = 0; i < 500; i++) graph.nodes["TEST_ONLY_node_" + i] = {
  id: "TEST_ONLY_node_" + i, type: "Task", auto: {}, user: {},
};
const encoded = await encodeGraphSnapshot(graph);
assert.equal(encoded.replyChecks[id].awaitingBaseline, true, "hot projection retains the wake barrier");
const restored = normalizeGraph(await decodeGraphSnapshot(encoded));
assert.equal(restored.replyChecks[id].awaitingBaseline, true, "the barrier survives storage and worker reload");
assert.deepEqual(restored.nodes.task.user, userBefore);
console.log("reply dormancy: suppression, wake baseline, new replies, regeneration, streaming, task and storage protection passed");
