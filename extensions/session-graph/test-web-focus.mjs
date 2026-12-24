import assert from "node:assert/strict";
import { checkedWebTarget, conversationWebFocus, nodeWebFocus, focusWebConversation } from "./web-focus.js";
import { pendingFixture } from "./pending-source-fixture.mjs";
import { sidebarSnapshot, installSidebarQueueBridge } from "./sidebar-queue-bridge.js";

const target = { conversationId: "TEST_ONLY_GPT", url: "https://chatgpt.com/c/TEST_ONLY_GPT" };
assert.deepEqual(checkedWebTarget({ ...target, url: target.url + "?tracking=1#reply" }), target);
for (const url of ["https://evil.invalid/c/TEST_ONLY_GPT", "javascript:alert(1)", "https://chatgpt.com/c/other",
  "https://user@example.com/c/TEST_ONLY_GPT", "https://chatgpt.com:1234/c/TEST_ONLY_GPT",
  "https://chatgpt.com/c/TEST_ONLY_GPT/delete"])
  assert.throws(() => checkedWebTarget({ ...target, url }));
const graph = pendingFixture();
const before = JSON.stringify(graph), node = graph.bindings[target.conversationId].taskId;
assert.equal(conversationWebFocus(graph, target.conversationId).enabled, false);
const sources = { [target.conversationId]: { url: target.url } };
assert.deepEqual(nodeWebFocus(graph, node, sources).target, target);
assert.deepEqual(sidebarSnapshot(graph, Date.now(), sources).webFocusByNode[node].target, target);
assert.equal(JSON.stringify(graph), before);

let tabs = [], calls = [], fail = false, claimed = [], receipts = [], supported = false;
globalThis.chrome = {
  tabs: {
    query: async () => tabs,
    update: async (id, value) => { calls.push(["update", id, value]); return { id, windowId: 5, active: true }; },
    create: async value => { calls.push(["create", value]); return { id: 6, windowId: 5, active: true }; },
  },
  windows: { update: async (id, value) => { calls.push(["window", id, value]); if (fail) throw Error("TEST ONLY refused"); return value; } },
  storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  alarms: { onAlarm: { addListener() {} }, create() {} },
};
tabs = [{ id: 4, windowId: 5, pendingUrl: "https://chat.openai.com/c/TEST_ONLY_GPT" }];
assert.equal((await focusWebConversation(target)).tabId, 4);
assert.deepEqual(calls.map(c => c[0]), ["update", "window"]);
tabs = []; calls = [];
assert.equal((await focusWebConversation(target)).tabId, 6);
assert.deepEqual(calls[0], ["create", { url: target.url, active: true }]);
calls = [];
await assert.rejects(focusWebConversation(target, { expiresAt: Date.now() - 1 }), /过期/);
assert.equal(calls.length, 0);
const oldQuery = chrome.tabs.query;
chrome.tabs.query = async () => { await new Promise(r => setTimeout(r, 20)); return []; };
await assert.rejects(focusWebConversation(target, { expiresAt: Date.now() + 5 }), /过期/);
assert.equal(calls.length, 0, "expiry during tab query prevents late activation");
chrome.tabs.query = oldQuery;
fail = true;
await assert.rejects(focusWebConversation(target), /refused/);
fail = false;

const bridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", state: { sidebar_queue_supported: true } }),
  getGraph: async () => graph, acknowledgeReply: async () => { throw Error("must not acknowledge navigation"); },
  request: async (_cfg, path, body) => {
    if (path === "/sidebar-queue") return { requests: [], webFocusSupported: supported };
    if (path === "/web/focus/claim") { const items = claimed; claimed = []; return { requests: items }; }
    if (path === "/web/focus/receipt") receipts.push(body);
    return {};
  },
});
await bridge.sync();
await bridge.syncNavigation();
supported = true;
claimed = [{ requestId: "TEST_ONLY", target, expiresAt: Date.now() + 10000 }];
await bridge.syncNavigation();
await bridge.syncNavigation();
assert.equal(receipts.length, 1);
assert.equal(receipts[0].ok, true);
claimed = [{ requestId: "TEST_ONLY_expired", target, expiresAt: Date.now() - 1 }];
await bridge.syncNavigation();
assert.equal(receipts.at(-1).ok, false);
assert.match(receipts.at(-1).error, /过期/);
assert.equal(JSON.stringify(graph), before);
console.log("PASS web target identity, disabled legacy, existing/new tabs, window feedback, expiry and single claim without task/ACK changes");

let graphBlocked = false;
const slowBridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", state: { sidebar_queue_supported: true } }),
  getGraph: async () => { graphBlocked = true; return new Promise(() => {}); },
  acknowledgeReply: async () => { throw Error("must not acknowledge navigation"); },
  request: async (_cfg, path, body) => {
    if (path === "/sidebar-queue") return { requests: [], webFocusSupported: false };
    if (path === "/web/focus/claim") { const items = claimed; claimed = []; return { requests: items }; }
    if (path === "/web/focus/receipt") receipts.push(body);
    return {};
  },
});
await new Promise(resolve => setTimeout(resolve, 10));
assert.equal(graphBlocked, true);
const count = receipts.length;
claimed = [{ requestId: "TEST_ONLY_slow_graph", target, expiresAt: Date.now() + 10000 }];
await slowBridge.syncNavigation();
assert.equal(receipts.length, count + 1, "blocked Graph snapshot must not block claim/receipt or require cached capability");
assert.equal(receipts.at(-1).ok, true);
console.log("PASS independent jump polling while Graph write/reconcile remains blocked and snapshot capability is absent");
