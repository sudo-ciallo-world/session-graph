import assert from "node:assert/strict";
import test from "node:test";
import { messageSignature, summarizeEvidence, applyEvidenceSummaries } from "./evidence-summary.js";

test("streaming counts use exactly the parser's signatures without loading a graph", () => {
  const message = { id: "m", source: { role: "assistant", parentId: "p", text: "TEST ONLY" },
    auto: { streaming: true } };
  const evidence = { id: "test", messages: { m: message }, semantic: { processedSignatures: {} } };
  assert.equal(summarizeEvidence(evidence).pendingCount, 1);
  evidence.semantic.processedSignatures.m = messageSignature(message);
  assert.equal(summarizeEvidence(evidence).pendingCount, 0);
  message.auto.streaming = false;
  assert.equal(summarizeEvidence(evidence).pendingCount, 1);
});

test("evidence updates preserve live presence/bindings and cannot reopen a closed tab", () => {
  const previous = { test: { id: "test", openTabs: [], binding: { taskId: "task" } } };
  const changes = { "ctg:evidence:test": { newValue: {
    auto: { title: "new title" }, messages: {},
    openTabs: { 123: { tabId: 123 } },
  } } };
  const result = applyEvidenceSummaries(previous, changes, {});
  assert.equal(result.test.title, "new title");
  assert.deepEqual(result.test.openTabs, []);
  assert.deepEqual(result.test.binding, { taskId: "task" });
  assert.equal(previous.test.title, undefined);
  assert.deepEqual(applyEvidenceSummaries(result, { "ctg:evidence:test": {} }, {}), {});
  assert.equal(applyEvidenceSummaries(previous, { unrelated: {} }, {}), previous);
});
