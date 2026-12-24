import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyGraph, isNodeHidden } from "./graph-core.js";
import { hydrateAgentSession } from "./herdr-source.js";
import { sidebarReplyRows } from "./reply-checks.js";
import { installHerdrSources } from "./herdr-source-bridge.js";

const user = { id: "TEST_ONLY_user", role: "user", text: "TEST ONLY 修复同步" };
const session = { id: "herdr:codex:TEST_ONLY_sync", agent: "codex", title: "Codex",
  sessionId: "TEST_ONLY_sync", state: "working", observedAt: Date.now(), open: true };
test("blank provider sessions and injected bootstrap instructions do not become tasks", () => {
  for (const agent of ["codex", "gemini", "deepseek"]) {
    const graph = emptyGraph(), native = { ...session, id: `herdr:${agent}:TEST_ONLY`, agent, title: agent };
    const result = hydrateAgentSession(graph, native, [
      { id: "bootstrap", role: "user", text: "# AGENTS.md instructions\n<INSTRUCTIONS>rules</INSTRUCTIONS>" },
      { id: "environment", role: "user", text: "<environment_context>cwd</environment_context>" },
    ], { complete: true });
    assert.equal(result.nodeId, null);
    assert.equal(Object.values(graph.nodes).length, 0);
    assert.equal(graph.agentSessions[native.id].hasTask, false);
    const started = hydrateAgentSession(graph, native, [user], { complete: true });
    assert.ok(graph.nodes[started.nodeId], "generic provider title must not suppress a real task");
  }
});
test("live native states enter their queue section without ACK", () => {
  const graph = emptyGraph(), now = Date.now();
  const { nodeId } = hydrateAgentSession(graph, { ...session, observedAt: now }, [user]);
  graph.nodes[nodeId].user.waiting = true;
  graph.replyChecks = { [session.id]: { conversationId: session.id, messageId: "old_answer",
    completedAt: now - 100, dismissed: false } };
  for (const state of ["working", "blocked", "idle", "done", "unknown"]) {
    graph.agentSessions[session.id].state = state;
    const rows = sidebarReplyRows(graph, undefined, now);
    assert.equal(rows.length, state === "unknown" ? 0 : 1, state);
    if (rows.length) {
      assert.equal(rows[0].agentState, state);
      assert.equal(rows[0].section, ["working", "idle"].includes(state) ? "informational" : "attention");
    }
    assert.equal(graph.replyChecks[session.id].dismissed, false);
    assert.equal(graph.nodes[nodeId].user.waiting, true);
  }
  graph.agentSessions[session.id].state = "blocked";
  graph.agentSessions[session.id].observedAt = now - 90001;
  assert.equal(sidebarReplyRows(graph, undefined, now).length, 0);
});
test("unmodified historical empty nodes hide reversibly while manually edited tasks survive", () => {
  const graph = emptyGraph();
  const id = `herdr_task_${session.id}`;
  graph.agentSessions = {};
  graph.nodes[id] = { id, type: "Task", source: { createdBy: "herdr", conversationId: session.id },
    auto: { title: "Codex", messageRefs: [] }, user: {} };
  graph.bindings[session.id] = { taskId: id };
  hydrateAgentSession(graph, session, [], { complete: true });
  assert.equal(isNodeHidden(graph.nodes[id]), true);
  hydrateAgentSession(graph, session, [user], { complete: true });
  assert.equal(isNodeHidden(graph.nodes[id]), false);
  const protectedGraph = structuredClone(graph);
  delete protectedGraph.agentSessions[session.id].hasTask;
  protectedGraph.nodes[id].user.title = "My task";
  hydrateAgentSession(protectedGraph, session, [], { complete: true });
  assert.equal(isNodeHidden(protectedGraph.nodes[id]), false);
});
test("lightweight presence is independent from a slow body and cannot regress to the body snapshot", async () => {
  const original = globalThis.chrome;
  let listener, release, state = "working", seen = [], ingested;
  globalThis.chrome = {
    storage: { local: { get: async () => ({ "ctg:herdr-sources:v1": { enabled: true } }) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: "TEST_ONLY", getURL: p => `chrome-extension://TEST_ONLY/${p}`,
      onStartup: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } } },
  };
  try {
    const body = new Promise(resolve => { release = resolve; });
    const bridge = installHerdrSources({
      service: async route => route === "/herdr/sessions"
        ? { complete: true, observedAt: Date.now(), sessions: [{ ...session, state }] }
        : (await body, { complete: true, session: { ...session, state: "working" }, messages: [user] }),
      presence: async sessions => { seen.push(sessions[0].state); },
      ingest: async batch => { ingested = batch; }, evidence: async () => ({ auto: {} }),
    });
    const slow = bridge.sync();
    await new Promise(resolve => setTimeout(resolve, 10));
    state = "idle";
    const result = await new Promise(resolve => listener({ type: "SG_AGENT_PRESENCE" },
      { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/offscreen.html" }, resolve));
    assert.equal(result.ok, true);
    assert.equal(seen.at(-1), "idle", "presence was blocked by transcript read");
    release(); await slow;
    assert.equal(ingested.session.state, "idle", "late transcript overwrote authoritative idle");
  } finally { release?.(); globalThis.chrome = original; }
});
