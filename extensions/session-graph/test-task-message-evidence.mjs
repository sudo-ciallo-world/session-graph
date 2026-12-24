import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as core from "./graph-core.js";
import * as work from "./semantic-work.js";
import * as priority from "./priority-core.js";
import * as scope from "./reorganization-scope.js";
import * as batches from "./reorganization-batches.js";
import * as safety from "./reorganization-safety.js";
import { withGoalChannels } from "./goal-channels.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { priorityTaskIds } from "./priority-coverage.js";
import { incrementalWire } from "./semantic-wire.js";
import { hydrateAgentSession } from "./herdr-source.js";
import { isAgentTaskMessage } from "./herdr-source.js";
import { attachSourceMessages, SOURCE_MESSAGE_MAX_CHARS } from "./source-steps.js";
import { buildFocusFlowContext } from "./focusflow-handoff.js";
import { supplementTaskMessageRefs, TASK_MESSAGE_REF_LIMIT } from "./task-message-evidence.js";
import { messageRefKey } from "./message-ref-policy.js";
import { writeLocal, readLocal, GRAPH_STORAGE_KEY, GRAPH_ARCHIVE_KEY, ACTIVE_GRAPH_KEY } from "./graph-storage.js";
import * as content from "./agent-content.js";
import { isAgentConversation, AGENT_SETTINGS_KEY } from "./herdr-source.js";

export const LOCAL_ID = "herdr:claude:TEST_ONLY_link_evidence";
export function fixture(conversationId = LOCAL_ID, count = 40) {
  const graph = core.emptyGraph();
  const rows = [
    ["u_a", "user", "How should I build a German Web3 career portfolio and find a full-time role?"],
    ["a_a", "assistant", "Build a German Web3 career portfolio with verified research and an application tracker."],
    ["u_decision", "user", "1. Yes, choose the second option.\n2. Actually, prioritize local roles."],
    ["a_decision", "assistant", "Agreed. Keep the local route and publish only verified work."],
    ["u_b", "user", "Another topic: thesis stability analysis and vibration measurements."],
    ["a_b", "assistant", "For the thesis, compare the vibration spectra in the laboratory."],
    ["u_b_fix", "user", "1. No, use the third sensor."],
    ["a_b_fix", "assistant", "Agreed, use that sensor and repeat the laboratory measurements."],
    ["u_a_new", "user", "For the German Web3 career portfolio, prioritize full-time onsite roles."],
    ["a_a_new", "assistant", "The German Web3 career portfolio should show verifiable research."],
  ];
  const evidence = { id: conversationId, auto: {}, source: {}, semantic: {},
    messages: Object.fromEntries(rows.map(([id, role, text], order) => [id,
      { id, source: { role, text, capturedAt: 1700000000000 + order * 1000 }, auto: { order } }])) };
  for (let i = 0; i < count; i++) {
    const id = i === 0 ? "task_career" : `task_cold_${i}`;
    graph.nodes[id] = { id, type: "Task", source: {}, auto: {
      title: i === 0 ? "German Web3 career portfolio" : `TEST ONLY cold task ${i}`,
      summary: i === 0 ? "Full-time German Web3 career and verified research portfolio." : "",
      status: "normal", order: i, updatedAt: 1,
      messageRefs: [{ conversationId: i === 0 ? conversationId : `TEST_ONLY_cold_${i}`, messageId: "a_a" }],
    }, user: { lockedFields: {}, messageRefs: [] } };
  }
  graph.bindings[conversationId] = { taskId: "task_career" };
  graph.conversationIds.push(conversationId);
  return { graph, evidence };
}

export function organizerFunctions() {
  const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");
  const context = vm.createContext({ ...core, ...work, ...priority, ...scope, ...batches, ...safety,
    withGoalChannels, openSourceConversationIds, priorityTaskIds, INBOX_CONVERSATION_ID: "ctg-inbox" });
  for (const [start, end] of [
    ["function nodeView(", "function pendingMessages("],
    ["function liveNode(", "function schedulePriorityReview("],
    ["function semanticInput(", "function inboxSemanticInput("],
  ]) {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    vm.runInContext(source.slice(from, to), context);
  }
  return context;
}

export async function storageHarness(run) {
  const previous = globalThis.chrome, values = {}, writes = [], listeners = new Set();
  const local = {
    get: async keys => structuredClone(Object.fromEntries(
      (keys == null ? Object.keys(values) : Array.isArray(keys) ? keys : [keys])
        .filter(key => key in values).map(key => [key, values[key]]))),
    set: async next => {
      const changes = Object.fromEntries(Object.entries(next)
        .filter(([key, value]) => JSON.stringify(values[key]) !== JSON.stringify(value))
        .map(([key, value]) => [key, { oldValue: values[key], newValue: structuredClone(value) }]));
      Object.assign(values, structuredClone(next));
      writes.push({ keys: Object.keys(next), bytes: Buffer.byteLength(JSON.stringify(next)),
        keyBytes: Object.fromEntries(Object.entries(next).map(([key, value]) =>
          [key, Buffer.byteLength(JSON.stringify({ [key]: value }))])) });
      for (const listener of listeners) listener(changes, "local");
    },
    remove: async keys => { for (const key of keys) delete values[key]; },
  };
  globalThis.chrome = { storage: { local, onChanged: {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
  } } };
  try { return await run({ values, writes }); } finally { globalThis.chrome = previous; }
}

test("mixed A/B session links A questions, answers and keyword-free decisions only", async () => {
  for (const type of ["Task", "Question"]) {
    const { graph, evidence } = fixture();
    graph.nodes.task_career.type = type;
    if (type === "Question") {
      graph.nodes.task_root = { id: "task_root", type: "Task", auto: { title: "TEST ONLY parent" }, user: {} };
      graph.nodes.task_career.auto.parentId = "task_root";
    }
    const changed = await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
    assert.deepEqual(changed, ["task_career"]);
    const ids = core.effectiveMessageRefs(graph.nodes.task_career).map(ref => ref.messageId);
    for (const id of ["u_a", "a_a", "u_decision", "a_decision", "u_a_new", "a_a_new"]) assert.ok(ids.includes(id), id);
    assert.ok(ids.every(id => !id.includes("_b")));
    const context = buildFocusFlowContext(graph, "task_career");
    await attachSourceMessages([context], async () => evidence);
    assert.deepEqual(new Set(context.nodes[0].source_messages.map(m => m.messageId)), new Set(ids));
    assert.ok(context.nodes[0].source_messages.every(m => !m.text.includes("thesis")));
  }
});

test("Chinese topics and numbered user corrections do not import the thesis topic", async () => {
  const { graph, evidence } = fixture();
  const node = graph.nodes.task_career;
  node.auto.title = "\u5fb7\u56fd\u5168\u804c\u4e0e Web3 \u6c42\u804c\u8def\u7ebf\u3001\u516c\u5f00\u6295\u7814\u4f5c\u54c1\u96c6";
  node.auto.summary = "\u5efa\u7acb\u53ef\u6838\u9a8c\u7684\u6c42\u804c\u4f5c\u54c1\u96c6\uff0c\u4e0d\u518d\u6df7\u5165\u6bd5\u8bbe\u8bba\u6587\u3002";
  Object.assign(evidence.messages.u_a.source, { text: "\u5fb7\u56fd\u5168\u804c\u548c Web3 \u6c42\u804c\u5e94\u600e\u4e48\u51c6\u5907\uff1f" });
  Object.assign(evidence.messages.a_a.source, { text: "Web3 \u6c42\u804c\u5148\u505a\u6295\u7814\u4f5c\u54c1\u96c6\u3002" });
  Object.assign(evidence.messages.u_decision.source, { text: "1. \u6211\u9009\u7b2c\u4e8c\u4e2a\u3002\n2. \u5148\u505a\u672c\u5730\u7684\u3002" });
  Object.assign(evidence.messages.a_decision.source, { text: "\u597d\u7684\uff0c\u6309\u8fd9\u4e2a\u505a\u3002" });
  Object.assign(evidence.messages.u_b.source, { text: "\u53e6\u4e00\u4e2a\u95ee\u9898\uff1a\u6bd5\u8bbe\u8bba\u6587\u7684\u632f\u52a8\u600e\u4e48\u6d4b\uff1f" });
  Object.assign(evidence.messages.a_b.source, { text: "\u6bd5\u8bbe\u8bba\u6587\u6bd4\u8f83\u4e09\u7ec4\u632f\u52a8\u6570\u636e\u3002" });
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  const ids = core.effectiveMessageRefs(node).map(ref => ref.messageId);
  assert.ok(ids.includes("u_a") && ids.includes("u_decision"));
  assert.ok(!ids.includes("u_b") && !ids.includes("a_b"));
});

test("shared country and research vocabulary do not bridge two different subjects", async () => {
  const { graph, evidence } = fixture();
  evidence.messages.u_b.source.text = "German thesis research: measure vibration in the laboratory.";
  evidence.messages.a_b.source.text = "German thesis research should compare the vibration spectra.";
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  const ids = core.effectiveMessageRefs(graph.nodes.task_career).map(ref => ref.messageId);
  assert.ok(ids.includes("u_decision"));
  assert.ok(!ids.some(id => id.includes("_b")));
});

test("numbered corrections inside a paragraph survive long adjacent answers without keyword repetition", async () => {
  const { graph, evidence } = fixture();
  evidence.messages.a_a.source.text += " Supporting detail.".repeat(100);
  evidence.messages.u_decision.source.text = "\u8fd9\u6837\u6211\u660e\u767d\u4e86\u3002\n1\u9009\u7b2c\u4e8c\u4e2a\uff1b2\u9009\u672c\u5730";
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.ok(core.effectiveMessageRefs(graph.nodes.task_career).some(ref => ref.messageId === "u_decision"));
});

test("caps prefer recent questions, answers and corrections and share the existing text budget", async () => {
  const { graph, evidence } = fixture();
  for (let i = 0; i < 30; i++) evidence.messages[`recent_${i}`] = {
    id: `recent_${i}`, source: { role: i % 3 === 1 ? "assistant" : "user",
      text: i % 3 === 2 ? "1. Actually choose the second option." : "German Web3 career portfolio " + i },
    auto: { order: 20 + i },
  };
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  const refs = core.effectiveMessageRefs(graph.nodes.task_career);
  assert.equal(refs.length, TASK_MESSAGE_REF_LIMIT);
  for (const id of ["recent_27", "recent_28", "recent_29"]) assert.ok(refs.some(ref => ref.messageId === id));
  assert.ok(!refs.some(ref => ref.messageId === "u_a"), "old supplementary questions yield to recent ones");
  assert.ok(refs.reduce((n, ref) => n + evidence.messages[ref.messageId].source.text.length, 0) <= SOURCE_MESSAGE_MAX_CHARS);
  evidence.messages.recent_29.source.text += "x".repeat(10001);
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.ok(!core.effectiveMessageRefs(graph.nodes.task_career).some(ref => ref.messageId === "recent_29"));
  const snapshot = JSON.stringify(graph.nodes.task_career);
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.equal(JSON.stringify(graph.nodes.task_career), snapshot, "bounded links are idempotent");
});

test("manual exclusions survive supplementation, model updates and source refreshes", async () => {
  const { graph, evidence } = fixture();
  const node = graph.nodes.task_career;
  node.user.excluded_refs = [{ conversation_id: LOCAL_ID, message_id: "u_decision" }];
  node.user.excludedRefs = [{ conversationId: LOCAL_ID, messageId: "a_decision" }];
  const manual = structuredClone(node.user);
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  core.applySemanticPatch(graph, { update_nodes: [{ id: node.id, source_message_ids: ["u_decision"] }] },
    { conversationId: LOCAL_ID });
  hydrateAgentSession(graph, { id: LOCAL_ID, agent: "claude" },
    Object.values(evidence.messages).map(m => ({ id: m.id, ...m.source })), { taskId: node.id });
  assert.deepEqual(node.user, manual);
  assert.ok(!node.auto.messageRefs.some(ref => ["u_decision", "a_decision"].includes(ref.messageId)));
  assert.ok(!core.effectiveMessageRefs(node).some(ref => ["u_decision", "a_decision"].includes(ref.messageId)));
  assert.ok(node.auto.messageRefs.find(ref => ref.messageId === "u_a").contextSupplement,
    "refresh preserves the marker that keeps extra refs out of model input");
});

test("legacy nodes, stable message IDs and nonlocal sources keep their existing behavior", async () => {
  const { graph, evidence } = fixture();
  const node = graph.nodes.task_career;
  delete node.user; delete node.source;
  node.auto.messageRefs.push(null);
  const stable = "turn:abc:user:42";
  evidence.messages[stable] = { source: { role: "user", text: "German Web3 career portfolio" }, auto: { order: 100 } };
  await supplementTaskMessageRefs(graph, [node.id], async () => evidence);
  assert.ok(core.effectiveMessageRefs(node).some(ref => ref.messageId === stable));
  assert.equal(core.normalizeGraph(graph).nodes[node.id].auto.messageRefs.at(-1).messageId, stable);
  const web = fixture("claude:TEST_ONLY_web");
  const before = JSON.stringify(web.graph);
  let reads = 0;
  assert.deepEqual(await supplementTaskMessageRefs(web.graph, [node.id], async () => { reads++; return web.evidence; }), []);
  assert.equal(reads, 0);
  assert.equal(JSON.stringify(web.graph), before, "nodes without local-session refs are byte-identical");
  const unavailable = fixture();
  assert.deepEqual(await supplementTaskMessageRefs(unavailable.graph, [node.id], async () => ({ messages: {} })), []);
  await supplementTaskMessageRefs(graph, [node.id], async () => evidence);
  const linked = JSON.stringify(graph.nodes[node.id]);
  await supplementTaskMessageRefs(graph, [node.id], async () => ({ messages: {} }));
  assert.equal(JSON.stringify(graph.nodes[node.id]), linked, "unavailable/pruned sources retain stable refs");
});

test("explicit model and manual refs take precedence over the supplementary marker", async () => {
  const { graph, evidence } = fixture();
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  const node = graph.nodes.task_career;
  node.user.messageRefs.push({ conversationId: LOCAL_ID, messageId: "u_a" });
  assert.ok(core.modelMessageRefs(core.effectiveMessageRefs(node)).some(ref => ref.messageId === "u_a"));
  core.applySemanticPatch(graph, { update_nodes: [{ id: node.id, source_message_ids: ["u_decision"] }] },
    { conversationId: LOCAL_ID });
  assert.ok(core.modelMessageRefs(core.effectiveMessageRefs(node)).some(ref => ref.messageId === "u_decision"));
});

test("only supplied nodes are visited; original refs cannot grow via supplemental anchors", async () => {
  const { graph, evidence } = fixture();
  const cold = JSON.stringify(graph.nodes.task_cold_1);
  graph.nodes = new Proxy(graph.nodes, { ownKeys() { throw new Error("whole-graph scan"); } });
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.equal(JSON.stringify(graph.nodes.task_cold_1), cold);
  const first = JSON.stringify(graph.nodes.task_career.auto.messageRefs);
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.equal(JSON.stringify(graph.nodes.task_career.auto.messageRefs), first);
});

test("older anchors retain their nearby questions, oversized legacy refs and mismatched sources are preserved", async () => {
  const { graph, evidence } = fixture();
  for (let i = 0; i < 600; i++) evidence.messages[`unrelated_${i}`] = {
    source: { role: i % 2 ? "assistant" : "user", text: "Thesis vibration measurement" },
    auto: { order: 100 + i },
  };
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.ok(core.effectiveMessageRefs(graph.nodes.task_career).some(ref => ref.messageId === "u_a"));
  const wrong = fixture(), before = JSON.stringify(wrong.graph);
  await supplementTaskMessageRefs(wrong.graph, ["task_career"], async () => ({ ...evidence, id: "herdr:claude:WRONG" }));
  assert.equal(JSON.stringify(wrong.graph), before);
  const legacy = fixture();
  for (let i = 0; i < 20; i++) legacy.graph.nodes.task_career.auto.messageRefs.push({
    conversationId: LOCAL_ID, messageId: `legacy_${i}`,
  });
  const direct = JSON.stringify(legacy.graph.nodes.task_career);
  let reads = 0;
  await supplementTaskMessageRefs(legacy.graph, ["task_career"], async () => { reads++; return legacy.evidence; });
  assert.equal(reads, 0);
  assert.equal(JSON.stringify(legacy.graph.nodes.task_career), direct);
});

test("same-task incremental and reorganization model inputs do not grow, including the next run", async () => {
  const { graph, evidence } = fixture();
  const funcs = organizerFunctions();
  const part = [{ id: "a_a", role: "assistant", text: evidence.messages.a_a.source.text }];
  const input = () => ({
    incremental: JSON.stringify(incrementalWire(funcs.semanticInput(graph, evidence, [], part)).input),
    reorganization: JSON.stringify(funcs.buildReorganizationInput(graph, "", funcs.openTaskSnapshot(graph))),
  });
  const before = input();
  await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
  assert.deepEqual(input(), before);
  assert.ok(Buffer.byteLength(before.incremental) < work.SEMANTIC_INPUT_MAX_BYTES);
});

test("an organize commit writes changed runtime node shards only, then an identical update writes nothing", async () => {
  await storageHarness(async ({ values, writes }) => {
    const { graph, evidence } = fixture();
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    const coldBefore = JSON.stringify([values[GRAPH_STORAGE_KEY], values[GRAPH_ARCHIVE_KEY], values[ACTIVE_GRAPH_KEY]]);
    writes.length = 0;
    core.applySemanticPatch(graph, { update_nodes: [{ id: "task_career" }] }, { conversationId: LOCAL_ID });
    await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence);
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    assert.equal(writes.length, 1);
    assert.ok(writes[0].keys.length <= 2);
    assert.ok(writes[0].keys.every(key => /ctg:graph-runtime:v1:\["\$node(?:UpdatedAt|MessageRefs)"\]:\d+/.test(key)));
    assert.equal(JSON.stringify([values[GRAPH_STORAGE_KEY], values[GRAPH_ARCHIVE_KEY], values[ACTIVE_GRAPH_KEY]]), coldBefore);
    assert.deepEqual((await readLocal([GRAPH_STORAGE_KEY]))[GRAPH_STORAGE_KEY], graph);
    writes.length = 0;
    assert.deepEqual(await supplementTaskMessageRefs(graph, ["task_career"], async () => evidence), []);
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    assert.equal(writes.length, 0);
  });
});

test("source declares post-model hooks at both normal commit entries without timers or model requests", () => {
  const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");
  const incremental = source.slice(source.indexOf("async function parseSemanticConversation("),
    source.indexOf("async function runInboxSemantic("));
  const reorganization = source.slice(source.indexOf("async function runReorganization("),
    source.indexOf("async function scheduleReorganizationRetry("));
  assert.match(incremental, /commitContentBatch[^]*await supplementTaskMessageRefs/);
  assert.match(reorganization, /graph = applyReorganization[^]*await supplementTaskMessageRefs/);
  const helper = readFileSync(new URL("./task-message-evidence.js", import.meta.url), "utf8");
  assert.doesNotMatch(helper, /setInterval|setTimeout|fetch\(|structuredClone|Object\.(?:values|entries|keys)\(graph/);
  assert.notEqual(messageRefKey({ conversationId: "a:b", messageId: "c" }),
    messageRefKey({ conversationId: "a", messageId: "b:c" }));
});

test("actual incremental organizer commits supplementary refs after its single mocked model request", async () => {
  const { graph, evidence } = fixture();
  Object.assign(evidence.auto, { agentInitialComplete: true, agentScanComplete: true });
  content.initializeAgentContent(evidence);
  let calls = 0;
  const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");
  const funcs = organizerFunctions();
  const context = vm.createContext({ ...core, ...content, isAgentConversation, AGENT_SETTINGS_KEY,
    GRAPH_KEY: "graph", semanticRunning: new Set(), semanticCalls: new Set(),
    loadEvidence: async () => evidence, reloadGraph: async () => graph,
    pendingMessages: content.pendingContentMessages,
    enqueueWrite: async fn => fn(), readLocal: async () => ({}),
    writeLocal: async () => {}, writeGraphRuntime: async () => {},
    notifyStateChanged() {}, beginSemanticMetric: () => 1, finishSemanticMetric() {},
    scheduleSemantic() {}, scheduleReorganizationRetry: async () => {}, schedulePriorityReview() {},
    fastLaneResting: async () => false, deferForFastLane() {},
    evidenceStorageKey: id => id, semanticInput: funcs.semanticInput, supplementTaskMessageRefs,
    requestSemanticPatch: async () => {
      calls++;
      return { patch: { update_nodes: [{ id: "task_career", source_message_ids: ["a_a"] }] } };
    },
    setSemanticFailure: async error => { throw error; },
  });
  const from = source.indexOf("async function parseSemanticConversation(");
  vm.runInContext(source.slice(from, source.indexOf("function runInboxSemantic(", from)), context);
  await context.parseSemanticConversation(LOCAL_ID);
  assert.equal(calls, 1);
  const ids = core.effectiveMessageRefs(graph.nodes.task_career).map(ref => ref.messageId);
  assert.ok(ids.includes("u_a") && ids.includes("u_decision"));
  assert.ok(!ids.includes("u_b"));
});

test("resource measurements: changed shards, exact input characters and 10x graph computation", async () => {
  const funcs = organizerFunctions(), { graph, evidence } = fixture();
  const part = [{ id: "a_a", role: "assistant", text: evidence.messages.a_a.source.text }];
  const requestChars = () => ({
    incremental: JSON.stringify(incrementalWire(funcs.semanticInput(graph, evidence, [], part)).input).length,
    reorganization: JSON.stringify(funcs.buildReorganizationInput(graph, "", funcs.openTaskSnapshot(graph))).length,
  });
  const before = requestChars(), writesByPhase = {};
  for (const phase of ["before", "after"]) await storageHarness(async ({ writes }) => {
    const target = phase === "before" ? fixture().graph : graph;
    await writeLocal({ [GRAPH_STORAGE_KEY]: target });
    await writeLocal({ [GRAPH_STORAGE_KEY]: target });
    writes.length = 0;
    core.applySemanticPatch(target, { update_nodes: [{ id: "task_career" }] }, { conversationId: LOCAL_ID });
    if (phase === "after") await supplementTaskMessageRefs(target, ["task_career"], async () => evidence);
    await writeLocal({ [GRAPH_STORAGE_KEY]: target });
    writesByPhase[phase] = structuredClone(writes);
    if (phase === "after") {
      writes.length = 0;
      await supplementTaskMessageRefs(target, ["task_career"], async () => evidence);
      await writeLocal({ [GRAPH_STORAGE_KEY]: target });
      writesByPhase.unchanged = structuredClone(writes);
    }
  });
  const after = requestChars();
  assert.deepEqual(after, before);
  const timings = [];
  for (const size of [4000, 40000]) {
    const sample = fixture(LOCAL_ID, size);
    for (let i = 0; i < 500; i++) sample.evidence.messages[`load_${i}`] = {
      source: { role: i % 2 ? "assistant" : "user", text: "German Web3 career portfolio evidence ".repeat(6) },
      auto: { order: i + 20 },
    };
    for (let i = 0; i < 4; i++) {
      sample.graph.nodes[`task_batch_${i}`] = {
        id: `task_batch_${i}`, type: "Question", auto: {
          title: "German Web3 career portfolio", messageRefs: [{ conversationId: LOCAL_ID, messageId: "a_a" }],
        }, user: {},
      };
    }
    const nodeIds = ["task_career", ...Array.from({ length: 4 }, (_, i) => `task_batch_${i}`)];
    const samples = [];
    for (let run = 0; run < 10; run++) {
      const cpu = process.cpuUsage(), started = performance.now();
      await supplementTaskMessageRefs(sample.graph, nodeIds, async () => sample.evidence);
      const elapsed = performance.now() - started, usage = process.cpuUsage(cpu);
      samples.push({ wallMs: elapsed, cpuMs: (usage.user + usage.system) / 1000 });
    }
    const sorted = samples.map(s => s.wallMs).sort((a, b) => a - b);
    const result = { nodes: size + 4, targetedNodes: nodeIds.length, messages: 510,
      medianMs: sorted[5], maxMs: sorted.at(-1),
      meanCpuMs: samples.reduce((n, s) => n + s.cpuMs, 0) / samples.length };
    timings.push(result);
    assert.ok(result.maxMs < 1000, JSON.stringify(result));
  }
  console.log("EVIDENCE_METRICS " + JSON.stringify({
    inputCharacters: { before, after }, additionalModelCalls: 0, additionalTimers: 0,
    storage: writesByPhase, timings,
  }));
});

if (process.env.SG_EVIDENCE_CLAUDE_SESSION) test("read-only real mixed-session acceptance", async () => {
  const sessionFile = process.env.SG_EVIDENCE_CLAUDE_SESSION;
  const session = /([^/\\]+)\.jsonl$/.exec(sessionFile)[1];
  const conversationId = "herdr:claude:" + Buffer.from(session.toLowerCase()).toString("base64url");
  const messages = {};
  for (const [index, line] of readFileSync(sessionFile, "utf8").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!["user", "assistant"].includes(row.type) || !row.message) continue;
    assert.ok(!row.sessionId || row.sessionId === session);
    const content = row.message.content;
    const text = typeof content === "string" ? content : (content || [])
      .filter(block => !["thinking", "reasoning"].includes(block.type)).map(block => block.text || "").filter(Boolean).join("\n");
    if (!text.trim() || (row.type === "user" && !isAgentTaskMessage({ role: row.type, text }))) continue;
    const id = row.uuid || row.message.id || `line:${index + 1}`;
    messages[id] = { id, source: { role: row.type, text, capturedAt: Date.parse(row.timestamp || "") || 0,
      locator: { ordinal: index + 1 } }, auto: { order: index + 1 } };
  }
  const anchor = "2fdc5f18-fb8e-4c44-a1a4-9b082a5d7163";
  assert.ok(messages[anchor]);
  const { graph } = fixture(conversationId);
  const node = graph.nodes.task_career;
  node.auto.title = "\u843d\u5b9e\u5fb7\u56fd\u5168\u804c\u4e0e Web3 \u975e\u6280\u672f\u5c97\u6c42\u804c\u8def\u7ebf\uff0c\u5e76\u5efa\u7acb\u53ef\u6838\u9a8c\u7684\u516c\u5f00\u6295\u7814\u4f5c\u54c1\u96c6";
  node.auto.summary = "";
  node.auto.messageRefs = [{ conversationId, messageId: anchor }];
  const evidence = { id: conversationId, messages, source: {}, auto: {}, semantic: {} };
  const funcs = organizerFunctions();
  const part = [{ id: anchor, role: "assistant", text: messages[anchor].source.text }];
  const inputChars = () => JSON.stringify(incrementalWire(funcs.semanticInput(graph, evidence, [], part)).input).length;
  const before = inputChars(), start = performance.now();
  await supplementTaskMessageRefs(graph, [node.id], async () => evidence);
  const elapsedMs = performance.now() - start, after = inputChars();
  const refs = core.effectiveMessageRefs(node), ids = refs.map(ref => ref.messageId);
  const knownDecisions = [
    "bfa890d2-509d-4ad3-a813-d772117577c3",
    "e3b02627-4ccd-4bc2-880c-5cb981857907",
    "23de2e0f-5fa6-49af-8780-19fa78933379",
  ];
  const rows = refs.map(ref => {
    const m = messages[ref.messageId], text = m.source.text;
    return { messageId: ref.messageId, role: m.source.role, chars: text.length,
      thesisOnly: /(?:\u6bd5\u8bbe|\u8bba\u6587)/.test(text) &&
        !/(?:web3|\u6c42\u804c|\u5fb7\u56fd|\u4f5c\u54c1\u96c6)/i.test(text) };
  });
  console.log("REAL_EVIDENCE_METRICS " + JSON.stringify({ conversationId, messagesAvailable: Object.keys(messages).length,
    selected: rows, totalChars: rows.reduce((n, row) => n + row.chars, 0),
    knownDecisionRefsRetained: knownDecisions.filter(id => ids.includes(id)), inputChars: { before, after }, elapsedMs }));
  assert.ok(refs.length > 1 && refs.length <= TASK_MESSAGE_REF_LIMIT);
  assert.ok(rows.some(row => row.role === "user"));
  assert.ok(!rows.some(row => row.thesisOnly));
  assert.ok(knownDecisions.every(id => ids.includes(id)), "all three explicit user corrections are retained");
  assert.ok(rows.reduce((n, row) => n + row.chars, 0) <= SOURCE_MESSAGE_MAX_CHARS);
  assert.equal(after, before);
});
