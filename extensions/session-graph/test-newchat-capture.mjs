import assert from "node:assert/strict";
import test from "node:test";
import { senderConversationId, webConversationId } from "./web-source.js";
import { tabConversationId } from "./tab-presence.js";

const home = "https://chatgpt.com/";
test("a chat started inside the page is accepted although sender.url stays on the home page", () => {
  const sender = { url: home, tab: { url: "https://chatgpt.com/c/real-1" } };
  assert.equal(senderConversationId(sender, "real-1"), "real-1");
  assert.equal(senderConversationId({ url: "https://claude.ai/new", tab: { url: "https://claude.ai/chat/x" } }, "claude:x"), "claude:x");
});
test("a claim matching neither address is still refused", () => {
  assert.equal(senderConversationId({ url: home, tab: { url: "https://chatgpt.com/c/other" } }, "real-1"), null);
  assert.equal(senderConversationId({ url: home, tab: { url: "https://evil.test/c/real-1" } }, "real-1"), null);
  assert.equal(senderConversationId({ url: home, tab: { url: home } }, null), null);
});
test("the local placeholder id is not a conversation", () => {
  assert.equal(webConversationId("https://chatgpt.com/c/local-chatgpt%3Aabc"), null);
  assert.equal(tabConversationId({ url: "https://chatgpt.com/c/local-chatgpt%3Aabc" }), null);
});
