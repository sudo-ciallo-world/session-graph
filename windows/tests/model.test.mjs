import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fixture, mockModel, sampleId, sampleReply, sampleUrl, sandbox, until } from "./fixture.mjs";

async function capture(f) {
  const url = `http://127.0.0.1:${f.receipt().port}${sampleUrl}`;
  const source = { source: "web", conversationId: sampleId, url, title: "Weather app" };
  const interaction = (type, payload) => f.request("/interaction", { id: randomUUID(), type, payload });
  assert.equal((await interaction("presence", { ...source, state: "open", observedAt: Date.now() })).ok, true);
  const messages = [
    { id: "weather-question", role: "user", text: "What should I check?", order: 0 },
    { id: "weather-reply", role: "assistant", text: sampleReply, order: 1,
      locator: { kind: "message-id", value: "weather-reply", ordinal: 1 } },
  ];
  assert.equal((await interaction("capture", { ...source, baseline: true, messages })).ok, true);
  return f.request("/prioritize", { conversationId: sampleId });
}

async function install(t) {
  const model = await mockModel();
  const f = fixture(sandbox(), { config: model.config });
  t.after(async () => {
    await model.close();
    const result = await f.run("uninstall");
    assert.equal(result.code, 0, result.text);
    assert.equal(existsSync(f.home), false);
  });
  const start = await f.run();
  assert.equal(start.code, 0, start.text);
  assert.match(start.text, /Model: configured/);
  assert.equal(model.calls.length, 0);
  for (const file of ["installation.json", "extension/instance.js"]) {
    assert.ok(!readFileSync(join(f.home, file), "utf8").includes(model.config.SG_MODEL_API_KEY));
  }
  return { f, model };
}

const cards = async f => Object.values((await f.request("/graph-ui")).graph.nodes)
  .filter(node => node.id.startsWith("reply-card:"));

test("local Chat Completions receives the reply and the saved card links back to its source", async t => {
  const { f, model } = await install(t);
  const { taskId, enqueued } = await capture(f);
  assert.equal(enqueued, true);
  await until(() => model.calls.length);
  assert.deepEqual(model.calls, [[{ index: 0, text: sampleReply }]]);
  const card = await until(async () => (await cards(f))[0]);
  assert.equal(card.type, "NextAction");
  assert.equal(card.title, model.title);
  assert.equal(card.parentId, taskId);
  const detail = await f.request(`/node?id=${encodeURIComponent(card.id)}`);
  assert.equal(detail.evidence[0].conversationId, sampleId);
  assert.equal(detail.evidence[0].messageId, "weather-reply");
  const source = await f.request(`/source-location?id=${sampleId}&message=weather-reply`);
  assert.equal(source.kind, "web");
  assert.equal(source.url, `http://127.0.0.1:${f.receipt().port}${sampleUrl}`);
  assert.equal(source.locator.value, "weather-reply");
  const check = await f.run("check");
  assert.equal(check.code, 0, check.text);
  assert.match(check.text, /classified batches: 1/);
  await capture(f);
  const rechecked = await f.run("check");
  assert.equal(rechecked.code, 0, rechecked.text);
  assert.equal(model.calls.length, 1, "reloading the same reply must not send it again");
  assert.equal((await cards(f)).length, 1);
  t.diagnostic(`POST /v1/chat/completions, 1 assistant reply -> ${card.type} -> ${source.locator.value}, no duplicates`);
});

for (const [mode, pattern] of [
  [401, /Model HTTP 401.*SG_MODEL_API_KEY/],
  ["invalid", /model returned an invalid answer/],
  ["offline", /Cannot reach the model.*network.*SG_MODEL_BASE_URL/],
]) {
  test(`model ${mode} is reported by check and does not create a false card`, async t => {
    const { f, model } = await install(t);
    model.mode = mode;
    if (mode === "offline") await model.close();
    await capture(f);
    const result = await until(async () => {
      const state = await f.run("check");
      return state.code !== 0 && state;
    });
    assert.equal(result.code, 1);
    assert.ok(!result.text.includes(model.config.SG_MODEL_API_KEY), "credentials must stay out of diagnostics");
    assert.match(result.text, pattern);
    t.diagnostic(result.text.split("\n").at(-1));
    assert.deepEqual(await cards(f), []);
    if (mode === 401) {
      model.mode = "ok";
      await capture(f);
      const card = await until(async () => (await cards(f))[0]);
      assert.equal(card.title, model.title);
      const recovered = await f.run("check");
      assert.equal(recovered.code, 0, recovered.text);
    }
  });
}
