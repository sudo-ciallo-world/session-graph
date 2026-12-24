import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const sent = [];
let stopVisible = true;
let mainTarget = {};
let receiveMessage;
const content = { textContent: "TEST ONLY completed assistant reply", closest: () => root };
const root = {
  nodeType: 1,
  matches: selector => selector.includes("[data-turn-id]"),
  closest: () => root,
  getAttribute: name => ({
    "data-turn-id": "test-turn",
    "data-message-author-role": "assistant",
  })[name] || null,
  querySelectorAll: () => [],
  querySelector: selector => selector === ".markdown" ? content : null,
};
const document = {
  body: {},
  visibilityState: "visible",
  matches: () => false,
  querySelectorAll: selector => selector.includes("[data-turn-id]") ? [root] : [],
  querySelector: selector => selector.includes("stop-button") ? (stopVisible ? {} : null)
    : selector.includes("[data-turn-id]") ? root
      : selector === "main" ? mainTarget : null,
  addEventListener() {},
  removeEventListener() {},
};
class Observer {
  constructor(callback) { this.callback = callback; Observer.current = this; }
  observe(target, options) { this.target = target; this.options = options; }
  disconnect() {}
}
const runtime = {
  chrome: {
    runtime: {
      sendMessage: async message => { sent.push(message); return { ok: true }; },
      onMessage: { addListener(listener) { receiveMessage = listener; }, removeListener() {} },
    },
  },
  URL,
  document, location: { href: "https://chatgpt.com/c/test-only", pathname: "/c/test-only" },
  window: { addEventListener() {}, removeEventListener() {} },
  Node: { ELEMENT_NODE: 1, DOCUMENT_POSITION_FOLLOWING: 4 },
  MutationObserver: Observer,
  performance, setTimeout, clearTimeout, setInterval, clearInterval,
};
runtime.globalThis = runtime;
let previousDisposed = false;
runtime.__chatGptSessionGraphRuntime = { version: 9, dispose() { previousDisposed = true; } };
vm.runInNewContext(await readFile(new URL("./content.js", import.meta.url), "utf8"), runtime);
try {
  assert.equal(previousDisposed, true, "upgrading existing pages must restart capture and recover completed replies");
  for (let attempt = 0; attempt < 30 && !sent.some(m => m.type === "SG_SESSION_SNAPSHOT"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(sent[0]?.payload.messages[0]?.streaming, true);
  assert.equal(sent[0]?.payload.baseline, true, "initial history is a baseline");
  assert.equal(Observer.current.options.characterData, true);
  content.textContent += " updated";
  Observer.current.callback([{
    target: { nodeType: 3, parentElement: content },
    addedNodes: [], removedNodes: [],
  }]);
  for (let attempt = 0; attempt < 80 && !sent.some(m => m.type === "SG_MESSAGE_BATCH"); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal(sent.find(m => m.type === "SG_MESSAGE_BATCH")?.payload.messages[0]?.text,
    content.textContent, "text-node changes must be captured while streaming");
  stopVisible = false; // Outside <main>: no observed DOM mutation at all.
  for (let attempt = 0; attempt < 40 &&
      !sent.some(m => m.type === "SG_MESSAGE_BATCH" && !m.payload.messages[0]?.streaming); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(sent.find(m => m.type === "SG_MESSAGE_BATCH" && !m.payload.messages[0]?.streaming)
    ?.payload.messages[0]?.streaming, false,
    "the bounded stream check must capture completion without a message mutation");
  mainTarget = {};
  for (let attempt = 0; attempt < 45 && Observer.current.target !== mainTarget; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(Observer.current.target, mainTarget,
    "the observer must reattach after ChatGPT replaces its main container");
  assert.equal(sent.filter(m => m.type === "SG_SESSION_SNAPSHOT").at(-1)?.payload.baseline,
    false, "a replacement container is a live snapshot, not fresh history");
  const captureResult = await new Promise(resolve => {
    assert.equal(receiveMessage({ type: "SG_CAPTURE_SNAPSHOT" }, {}, resolve), true);
  });
  assert.equal(captureResult.ok, true);
  const wakeSnapshot = sent.filter(m => m.type === "SG_SESSION_SNAPSHOT").at(-1);
  assert.equal(wakeSnapshot.payload.baseline, true, "same-document wake can request a fresh baseline");
  assert.equal(wakeSnapshot.payload.messages[0].text, content.textContent);
  assert.equal(wakeSnapshot.payload.messages[0].streaming, false);
  console.log("reply stream: off-main completion, text mutation, main replacement and wake capture passed");
} finally {
  runtime.__chatGptSessionGraphRuntime.dispose();
}
