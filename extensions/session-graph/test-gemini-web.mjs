// Gemini chats: address -> id -> address, and every place that has to know the site.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WEB_CHAT_PATTERNS, webConversationId, webProvider, webSource } from "./web-source.js";
import { checkedWebTarget } from "./web-focus.js";
import { pendingSource } from "./pending-source.js";
import { isChatPage } from "./panel-automation.js";

const id = "gemini:d4390402f4403d41";
test("reads the chat id from every Gemini address shape", () => {
  for (const path of ["/app/d4390402f4403d41", "/u/1/app/d4390402f4403d41", "/gem/coding-partner/d4390402f4403d41", "/u/2/gem/abc/d4390402f4403d41/"])
    assert.equal(webConversationId(`https://gemini.google.com${path}?hl=de`), id, path);
  for (const path of ["/", "/app", "/u/1/app", "/gem/coding-partner", "/library", "/share/d4390402f4403d41"])
    assert.equal(webConversationId(`https://gemini.google.com${path}`), null, path);
  assert.equal(webConversationId("http://gemini.google.com/app/d4390402f4403d41"), null);
  assert.equal(webProvider("https://gemini.google.com.evil.test/app/x"), "");
});

test("builds the address back and only jumps to a matching one", () => {
  assert.deepEqual(webSource(id), { provider: "gemini", kind: "gemini_web", label: "Gemini 网页", url: "https://gemini.google.com/app/d4390402f4403d41" });
  // The second signed-in account keeps its /u/1/, otherwise Google opens the chat under the wrong account.
  const url = "https://gemini.google.com/u/1/app/d4390402f4403d41";
  assert.equal(checkedWebTarget({ conversationId: id, url: `${url}?x=1#y` }).url, url);
  assert.throws(() => checkedWebTarget({ conversationId: "gemini:0000000000000000", url }));
});

test("shown as Gemini 网页, by id or by address", () => {
  for (const row of [{ conversationId: id }, { url: webSource(id).url }, { sourceKind: "gemini_web" }])
    assert.equal(pendingSource(row).label, "Gemini 网页");
  assert.equal(pendingSource({ conversationId: id, agentKind: "gemini" }).sourceKind, "agent");
});

test("the manifest and the page tools cover the site", async () => {
  const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
  const pattern = "https://gemini.google.com/*";
  assert.ok(manifest.host_permissions.includes(pattern) && WEB_CHAT_PATTERNS.includes(pattern));
  assert.ok(manifest.web_accessible_resources[0].matches.includes(pattern));
  const scripts = manifest.content_scripts.filter(entry => entry.matches.includes(pattern)).flatMap(entry => entry.js);
  assert.deepEqual(scripts, ["panel-page.js", "content-gemini.js", "content.js"]);
  assert.ok(isChatPage("https://gemini.google.com/app"));
});

test("never enabled is not a failure, losing the permission afterwards is", async () => {
  const { monitorWebCapture } = await import("./web-capture-health.js");
  const allowed = new Set(["https://chatgpt.com/*", "https://claude.ai/*"]), kept = {}, sent = [], badge = [];
  const chrome = {
    permissions: { contains: async ({ origins }) => allowed.has(origins[0]) },
    storage: { local: { get: async key => ({ [key]: kept[key] }), set: async value => { Object.assign(kept, value); } } },
    action: { setBadgeText: async ({ text }) => badge.push(text), setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  const monitor = monitorWebCapture({ chrome, report: async data => { sent.push(data.missing); } });
  await monitor.update(true);
  allowed.add("https://gemini.google.com/*"); await monitor.update(true);
  allowed.delete("https://gemini.google.com/*"); await monitor.update(true);
  allowed.delete("https://claude.ai/*"); await monitor.update(true);
  assert.deepEqual(sent, [[], ["gemini.google.com"], ["claude.ai", "gemini.google.com"]]);
  assert.deepEqual(badge, ["", "!", "!"]);
});
