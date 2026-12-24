import assert from "node:assert/strict";
import test from "node:test";
import { createSemanticWorkQueue, inboxContextNodes, boundSemanticInput, SEMANTIC_INPUT_MAX_BYTES } from "./semantic-work.js";
import { semanticAdapter } from "./semantic-adapter.js";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test("queued HTTP gets its complete request budget after acquiring a slot", async () => {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    await wait(110);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) };
  };
  // The fast pass only runs on the Vertex relay (2 slots), so the third call queues.
  const settings = { provider: "api", api: { baseUrl: "http://127.0.0.1:18090/v1", model: "TEST ONLY queue" },
    backup: { headers: { "X-Session-Graph-Token": "TEST-ONLY" } } };
  try {
    const results = await Promise.all(Array.from({ length: 3 },
      () => semanticAdapter.analyzeIncrement({}, settings)));
    assert.equal(requests, 3);
    assert.ok(results[2].timing.queueMs >= 100);
    assert.ok(results[2].timing.requestMs >= 100);
  } finally { globalThis.fetch = original; }
});

test("backlog is coalesced and reads fresh state only when a worker is available", async () => {
  const queue = createSemanticWorkQueue(2);
  let active = 0, peak = 0, state = "before";
  const ran = [], releases = [];
  const job = key => queue.run(key, async () => {
    active++; peak = Math.max(peak, active);
    ran.push([key, state]);
    await new Promise(resolve => releases.push(resolve));
    active--;
    return key;
  });
  const first = job("a"), second = job("b"), third = job("c");
  assert.equal(job("c"), third);
  await wait(0);
  assert.equal(ran.length, 2);
  state = "after manual edit";
  releases.shift()();
  await first;
  await wait(0);
  assert.deepEqual(ran[2], ["c", state]);
  releases.splice(0).forEach(release => release());
  await Promise.all([second, third]);
  assert.equal(peak, 2);
  assert.equal(ran.length, 3);
  assert.equal(await queue.run("c", () => "next batch"), "next batch");
});

test("Inbox context keeps task catalog, branches, ancestors, IDs and original messages in a bounded request", () => {
  const nodes = [{ id: "project", type: "Project", parent_id: "", title: "TEST ONLY" },
    { id: "goal", type: "Goal", parent_id: "project" }];
  for (let i = 0; i < 350; i++) {
    nodes.push({ id: `t${i}`, type: "Task", parent_id: "goal",
      title: "task", summary: "long description ".repeat(1000), user_locked: i === 1 });
    for (let j = 0; j < 10; j++) nodes.push({
      id: `branch-${i}-${j}`, type: "NextAction", parent_id: `t${i}`,
      title: "step", summary: "detail".repeat(1000),
    });
  }
  const before = structuredClone(nodes);
  const context = inboxContextNodes(nodes, ["t1"]);
  assert.equal(context.filter(n => n.type === "Task").length, 350);
  assert.equal(context.filter(n => n.type === "NextAction").length, 10);
  assert.ok(context.some(n => n.id === "goal"));
  assert.equal(context.find(n => n.id === "t1").user_locked, true);
  const messages = [{ id: "inbox-1", existing_task_ids: ["t1"], text: "Complete original requirements" }];
  const bounded = boundSemanticInput({ new_messages: messages, local_graph: {
    nodes: context, edges: [
      { from: "t1", to: "branch-1-0" },
      { from: "t2", to: "branch-2-0" },
    ],
  } });
  assert.deepEqual(bounded.new_messages, messages);
  assert.deepEqual(bounded.local_graph.edges, [{ from: "t1", to: "branch-1-0" }]);
  assert.deepEqual(bounded.local_graph.nodes.map(n => n.id), context.map(n => n.id));
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= SEMANTIC_INPUT_MAX_BYTES);
  assert.deepEqual(nodes, before);
  assert.throws(() => boundSemanticInput({ new_messages: [{ text: "x".repeat(SEMANTIC_INPUT_MAX_BYTES + 1) }],
    local_graph: { nodes: [], edges: [] } }), { code: "MODEL_INPUT_TOO_LARGE" });
});

test("API defaults allow observed high-reasoning latency and keep explicit overrides", async () => {
  const original = globalThis.chrome;
  const stored = {
    "ctg:sol-6.2-high-applied:v1": true, "ctg:gemini38-gateway-applied:v1": true,
    "ctg:semantic-provider:v1": { provider: "api", api: { model: "gemini-3.8-flash-high" },
      reorganization: { provider: "api", api: { model: "gpt-6.2-sol", reasoningMode: "high" } } },
  };
  globalThis.chrome = { storage: { local: {
    get: async () => stored, set: async value => Object.assign(stored, value),
  } } };
  try {
    const settings = await semanticAdapter.getSettings();
    assert.equal(settings.api.requestTimeoutMs, 300000);
    assert.equal(settings.reorganization.api.requestTimeoutMs, 300000);
    assert.equal(settings.reorganization.api.model, "gpt-6.2-sol");
    assert.equal(settings.reorganization.api.reasoningMode, "high");
    settings.api.requestTimeoutMs = 123456;
    assert.equal((await semanticAdapter.saveSettings(settings)).api.requestTimeoutMs, 123456);
  } finally { globalThis.chrome = original; }
});

test("fast pass on Vertex always gets the relay output floor, ordinary or chunked", async () => {
  const original = globalThis.fetch, budgets = [];
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /127\.0\.0\.1:8767\/api\/session-graph\/vertex/);
    budgets.push(JSON.parse(options.body).max_tokens);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) };
  };
  const settings = { provider: "api", api: {
    baseUrl: "http://127.0.0.1:18090/v1", model: "TEST ONLY output budget",
  }, backup: { headers: { "X-Session-Graph-Token": "TEST-ONLY" } } };
  try {
    await semanticAdapter.analyzeIncrement({ new_messages: [{ text: "ordinary inbox" }] }, settings);
    await semanticAdapter.analyzeIncrement({ new_messages: [
      { text: "x".repeat(64000), source_chunk: { start: 0, end: 64000 } },
    ] }, settings);
    assert.deepEqual(budgets, [65536, 65536]);
  } finally { globalThis.fetch = original; }
});
