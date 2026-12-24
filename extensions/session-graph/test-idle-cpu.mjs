import assert from "node:assert/strict";
import test from "node:test";
import { createGraphMemory } from "./graph-memory.js";
import { emptyGraph } from "./graph-core.js";
import { readLocal, writeLocal, GRAPH_STORAGE_KEY as KEY, AGENT_SESSIONS_KEY as AGENTS,
  agentSessionsSignature, mergeAgentSessions } from "./graph-storage.js";
import { installHerdrSources } from "./herdr-source-bridge.js";
import { installPresenceView } from "./herdr-presence-view.js";

test("legacy migration moves sessions atomically and a restarted reader retains tasks and bindings", async () => {
  const previous = globalThis.chrome;
  const graph = emptyGraph();
  graph.agentSessions = { TEST_ONLY: { id: "TEST_ONLY", open: true, observedAt: 10 } };
  graph.nodes.TEST_ONLY = { id: "TEST_ONLY", user: { parentId: "manual", order: 7 } };
  graph.bindings.TEST_ONLY = { taskId: "TEST_ONLY" };
  let stored = { [KEY]: structuredClone(graph), [AGENTS]: { obsolete: true } }, fail = false;
  globalThis.chrome = { storage: { local: {
    get: async keys => Object.fromEntries(keys.map(key => [key, structuredClone(stored[key])])),
    set: async values => { if (fail) throw Error("TEST ONLY disk"); Object.assign(stored, structuredClone(values)); },
  } } };
  try {
    assert.deepEqual((await readLocal(KEY))[KEY], graph, "legacy graph wins over an orphan new key");
    await writeLocal({ [KEY]: graph });
    assert.deepEqual(stored[KEY].agentSessions, {});
    assert.deepEqual(stored[AGENTS], graph.agentSessions);
    assert.deepEqual((await readLocal(KEY))[KEY], graph);
    const next = { TEST_ONLY: { ...graph.agentSessions.TEST_ONLY, state: "blocked" } };
    const graphBefore = structuredClone(stored[KEY]);
    await writeLocal({ [AGENTS]: next });
    assert.deepEqual(stored[KEY], graphBefore);
    assert.equal((await readLocal(KEY))[KEY].agentSessions.TEST_ONLY.state, "blocked");
    const archived = { id: "TEST_ONLY_closed", open: false, closureEvidence: { version: 2 } };
    await writeLocal({ [KEY]: { ...graph, agentSessions: { ...next, TEST_ONLY_closed: archived } } });
    assert.equal(stored[AGENTS].TEST_ONLY_closed, undefined);
    assert.deepEqual((await readLocal(KEY))[KEY].agentSessions.TEST_ONLY_closed, archived);
    await writeLocal({ [KEY]: { ...graph, agentSessions: next } });
    const durableBeforeFailure = structuredClone(stored[KEY]);
    fail = true;
    await assert.rejects(writeLocal({ [KEY]: { ...graph, nodes: {} } }), /disk/);
    assert.deepEqual(stored[KEY], durableBeforeFailure);
    assert.deepEqual(mergeAgentSessions(structuredClone(stored[KEY]), next).bindings, graph.bindings);
  } finally { globalThis.chrome = previous; }
});

test("graph memory avoids repeated disk reads, isolates failed mutations, and follows external changes", async () => {
  let loads = 0, release;
  let stored = { nodes: { TEST_ONLY: { user: { title: "initial" } } }, agentSessions: {} };
  const memory = createGraphMemory(async () => { loads++; return stored; });
  const [a, b] = await Promise.all([memory.read(), memory.read()]);
  assert.equal(loads, 1);
  a.nodes.TEST_ONLY.user.title = "uncommitted";
  assert.equal(b.nodes.TEST_ONLY.user.title, "initial");
  assert.equal((await memory.read()).nodes.TEST_ONLY.user.title, "initial");
  memory.commitSessions({ TEST_ONLY: { state: "working" } });
  assert.equal((await memory.sessions()).TEST_ONLY.state, "working");
  assert.deepEqual(await memory.presence(), { agentSessions: { TEST_ONLY: { state: "working" } }, replyChecks: {} });
  assert.equal(loads, 1);
  stored = { ...stored, nodes: { TEST_ONLY: { user: { title: "external" } } } };
  memory.acceptChanges({ [KEY]: { newValue: stored } }, "local");
  assert.equal((await memory.read()).nodes.TEST_ONLY.user.title, "external");
  const slow = createGraphMemory(async () => {
    await new Promise(resolve => { release = resolve; }); return stored;
  });
  const pending = slow.read();
  await new Promise(resolve => setImmediate(resolve));
  slow.commit({ nodes: { newest: {} } }); release();
  assert.ok((await pending).nodes.newest);
});

test("own graph write echoes keep the in-memory graph; external writes still reload", async () => {
  let loads = 0, own = null;
  const memory = createGraphMemory(async () => { loads++; return { nodes: { TEST_ONLY: {} }, agentSessions: {} }; },
    { ownWrite: value => value?.data === own });
  await memory.read();
  memory.commit({ nodes: { TEST_ONLY: { committed: true } }, agentSessions: {} });
  own = "TEST_ONLY_ENCODED";
  memory.acceptChanges({ [KEY]: { newValue: { storageFormat: "session-graph-gzip-v1", data: own } } }, "local");
  assert.equal((await memory.read()).nodes.TEST_ONLY.committed, true);
  assert.equal(loads, 1, "own echo does not reparse the stored graph");
  memory.acceptChanges({ [KEY]: { newValue: { storageFormat: "session-graph-gzip-v1", data: "OTHER" } } }, "local");
  await memory.read();
  assert.equal(loads, 2, "another context's write is still followed");
});

test("heartbeat fields never count as semantic changes, real states and closure evidence do", () => {
  const a = { x: { state: "working", observedAt: 1, closureObservedOpenAt: 1 } };
  const b = { x: { ...a.x, observedAt: 900, closureObservedOpenAt: 900 } };
  assert.equal(agentSessionsSignature(a), agentSessionsSignature(b));
  b.x.state = "blocked";
  assert.notEqual(agentSessionsSignature(a), agentSessionsSignature(b));
});

test("hidden views stop fast ticks and resume at three seconds without keeping an offscreen worker", async () => {
  const original = { chrome: globalThis.chrome, document: globalThis.document, window: globalThis.window,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const events = new Map(), timers = new Map();
  let messages = 0, next = 0;
  globalThis.document = { hidden: false, addEventListener: (name, fn) => events.set(name, fn) };
  globalThis.window = { addEventListener: (name, fn) => events.set(name, fn) };
  globalThis.chrome = { runtime: { sendMessage: async () => { messages++; } } };
  globalThis.setTimeout = (fn, delay) => { const id = ++next; timers.set(id, { fn, delay }); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  try {
    installPresenceView();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(messages, 1);
    assert.equal([...timers.values()][0].delay, 3000);
    document.hidden = true;
    await events.get("visibilitychange")();
    assert.equal(timers.size, 0);
    assert.equal(messages, 1);
    document.hidden = false;
    await events.get("visibilitychange")();
    assert.equal(messages, 2);
    events.get("pagehide")();
    assert.equal(timers.size, 0);
  } finally { Object.assign(globalThis, original); }
});

test("unreachable and incomplete inventories preserve state; mass loss stays guarded and disabled sources create no offscreen", async () => {
  const previous = globalThis.chrome;
  let listener, mode = "online", enabled = true, offscreens = 0;
  const observations = [], active = Array.from({ length: 4 }, (_, i) => ({ id: "TEST_ONLY_" + i, open: true }));
  globalThis.chrome = {
    storage: { local: {
      get: async () => ({ "ctg:herdr-sources:v1": { enabled, semanticNew: false } }),
      set: async values => { enabled = values["ctg:herdr-sources:v1"].enabled; },
    } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: "TEST_ONLY", getURL: p => "chrome-extension://TEST_ONLY/" + p,
      onStartup: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } } },
  };
  try {
    const bridge = installHerdrSources({
      ensureOffscreen: async () => { offscreens++; },
      service: async route => {
        if (mode === "offline") throw Error("TEST ONLY offline");
        if (route === "/herdr/sessions") return { complete: mode !== "partial", observedAt: Date.now(),
          sessions: mode === "missing" ? [] : active };
        return { complete: true, messages: [], session: {} };
      },
      getSessions: async () => active,
      presence: async (sessions, at, options) => observations.push({ sessions, at, options }),
      evidence: async () => ({}), ingest: async () => {},
    });
    await bridge.sync();
    const count = observations.length;
    for (const failure of ["offline", "partial"]) {
      mode = failure;
      await assert.rejects(bridge.refreshPresence());
      assert.equal(observations.length, count);
    }
    mode = "missing";
    await bridge.refreshPresence();
    assert.equal(observations.at(-1).options.confirmed, false);
    mode = "online";
    await bridge.refreshPresence();
    assert.equal(observations.at(-1).sessions.length, 4);
    await new Promise(resolve => listener({ type: "SG_AGENT_SETTINGS", payload: { enabled: false } },
      { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/sidepanel.html" }, resolve));
    assert.equal((await bridge.refreshPresence()).disabled, true);
    assert.equal(offscreens, 0);
  } finally { globalThis.chrome = previous; }
});

test("a presence response started before explicit close cannot reopen the session", async () => {
  const previous = globalThis.chrome;
  let listener, blocked = false, release, writes = 0, closes = 0;
  globalThis.chrome = {
    storage: { local: { get: async () => ({ "ctg:herdr-sources:v1": { enabled: true } }) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: "TEST_ONLY", getURL: p => "chrome-extension://TEST_ONLY/" + p,
      onStartup: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } } },
  };
  try {
    const bridge = installHerdrSources({
      service: async route => {
        if (route === "/herdr/close") return { closed: true, observedAt: Date.now() };
        if (route === "/herdr/sessions") {
          if (blocked) await new Promise(resolve => { release = resolve; });
          return { complete: true, sessions: [{ id: "TEST_ONLY" }], observedAt: Date.now() };
        }
        return { complete: true, session: {}, messages: [] };
      },
      closed: async () => { closes++; }, presence: async () => { writes++; },
      evidence: async () => ({}), ingest: async () => {},
    });
    await bridge.sync();
    const before = writes;
    blocked = true;
    const pending = bridge.refreshPresence();
    await new Promise(resolve => setImmediate(resolve));
    const result = await new Promise(resolve => listener({
      type: "SG_AGENT_CLOSE", payload: { conversationId: "TEST_ONLY" },
    }, { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/agent-session.html" }, resolve));
    assert.equal(result.ok, true);
    release();
    assert.equal((await pending).superseded, true);
    assert.equal(writes, before);
    assert.equal(closes, 1);
  } finally { release?.(); globalThis.chrome = previous; }
});
