import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyGraph, currentConversationIds, openConversationNodeIds } from "./graph-core.js";
import { hydrateAgentSession, reconcileAgentPresence, agentTaskStatusLabel } from "./herdr-source.js";
import { openReplyConversationIds, recordReplyChecks, dismissReplyCheck, replyCheckRows } from "./reply-checks.js";
import { agentViewerConversationId, sourceSyncLabel } from "./conversation-presence.js";
import { installHerdrSources } from "./herdr-source-bridge.js";

const source = { id: "herdr:codex:TEST_ONLY", agent: "codex", sessionId: "TEST_ONLY",
  paneId: "TEST:p1", terminalId: "test-terminal", title: "TEST ONLY Agent task",
  state: "idle", dormant: false };
test("native sessions share Graph visibility and reply ACK without fake browser tabs", () => {
  const graph = emptyGraph();
  const message = { id: "answer", role: "assistant", text: "TEST ONLY answer", streaming: false, locator: { ordinal: 1 } };
  const task = { id: "task", role: "user", text: "TEST ONLY Agent task" };
  const { nodeId } = hydrateAgentSession(graph, { ...source, observedAt: Date.now() }, [task, message]);
  assert.ok(currentConversationIds(graph).has(source.id));
  assert.ok(openConversationNodeIds(graph).has(nodeId));
  assert.deepEqual(graph.tabToConversation, {});
  const evidence = { source: { conversationId: source.id, title: source.title }, messages: {} };
  recordReplyChecks(graph, evidence, [message], true, 10);
  assert.equal(replyCheckRows(graph, openReplyConversationIds(graph)).length, 1);
  dismissReplyCheck(graph, source.id, 10, 11);
  evidence.messages.answer = { source: { text: message.text }, auto: {} };
  recordReplyChecks(graph, evidence, [message], true, 12);
  assert.equal(replyCheckRows(graph, openReplyConversationIds(graph)).length, 0);
  assert.notEqual(graph.nodes[nodeId].user?.accepted, true);
});
test("a new turn after task acceptance creates a continuation without undoing acceptance", () => {
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, source, [{ id: "u1", role: "user", text: "first" }]);
  assert.equal(graph.nodes[nodeId].auto.agentTaskMessageId, "u1");
  graph.nodes[nodeId].user = { accepted: true, title: "Accepted task", parentId: "manual-parent" };
  const next = hydrateAgentSession(graph, source, [
    { id: "u1", role: "user", text: "first" }, { id: "u2", role: "user", text: "continue" },
  ]);
  assert.notEqual(next.nodeId, nodeId);
  assert.equal(graph.nodes[nodeId].user.accepted, true);
  assert.equal(graph.bindings[source.id].taskId, next.nodeId);
  assert.equal(graph.nodes[next.nodeId].user.accepted, undefined);
  assert.equal(graph.nodes[next.nodeId].auto.agentTaskMessageId, "u2");
});
test("Agent task detail references the first real prompt, not injected setup or the latest reply", () => {
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, source, [
    { id: "setup", role: "user", text: "# AGENTS.md instructions\nTEST ONLY setup" },
    { id: "environment", role: "user", text: "<environment_context>TEST ONLY</environment_context>" },
    { id: "task", role: "user", text: "TEST ONLY full task requirements" },
    { id: "answer", role: "assistant", text: "TEST ONLY result" },
  ]);
  assert.equal(graph.nodes[nodeId].auto.agentTaskMessageId, "task");
  assert.deepEqual(graph.nodes[nodeId].auto.messageRefs.map(ref => ref.messageId),
    ["setup", "environment", "task", "answer"]);
});
test("the native viewer supports current-page context without becoming a browser presence", () => {
  const base = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
  assert.equal(agentViewerConversationId(base + "agent-session.html?conversation=herdr%3Acodex%3Atest", base), "herdr:codex:test");
  assert.equal(agentViewerConversationId("https://example.com/agent-session.html?conversation=herdr:test", base), null);
});
test("manual hierarchy, waiting, titles and acceptance survive Agent refreshes", () => {
  const graph = emptyGraph(), { nodeId } = hydrateAgentSession(graph, source, [
    { id: "task", role: "user", text: "TEST ONLY Agent task" },
  ]);
  graph.nodes[nodeId].user = { title: "My title", parentId: "my-parent", order: 7,
    waiting: true, manualWaiting: true, accepted: true };
  const before = structuredClone(graph.nodes[nodeId].user);
  hydrateAgentSession(graph, { ...source, title: "new automatic name", state: "working" }, [
    { id: "task", role: "user", text: "TEST ONLY Agent task" },
  ]);
  assert.deepEqual(graph.nodes[nodeId].user, before);
  hydrateAgentSession(graph, { ...source, dormant: true }, [
    { id: "task", role: "user", text: "TEST ONLY Agent task" },
  ]);
  assert.equal(openReplyConversationIds(graph).has(source.id), false);
  assert.equal(graph.replyChecks[source.id].awaitingBaseline, true);
  reconcileAgentPresence(graph, [], 20);
  assert.equal(graph.agentSessions[source.id].open, true, "missing parked pane is not a confirmed closure");
  assert.deepEqual(graph.nodes[nodeId].user, before);
});

test("closing one source does not complete a task shared with a sleeping Agent", () => {
  const graph = emptyGraph(), { nodeId } = hydrateAgentSession(graph, source, [
    { id: "task", role: "user", text: "TEST ONLY Agent task" },
  ]);
  const sleeping = { ...source, id: "herdr:codex:SLEEPING", sessionId: "SLEEPING", dormant: true };
  hydrateAgentSession(graph, sleeping, [], { taskId: nodeId });
  reconcileAgentPresence(graph, [sleeping], 30);
  assert.equal(graph.agentSessions[source.id].open, false);
  assert.notEqual(graph.nodes[nodeId].user.status, "resolved");
  assert.equal(graph.replyChecks[sleeping.id].awaitingBaseline, true);
});

test("a reused pane cannot bind a different native session to an old execution job", async () => {
  const original = globalThis.chrome;
  const job = { paneId: source.paneId, sessionId: "DIFFERENT_SESSION", nodeId: "TEST_ONLY_OLD_TASK" };
  globalThis.chrome = {
    storage: { local: { get: async () => ({
      "ctg:herdr-sources:v1": { enabled: true, semanticNew: false },
      "ctg:taskquay:v1": { herdrSubmissions: [job] },
    }) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { onStartup: { addListener() {} }, onMessage: { addListener() {} } },
  };
  const batches = [];
  try {
    const bridge = installHerdrSources({
      service: async route => route === "/herdr/sessions"
        ? { complete: true, sessions: [source], observedAt: 1 }
        : { session: source, messages: [], complete: true, cursor: 0, revision: "TEST_ONLY" },
      ingest: async batch => batches.push(batch), presence: async () => {},
      evidence: async () => ({ auto: { agentInitialComplete: true } }),
    });
    await bridge.sync();
    assert.equal(batches.at(-1).taskId, undefined);
    job.sessionId = source.sessionId; await bridge.sync();
    assert.equal(batches.at(-1).taskId, job.nodeId);
  } finally { globalThis.chrome = original; }
});

test("native results use live source labels without completing their tasks", () => {
  const graph = emptyGraph(), now = Date.now();
  const { nodeId } = hydrateAgentSession(graph, { ...source, observedAt: now }, [
    { id: "task", role: "user", text: "TEST ONLY Agent task" },
    { id: "answer", role: "assistant", text: "TEST ONLY finished", streaming: false },
  ]);
  const node = graph.nodes[nodeId], session = graph.agentSessions[source.id];
  assert.equal(agentTaskStatusLabel(graph, node, now), "成果待验收");
  assert.equal(sourceSyncLabel(graph, 0), "1 个 Agent 会话");
  assert.notEqual(node.user.accepted, true);
  session.state = "working";
  assert.equal(agentTaskStatusLabel(graph, node, now), "Agent 执行中");
  session.state = "blocked";
  assert.equal(agentTaskStatusLabel(graph, node, now), "等你回答");
  session.observedAt = now - 90001;
  assert.equal(agentTaskStatusLabel(graph, node, now), "状态待核对");
  session.dormant = true;
  assert.equal(agentTaskStatusLabel(graph, node, now), "Agent 已休眠");
  assert.equal(sourceSyncLabel(graph, 0), "");
});

test("mass pane disappearance and failed inventories never authorize acceptance", async () => {
  const original = globalThis.chrome, observations = [];
  globalThis.chrome = {
    storage:{local:{get:async()=>({"ctg:herdr-sources:v1":{enabled:true,semanticNew:false}})}},
    alarms:{create(){},onAlarm:{addListener(){}}},
    runtime:{onStartup:{addListener(){}},onMessage:{addListener(){}}},
  };
  let fail=false;
  try {
    const bridge=installHerdrSources({
      getSessions:async()=>[1,2,3].map(i=>({id:"herdr:"+i,open:true})),
      service:async()=>{if(fail)throw Error("TEST ONLY offline");return {complete:true,sessions:[],observedAt:Date.now()};},
      presence:async(_sessions,_at,options)=>observations.push(options),ingest:async()=>{},evidence:async()=>({}),
    });
    await bridge.sync();
    assert.equal(observations.at(-1).confirmed,false);
    const count=observations.length;fail=true;
    await assert.rejects(bridge.refreshPresence(),/offline/);
    assert.equal(observations.length,count);
  } finally {globalThis.chrome=original;}
});
