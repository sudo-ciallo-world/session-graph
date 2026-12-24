import assert from "node:assert/strict";
import { tabConversationId, liveConversationId, liveConversationTabs,
  focusedConversationId, dormantConversationIds } from "./tab-presence.js";
import { emptyGraph, openConversationNodeIds } from "./graph-core.js";

const graph = emptyGraph();
graph.conversationIds = ["test-a", "test-b"];
graph.tabToConversation = { 1: "test-a", 2: "test-a", 999: "test-b" };
const tab = (id, conversation) => ({ id, url: `https://chatgpt.com/c/${conversation}` });
assert.deepEqual(liveConversationTabs(graph, [tab(1, "test-a")]), { 1: "test-a" });
assert.deepEqual(liveConversationTabs(graph, []), {});
assert.deepEqual(liveConversationTabs(graph, [tab(1, "test-b")]), { 1: "test-b" });
assert.deepEqual(liveConversationTabs(graph, [tab(3, "test-a")]), { 3: "test-a" });
assert.deepEqual(
  liveConversationTabs(graph, [tab(4, "unknown")]),
  { 4: "unknown" },
  "an open ChatGPT conversation is presence evidence even before its first graph snapshot"
);
assert.equal(liveConversationId({ url: "https://chatgpt.com/" }), null);
assert.equal(liveConversationId({ url: "https://example.com/c/test-a" }), null);
assert.equal(liveConversationId({ url: "https://chat.openai.com/g/g-test/c/test-a?x=1" }), "test-a");
assert.equal(liveConversationId({ url: "https://chatgpt.com/c/%ZZ" }), null);

graph.nodes = {
  a: { id: "a", type: "Task", auto: { messageRefs: [{ conversationId: "test-a", messageId: "a" }] }, user: {} },
  b: { id: "b", type: "Task", auto: { messageRefs: [{ conversationId: "test-b", messageId: "b" }] }, user: {} }
};
graph.tabToConversation = liveConversationTabs(graph, [tab(1, "test-a"), tab(2, "test-a")]);
assert.deepEqual([...openConversationNodeIds(graph)], ["a"]);
graph.tabToConversation = liveConversationTabs(graph, [tab(2, "test-a")]);
assert.deepEqual([...openConversationNodeIds(graph)], ["a"], "duplicate tab keeps conversation visible");
graph.tabToConversation = liveConversationTabs(graph, []);
assert.equal(openConversationNodeIds(graph).size, 0, "last tab closes the branch");
assert.equal(Object.keys(graph.nodes).length, 2, "historical nodes remain intact");
assert.equal(liveConversationId({ ...tab(1, "test-a"), discarded: true }), null);
assert.deepEqual(liveConversationTabs(graph, [{ ...tab(1, "test-a"), discarded: true }]), {});
assert.deepEqual(liveConversationTabs(graph, [
  { ...tab(1, "test-a"), discarded: true }, tab(2, "test-a")
]), { 2: "test-a" }, "awake duplicate preserves visibility");
assert.deepEqual(liveConversationTabs(graph, [{ ...tab(1, "test-a"), discarded: false }]),
  { 1: "test-a" }, "waking restores presence");
assert.deepEqual([...dormantConversationIds([
  { ...tab(1, "test-a"), discarded: true },
  { ...tab(2, "test-b"), discarded: true }, tab(3, "test-b")
])], ["test-a"], "only fully sleeping conversations are dormant");
assert.deepEqual([...dormantConversationIds([tab(1, "test-a")])], [],
  "an unselected but awake conversation stays eligible");
for (const dormant of [
  { discarded: true }, { frozen: true }, { status: "unloaded" },
  { title: "\u{1f4a4} TEST ONLY sleeping tab" },
]) {
  const sleeping = { ...tab(1, "test-a"), ...dormant };
  assert.equal(tabConversationId(sleeping), "test-a", "dormancy is not tab closure");
  assert.equal(liveConversationId(sleeping), null, JSON.stringify(dormant));
  assert.deepEqual([...dormantConversationIds([sleeping])], ["test-a"]);
  assert.deepEqual([...dormantConversationIds([sleeping, tab(2, "test-a")])], [],
    "an awake duplicate keeps the conversation live");
}
const restored = { id: 8, pendingUrl: "https://chatgpt.com/c/test-restored", status: "unloaded" };
assert.equal(tabConversationId(restored), "test-restored");
assert.equal(tabConversationId({ ...restored, url: "about:blank" }), "test-restored");
assert.equal(tabConversationId({ pendingUrl: "https://example.com/c/test-restored" }), null);
assert.equal(liveConversationId(restored), null);
assert.deepEqual([...dormantConversationIds([restored])], ["test-restored"],
  "lazy restored tabs may expose only pendingUrl");
const selected = { ...tab(1, "test-a"), active: true, windowId: 7 };
assert.equal(focusedConversationId(selected, { id: 7, focused: true }), "test-a");
assert.equal(focusedConversationId(selected, { id: 7, focused: false }), null,
  "an active tab in a background browser window is not a visit");
assert.equal(focusedConversationId({ ...selected, active: false }, { id: 7, focused: true }), null);
assert.equal(focusedConversationId({ ...selected, discarded: true }, { id: 7, focused: true }), null);
assert.equal(focusedConversationId(selected, { id: 8, focused: true }), null);
console.log("tab presence and focused conversation guards passed");
