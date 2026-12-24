import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { messageSignature } from "./evidence-summary.js";
import { initializeAgentContent, contentBatch, contentBatchIsCurrent, commitContentBatch,
  assertContentReferences, assertContentGraphScope, pendingContentMessages, sourceEvidence, contentStatus, pruneContentRecords } from "./agent-content.js";
import { hydrateAgentSession } from "./herdr-source.js";
import { installHerdrSources } from "./herdr-source-bridge.js";
import { emptyGraph } from "./graph-core.js";
import { reorganizationRetryDelay, reorganizationVersion } from "./reorganization-safety.js";
import { boundReorganizationInput } from "./reorganization-safety.js";

function fixture(text = "TEST ONLY original") {
  const m = { id: "answer", source: { role: "assistant", text, locator: { ordinal: 2, line: 17 } },
    auto: { order: 1, streaming: false } };
  return { id: "herdr:TEST_ONLY", auto: { agentInitialComplete: true }, messages: { answer: m },
    semantic: { processedSignatures: { answer: messageSignature(m) } } };
}
const patch = batch => ({ add_nodes: [{ id: "result", type: "Conclusion", title: "TEST ONLY",
  summary: batch[0].text, source_message_ids: [batch[0].id] }], update_nodes: [] });

test("historical title-only imports get one recoverable backfill, not a permanent skip", () => {
  const e = fixture();
  assert.equal(contentStatus(e).processed, 0, "legacy title-only signatures are not content coverage");
  assert.equal(contentStatus(e).complete, false);
  assert.equal(initializeAgentContent(e, 10), true);
  assert.equal(pendingContentMessages(e).length, 1);
  const batch = contentBatch(e);
  assert.equal(commitContentBatch(e, batch, patch(batch), 20), true);
  assert.equal(initializeAgentContent(e, 30), false);
  assert.equal(contentBatch(e).length, 0);
  assert.equal(e.semantic.backfillCompletedAt, 20);
  assert.equal(contentStatus(e).complete, true);
  e.auto.agentScanComplete = false;
  assert.equal(contentStatus(e).complete, false, "an incomplete source refresh is not content completion");
  assert.equal(reorganizationRetryDelay({ historyPending: true }), 0);
});

test("long Chinese/emoji messages reach their exact tail and resume without marking early completion", () => {
  const text = ("TEST ONLY \u4e2d\u6587\u{1f44d}\n".repeat(3500)) + "TAIL_file:///F:/deliverable.md";
  let e = fixture(text); initializeAgentContent(e);
  const sent = [];
  while (pendingContentMessages(e).length) {
    const batch = contentBatch(e);
    assertContentReferences(patch(batch), batch);
    assert.equal(batch[0].id, "answer");
    sent.push(batch[0].text);
    assert.equal(commitContentBatch(e, batch, patch(batch)), true);
    if (!batch[0].source_chunk.final) assert.equal(e.semantic.processedSignatures.answer, undefined);
    e = JSON.parse(JSON.stringify(e));
  }
  assert.equal(sent.join(""), text);
  assert.ok(sent.length > 2);
  const records = sourceEvidence(e);
  assert.equal(records[0].locator.line, 17);
  assert.ok(records[0].chunks.at(-1).facts[0].summary.endsWith("TAIL_file:///F:/deliverable.md"));
  assert.equal(contentStatus(e).processed, 1);
});

test("failed requests don't advance, edits and branch removals invalidate in-flight chunks", () => {
  const e = fixture("TEST ONLY ".repeat(5000)); initializeAgentContent(e);
  const first = contentBatch(e);
  assert.deepEqual(contentBatch(e), first);
  e.messages.answer.source.text = "TEST ONLY corrected";
  assert.equal(contentBatchIsCurrent(e, first), false);
  assert.equal(commitContentBatch(e, first, patch(first)), false);
  assert.equal(contentBatch(e)[0].source_chunk.start, 0);
  const batch = contentBatch(e); commitContentBatch(e, batch, patch(batch));
  assert.throws(() => assertContentReferences({ add_nodes: [
    { source_message_ids: ["invented"] }] }, batch), { code: "MODEL_INVALID_REFERENCE" });
  delete e.messages.answer; pruneContentRecords(e);
  assert.deepEqual(sourceEvidence(e), []);
  assert.deepEqual(e.semantic.processedSignatures, {});
});

test("streaming answers never enter semantic completion; original order crosses chunk boundaries", () => {
  const e = fixture("TEST ONLY ".repeat(3000)); initializeAgentContent(e);
  e.messages.later = { id: "later", source: { role: "user", text: "TEST ONLY correction" }, auto: { order: 2 } };
  assert.deepEqual(contentBatch(e).map(m => m.id), ["answer"]);
  e.messages.answer.auto.streaming = true;
  assert.deepEqual(contentBatch(e).map(m => m.id), ["later"]);
  assert.equal(contentStatus(e).complete, false);
});

test("source refresh cannot turn a content-integrated Task back into a title and latest reply", () => {
  const graph = emptyGraph(), session = { id: "herdr:TEST_ONLY", title: "TEST ONLY pane", agent: "codex" };
  const { nodeId } = hydrateAgentSession(graph, session, [
    { id: "task", role: "user", text: "TEST ONLY original task" },
  ]);
  Object.assign(graph.nodes[nodeId].auto, { agentContentIntegrated: true,
    title: "TEST ONLY extracted deliverable", summary: "TEST ONLY constraints and results" });
  hydrateAgentSession(graph, session, [
    { id: "task", role: "user", text: "TEST ONLY original task" },
    { id: "a", role: "assistant", text: "TEST ONLY latest" },
  ]);
  assert.equal(graph.nodes[nodeId].auto.title, "TEST ONLY extracted deliverable");
  assert.equal(graph.nodes[nodeId].auto.summary, "TEST ONLY constraints and results");
});

test("acceptance during an in-flight request is preserved; excluded IDs cannot become patch targets", () => {
  const g = emptyGraph();
  g.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY", status: "normal" }, user: {} };
  const patch = { add_nodes: [{ id: "result", type: "Conclusion", parent_id: "task" }] };
  assert.doesNotThrow(() => assertContentGraphScope(g, patch, ["task"]));
  g.nodes.task.user.accepted = true;
  assert.throws(() => assertContentGraphScope(g, patch, ["task"]), { code: "SEMANTIC_SCOPE_CHANGED" });
  assert.throws(() => assertContentGraphScope(g, patch, []), { code: "MODEL_INVALID_NODE" });
});

test("Agent history batches more short messages within a fixed body budget", () => {
  const e = fixture("TEST ONLY ".repeat(700)); initializeAgentContent(e);
  for (let i = 0; i < 20; i++) e.messages[`m${i}`] = {
    id: `m${i}`, source: { role: "user", text: "TEST ONLY ".repeat(700) }, auto: { order: i + 2 },
  };
  const batch = contentBatch(e, 12);
  assert.ok(batch.length > 4);
  assert.ok(batch.reduce((sum, part) => sum + part.text.length, 0) <= 48000);
  for (const part of batch) assert.equal(part.text, e.messages[part.id].source.text.slice(part.source_chunk.start, part.source_chunk.end));
});

test("global evidence compression preserves every message, chunk range and fact identity", () => {
  const input = { tasks: [], graph: { nodes: [], edges: [] }, source_evidence: Array.from({ length: 50 }, (_, i) => ({
    conversation_id: "herdr:TEST_ONLY", message_id: `m${i}`, chunks: [{
      start: 0, end: 16000, total_chars: 16000,
      facts: [{ node_id: `n${i}`, title: "TEST ONLY goal", summary: "details ".repeat(10000) }],
    }],
  })) };
  const bounded = boundReorganizationInput(input);
  assert.equal(bounded.source_evidence.length, 50);
  assert.equal(bounded.source_evidence.at(-1).chunks[0].facts[0].node_id, "n49");
  assert.equal(bounded.source_evidence.at(-1).chunks[0].end, 16000);
  assert.equal(input.source_evidence[0].chunks[0].facts[0].summary.length, 80000);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 768 * 1024);
});

test("manual global reorganization reports content waiting, pause and failure without a false completion", async () => {
  const source = await readFile(new URL("./graph.js", import.meta.url), "utf8");
  const from = source.indexOf("async function runReorganizationNow(");
  const to = source.indexOf("async function savePriorityPreferences(", from);
  assert.ok(from >= 0 && to > from);
  for (const reason of ["content_pending", "content_paused", "content_failed"]) {
    const labels = [];
    const context = vm.createContext({
      elements: { runReorganization: {}, manualReorganizationStatus: {} },
      request: async () => ({ status: "skipped", reason }),
      loadState: async () => {},
      showToast: text => labels.push(text),
      setManualOrganizeStatus: (element, status, text) => labels.push(`${status}:${text}`),
    });
    vm.runInContext(source.slice(from, to), context);
    await context.runReorganizationNow();
    assert.ok(labels.at(-1).includes("正文"));
    assert.ok(!labels.at(-1).includes("没有需要"));
    assert.equal(context.elements.runReorganization.disabled, false);
  }
});

test("a dormant source with an interrupted scan is retried without waking its Agent", async () => {
  const original = globalThis.chrome, e = fixture(); initializeAgentContent(e);
  const batch = contentBatch(e); commitContentBatch(e, batch, patch(batch));
  e.auto.agentScanComplete = false;
  let reads = 0;
  const listener = { addListener() {} };
  globalThis.chrome = { storage: { local: { get: async () => ({
    "ctg:herdr-sources:v1": { enabled: true, semanticNew: true },
  }) } }, alarms: { create() {}, onAlarm: listener },
  runtime: { onStartup: listener, onMessage: listener } };
  try {
    const bridge = installHerdrSources({
      evidence: async () => structuredClone(e), presence: async () => {},
      service: async route => {
        if (route === "/herdr/sessions") return { complete: true, sessions: [{ id: e.id, dormant: true }] };
        assert.equal(route, "/herdr/session");
        reads++;
        return { complete: true, messages: [], cursor: 1, revision: "TEST_ONLY" };
      },
      ingest: async () => { e.auto.agentScanComplete = true; },
    });
    await bridge.sync();
    assert.equal(reads, 1, "the incomplete scan is retried");
    await bridge.sync();
    assert.equal(reads, 1, "the completed dormant source returns to zero extra reads");
  } finally { globalThis.chrome = original; }
});

test("new Agent text and heartbeats never discard a running global reorganization", () => {
  const g = emptyGraph();
  g.agentSessions = { a: { id: "a", open: true, observedAt: 1, state: "idle", contentRevision: "r1" } };
  const before = reorganizationVersion(g);
  g.agentSessions.a.observedAt = 2;
  g.agentSessions.a.state = "working";
  g.agentSessions.a.contentRevision = "r2";
  assert.equal(reorganizationVersion(g), before);
});
