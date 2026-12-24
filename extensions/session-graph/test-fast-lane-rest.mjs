import assert from "node:assert/strict";
import test from "node:test";
import { semanticAdapter, resetFastLaneHealth, fastLaneHealthState, FAST_LANE_REST_MS, FAST_LANE_REST_MAX_MS } from "./semantic-adapter.js";

const settings = { provider: "api", api: { baseUrl: "http://127.0.0.1:8080/v1", model: "TEST ONLY fast", apiKeys: ["TEST-KEY"] },
  reorganization: { provider: "api", api: { baseUrl: "http://127.0.0.1:8080/v1", model: "TEST ONLY sol", apiKeys: ["TEST-KEY"] } },
  backup: { headers: { "X-Session-Graph-Token": "TEST ONLY token" } } };
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "{\"add_nodes\":[],\"update_nodes\":[],\"add_edges\":[],\"remove_edges\":[]}" } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
const billing = () => new Response("{\"error\":{\"message\":\"Vertex HTTP 403: BILLING_DISABLED\"}}", { status: 403 });
const down = () => new Response("upstream down", { status: 503 });

async function withFetch(handler, run) {
  const original = globalThis.fetch, realNow = Date.now, calls = [];
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return handler(calls.length); };
  resetFastLaneHealth();
  try { await run(calls); } finally { globalThis.fetch = original; Date.now = realNow; resetFastLaneHealth(); }
}
const fail = p => p.then(() => assert.fail("expected failure"), e => e);

test("403 billing rests the lane at once; requests during the rest make no network call", () =>
  withFetch(() => billing(), async calls => {
    const first = await fail(semanticAdapter.analyzeIncrement({}, settings));
    assert.equal(first.code, "MODEL_REQUEST_FAILED");
    assert.ok(first.restUntil > Date.now() + FAST_LANE_REST_MS - 5000);
    for (let i = 0; i < 5; i++) {
      const skip = await fail(semanticAdapter.analyzePriority({}, settings));
      assert.equal(skip.code, "MODEL_LANE_RESTING");
      assert.equal(skip.restUntil, first.restUntil);
    }
    assert.equal(calls.length, 1);
  }));

test("503 needs two in a row; each failed probe doubles the rest up to the cap", () =>
  withFetch(() => down(), async calls => {
    const t0 = Date.now();
    let now = t0; Date.now = () => now;
    assert.equal((await fail(semanticAdapter.analyzeIncrement({}, settings))).restUntil, undefined);
    const rests = [];
    for (let i = 0; i < 6; i++) {
      const e = await fail(semanticAdapter.analyzeIncrement({}, settings));
      rests.push(e.restUntil - now);
      now = e.restUntil + 1;
    }
    assert.deepEqual(rests, [1, 2, 4, 6, 6, 6].map(x => x * FAST_LANE_REST_MS));
    assert.equal(FAST_LANE_REST_MAX_MS, 6 * FAST_LANE_REST_MS);
    assert.equal(calls.length, 7);
  }));

test("a success after a rest clears it; schema-type errors never rest the lane", () =>
  withFetch(n => n === 1 ? billing() : n === 2 ? ok() : new Response("bad", { status: 400 }), async () => {
    let now = Date.now(); const real = Date.now; Date.now = () => now;
    const e = await fail(semanticAdapter.analyzeIncrement({}, settings));
    now = e.restUntil + 1;
    assert.equal((await semanticAdapter.analyzeIncrement({}, settings)).provider, "vertex");
    assert.deepEqual(fastLaneHealthState(), { failures: 0, downUntil: 0, rests: 0, lastError: "" });
    for (let i = 0; i < 3; i++) assert.equal((await fail(semanticAdapter.analyzeIncrement({}, settings))).code, "MODEL_REQUEST_FAILED");
    assert.equal(fastLaneHealthState().downUntil, 0);
    Date.now = real;
  }));

test("Sol reorganization is never blocked by a fast-lane rest", () =>
  withFetch(n => n === 1 ? billing() : ok(), async calls => {
    await fail(semanticAdapter.analyzeIncrement({}, settings));
    await semanticAdapter.analyzeReorganization({ batch: {} }, settings);
    assert.ok(calls.at(-1).includes(":8080"));
  }));
