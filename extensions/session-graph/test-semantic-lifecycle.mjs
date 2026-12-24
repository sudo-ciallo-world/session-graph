import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { createSemanticCallRegistry, recoverSemanticState, withModelDeadline } from "./semantic-lifecycle.js";
import { recoverContentFailure, contentBatch, commitContentBatch } from "./agent-content.js";

test("worker recovery clears orphan counts and analyzing state, preserving pending work and historical totals", () => {
  const graph = emptyGraph();
  Object.assign(graph.semantic.metrics, { activeCalls: 65, totalCalls: 6314, successfulCalls: 5299, failedCalls: 950 });
  graph.semantic.status = "analyzing";
  Object.assign(graph.reorganization, { status: "analyzing", startedAt: 10,
    pendingThreshold: 1620, lastCompletedThreshold: 780, historyPending: true });
  assert.equal(recoverSemanticState(graph, 100), true);
  assert.equal(graph.semantic.metrics.activeCalls, 0);
  assert.equal(graph.semantic.metrics.interruptedCalls, 65);
  assert.equal(graph.semantic.metrics.totalCalls, 6314);
  assert.equal(graph.reorganization.status, "interrupted");
  assert.equal(graph.reorganization.startedAt, null);
  assert.equal(graph.reorganization.pendingThreshold, 1620);
  assert.equal(graph.reorganization.lastCompletedThreshold, 780);
  assert.equal(recoverSemanticState(graph, 101), false);
  assert.equal(graph.semantic.metrics.interruptedCalls, 65);
});

test("live call tickets finish once, including simultaneous starts and late responses", () => {
  const registry = createSemanticCallRegistry();
  const first = registry.begin(10), second = registry.begin(10);
  assert.equal(registry.size, 2);
  assert.equal(registry.finish(first), true);
  assert.equal(registry.finish(first), false);
  assert.equal(registry.size, 1);
  assert.equal(registry.finish(second), true);
  assert.equal(registry.size, 0);
});

test("a lost offscreen response reaches a deadline and cancels its request", async () => {
  let cancelled = 0;
  await assert.rejects(withModelDeadline(() => new Promise(() => {}), 15, () => cancelled++),
    { code: "MODEL_CHANNEL_TIMEOUT" });
  assert.equal(cancelled, 1);
  assert.equal(await withModelDeadline(() => 42, 100, () => cancelled++), 42);
  assert.equal(cancelled, 1);
});

test("legacy invalid-reference recovery is once-only and retains exact chunk progress", () => {
  const evidence = {
    id: "herdr:TEST_ONLY", auto: {},
    messages: { answer: { id: "answer", source: { text: "TEST ONLY ".repeat(4000), role: "assistant" }, auto: {} } },
    semantic: { processedSignatures: {}, retryable: false, retryCount: 1,
      lastError: "模型返回了本批正文以外的原文引用，未应用结果。" },
  };
  const batch = contentBatch(evidence);
  commitContentBatch(evidence, batch, { add_nodes: [] });
  Object.assign(evidence.semantic, { retryable: false, retryCount: 1,
    lastError: "模型返回了本批正文以外的原文引用，未应用结果。" });
  const before = structuredClone(evidence.semantic.chunkProgress);
  assert.equal(recoverContentFailure(evidence), true);
  assert.deepEqual(evidence.semantic.chunkProgress, before);
  assert.equal(contentBatch(evidence)[0].source_chunk.start, 16000);
  Object.assign(evidence.semantic, { retryCount: 3, lastError: "模型请求失败（TypeError）" });
  assert.equal(recoverContentFailure(evidence), false, "restarts cannot grant endless retries");
  assert.equal(recoverContentFailure(evidence, { manual: true }), true);
});
