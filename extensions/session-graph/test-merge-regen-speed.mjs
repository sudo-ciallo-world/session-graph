import test from "node:test";
import assert from "node:assert/strict";
import { concurrentReorganizationRequests, retryReorganizationRequest } from "./reorganization-batches.js";
import { nodeWebFocus, webFocusByNode } from "./web-focus.js";
import { needsMergeRetry } from "./focusflow-bridge.js";

test("structure and review pool has three live requests and ordered results", async () => {
  for (const phase of ["structure", "priority"]) {
    let live = 0, peak = 0;
    const results = await concurrentReorganizationRequests(Array.from({ length: 8 }, (_, index) =>
      ({ batch: { index: index + 1, count: 8, phase } })), async input => {
      peak = Math.max(peak, ++live);
      await new Promise(resolve => setTimeout(resolve, 5));
      live--;
      return input.batch.index;
    });
    assert.equal(peak, 3);
    assert.equal(live, 0);
    assert.deepEqual(results, [1, 2, 3, 4, 5, 6, 7, 8]);
  }
});

test("429 backs off boundedly; other errors are not retried", async () => {
  let calls = 0;
  const delays = [];
  assert.equal(await retryReorganizationRequest({}, async () => {
    if (++calls < 4) throw Object.assign(Error("TEST ONLY 429"), { status: 429 });
    return "ok";
  }, async delay => delays.push(delay)), "ok");
  assert.deepEqual(delays, [1000, 2000, 4000]);
  calls = 0;
  await assert.rejects(retryReorganizationRequest({}, async () => {
    calls++;
    throw Object.assign(Error("TEST ONLY permanent limit"), { status: 429 });
  }, async () => {}));
  assert.equal(calls, 4);
  calls = 0;
  await assert.rejects(retryReorganizationRequest({}, async () => {
    calls++;
    throw Error("TEST ONLY invalid output");
  }));
  assert.equal(calls, 1);
});

test("failed pool drains in-flight calls and never returns partial results", async () => {
  let settled = 0, calls = 0;
  await assert.rejects(concurrentReorganizationRequests(Array.from({ length: 9 }, (_, i) =>
    ({ batch: { index: i + 1, count: 9 } })), async input => {
    calls++;
    if (input.batch.index === 2) throw Error("TEST ONLY failure");
    await new Promise(resolve => setTimeout(resolve, 20));
    settled++;
  }), error => error.batchIndex === 2);
  assert.equal(calls, 3);
  assert.equal(settled, 2);
});

test("merged parked source is evidence only; closed tabs stay reachable", () => {
  const node = (id, conversationId, extra = {}) => ({ id, type: "Task", user: {}, source: {},
    auto: { messageRefs: [{ conversationId, messageId: "m" }], ...extra } });
  const graph = { nodes: {
    target: node("target", "gpt"),
    source: node("source", "gpt", { status: "parked", mergedInto: "target" }),
    claude: node("claude", "claude:active", { mergedInto: "target" }),
  }, bindings: {}, tabToConversation: { 1: "gpt", 2: "claude:active" } };
  const sources = { gpt: { url: "https://chatgpt.com/c/gpt" },
    "claude:active": { url: "https://claude.ai/chat/active" } };
  const before = structuredClone(graph);
  const result = nodeWebFocus(graph, "target", sources);
  assert.equal(result?.target?.conversationId, "claude:active");
  assert.deepEqual(webFocusByNode(graph, sources).target, result);
  assert.deepEqual(graph, before);
  // A closed tab is not dormant: the jump must still reopen the active chat.
  delete graph.tabToConversation[2];
  assert.equal(nodeWebFocus(graph, "target", sources)?.target?.conversationId, "claude:active");
  // Two awake chats, none open: the target's own conversation wins the tie.
  graph.nodes.source.auto.status = "active";
  delete graph.tabToConversation[1];
  assert.equal(nodeWebFocus(graph, "target", sources)?.target?.conversationId, "gpt");
  // Only a dormant chat left: keep it rather than lose the entry.
  graph.nodes.source.auto.status = "parked";
  delete graph.nodes.claude;
  assert.equal(nodeWebFocus(graph, "target", sources)?.target?.conversationId, "gpt");
  assert.ok(needsMergeRetry([{ merge_generation: { status: "pending" } }]));
});
