// The 来源 row: one chip per kind of source, never "GPT 网页 | GPT 网页 | GPT 网页".
import test from "node:test";
import assert from "node:assert/strict";
import { agentSourceKind, groupSources, sourceKindLabel } from "./source-row.js";

const shape = groups => groups.map(({ kind, own, below }) => [kind, own.length, below.length]);

test("chats of one kind share a chip and keep their own list", () => {
  const groups = groupSources({ own: [
    { id: "a", kind: "gpt_web" }, { id: "claude:b", kind: "claude_web" }, { id: "c", kind: "gpt_web" }, { id: "gemini:d", kind: "gemini_web" } ] });
  assert.deepEqual(shape(groups), [["gpt_web", 2, 0], ["claude_web", 1, 0], ["gemini_web", 1, 0]]);
  assert.deepEqual(groups[0].own.map(item => item.id), ["a", "c"]);
});

test("chats of the cards below join the same chip and are not counted twice", () => {
  const groups = groupSources({ provenance: "手动创建", own: [{ id: "a", kind: "gpt_web" }],
    below: [{ id: "a", kind: "gpt_web" }, { id: "b", kind: "gpt_web" }, { id: "origin:1", kind: "manual" }, { id: "herdr:codex:1", kind: "agent:codex" }] });
  assert.deepEqual(shape(groups), [["manual", 1, 1], ["gpt_web", 1, 1], ["agent:codex", 0, 1]]);
});

test("what only lives below comes last, chats before origins", () => {
  const groups = groupSources({ own: [{ id: "herdr:claude:1", kind: "agent:claude" }],
    below: [{ id: "origin:1", kind: "desk" }, { id: "gemini:x", kind: "gemini_web" }] });
  assert.deepEqual(groups.map(group => group.kind), ["agent:claude", "gemini_web", "desk"]);
  assert.deepEqual(groupSources({}), []);
});

test("labels", () => {
  assert.equal(sourceKindLabel("gemini_web"), "Gemini 网页");
  assert.equal(sourceKindLabel("agent:claude"), "Claude Code");
  assert.equal(sourceKindLabel("manual"), "手动");
  assert.equal(agentSourceKind("parked-codex"), "agent:codex");
  assert.equal(agentSourceKind("something-new"), "agent");
});
