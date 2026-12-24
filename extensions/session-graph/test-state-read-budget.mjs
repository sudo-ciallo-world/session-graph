import assert from "node:assert/strict";
import { singleFlight, visitRecords } from "./state-read-budget.js";

let calls = 0, release;
const read = singleFlight(() => {
  calls++;
  return new Promise(resolve => { release = resolve; });
});
const requests = Array.from({ length: 100 }, () => read());
await Promise.resolve();
assert.equal(calls, 1);
assert.ok(requests.every(request => request === requests[0]));
release({ revision: 1 });
await Promise.all(requests);
const next = read();
await Promise.resolve();
assert.equal(calls, 2);
release({ revision: 2 });
assert.deepEqual(await next, { revision: 2 });

let attempts = 0;
const retry = singleFlight(async () => {
  if (++attempts === 1) throw Error("storage unavailable");
  return "recovered";
});
await assert.rejects(retry(), /storage unavailable/);
assert.equal(await retry(), "recovered");

let live = 0, peak = 0;
const visited = [];
await visitRecords(["a", "b", "c"], async key => {
  assert.equal(typeof key, "string");
  peak = Math.max(peak, ++live);
  return { [key]: { id: key } };
}, async (key, value) => {
  await Promise.resolve();
  visited.push(value.id);
  live--;
});
assert.equal(peak, 1);
assert.deepEqual(visited, ["a", "b", "c"]);
await assert.rejects(visitRecords(["a", "b"], async () => {
  throw Error("read failed");
}, () => assert.fail("must not visit failed read")), /read failed/);
console.log("PASS single-flight, fresh follow-up, failure recovery, sequential corpus scan");
