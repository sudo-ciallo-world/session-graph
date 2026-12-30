import assert from "node:assert/strict";
import { inactiveAgentNodeIds, laneOf, tidyOrder } from "./task-presentation.js";
const card = (id, tidy, user = {}, extra = {}) => ({ id, type: "Task", tidy, user, auto: {}, ...extra });
const order = node => node.user?.order ?? 0, ids = rows => rows.map(node => node.id).join();
// 没整理过：交回原来的排法。
assert.equal(tidyOrder([card("a"), card("b")], order), null);
// 分类在前，整理出来的先后在后；他改过的分类优先；拿不准的最后。
const rows = [card("ask", { ask: "?", order: 1, at: 10 }), card("opt", { lane: "optional", order: 2, at: 10 }),
  card("p2", { lane: "push", order: 5, at: 10 }), card("p1", { lane: "push", order: 3, at: 10 }),
  card("mine", { lane: "optional", order: 4, at: 10 }, { lane: "daily" })];
assert.equal(ids(tidyOrder(rows, order)), "p1,p2,mine,opt,ask");
assert.equal(laneOf(rows[4]), "daily");
// 整理之后他又拖过：同一类里听他的。
const moved = [card("p1", { lane: "push", order: 3, at: 10 }, { order: 1, orderAt: 20 }), card("p2", { lane: "push", order: 5, at: 10 }, { order: 0, orderAt: 20 })];
assert.equal(ids(tidyOrder(moved, order)), "p2,p1");
moved.forEach(node => { node.tidy.at = 30; });  // 再整理一次，又按整理的
assert.equal(ids(tidyOrder(moved, order)), "p1,p2");
// 来源会话都关了：整理过的卡和它上面几层还在，没整理过的照旧收起。
const gone = { source: { conversationId: "closed-chat", createdBy: "ai" } };
const graph = { nodes: { root: card("root", undefined, {}, { type: "Project", ...gone }), kept: card("kept", { lane: "push", order: 1 }, { parentId: "root" }, gone),
  old: card("old", undefined, { parentId: "root" }, gone) }, edges: {}, agentSessions: {}, bindings: {}, tabToConversation: {} };
const hidden = inactiveAgentNodeIds(graph);
assert.deepEqual([hidden.has("root"), hidden.has("kept"), hidden.has("old")], [false, false, true]);
console.log("tidy lanes ok");
