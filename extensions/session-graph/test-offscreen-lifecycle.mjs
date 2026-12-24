import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

test("new worker and explicit cancellation abort only the owned offscreen calls", async () => {
  const calls = [], responses = [];
  let receive;
  const analyze = (_input, _settings, { signal }) => new Promise((_resolve, reject) => {
    calls.push(signal);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const source = (await readFile(new URL("./offscreen.js", import.meta.url), "utf8"))
    .replace('import { semanticAdapter } from "./semantic-adapter.js";', "");
  vm.runInNewContext(source, {
    semanticAdapter: { analyzeIncrement: analyze },
    AbortController, crypto,
    Worker: class {},
    chrome: { runtime: { onMessage: { addListener(listener) { receive = listener; } } } },
  });
  const send = message => receive(message, {}, response => responses.push(response));
  send({ type: "SG_OFFSCREEN_ANALYZE", payload: { requestId: "old", owner: "worker-a" } });
  send({ type: "SG_OFFSCREEN_OWNER", owner: "worker-b" });
  assert.equal(calls[0].aborted, true);
  assert.equal(calls[0].reason.code, "MODEL_INTERRUPTED");
  send({ type: "SG_OFFSCREEN_ANALYZE", payload: { requestId: "new", owner: "worker-b" } });
  send({ type: "SG_OFFSCREEN_CANCEL", requestId: "old" });
  assert.equal(calls[1].aborted, false);
  send({ type: "SG_OFFSCREEN_CANCEL", requestId: "new" });
  assert.equal(calls[1].reason.code, "MODEL_CHANNEL_TIMEOUT");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(responses.filter(response => response.ok === false).length, 2);
});
