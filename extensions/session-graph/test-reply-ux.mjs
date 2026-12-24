import assert from "node:assert/strict";
import { emptyGraph, createUserNode, effectiveTitle } from "./graph-core.js";
import { recordReplyChecks, replyCheckRows, highestPriorityNodeId, pruneClosedReplyChecks, dismissReplyCheck } from "./reply-checks.js";
import { createOptimisticEdits } from "./optimistic-edits.js";

const first = createUserNode(emptyGraph(), { type:"Task", title:"TEST ONLY low" });
const second = createUserNode(first.graph, { type:"Task", title:"TEST ONLY high" });
const graph = second.graph;
graph.priority.orderedTaskIds = [second.nodeId, first.nodeId];
graph.priority.items = {
  [first.nodeId]: { importanceTier: "low" },
  [second.nodeId]: { importanceTier: "high" },
};
graph.bindings = { low:{taskId:first.nodeId}, high:{taskId:second.nodeId} };
const evidence = id => ({ source:{conversationId:id}, messages:{} });
const reply = {id:"a",role:"assistant",text:"TEST ONLY reply",streaming:false};
recordReplyChecks(graph,evidence("low"),[reply],true,1);
assert.equal(replyCheckRows(graph).length,1,"the latest completed reply is recovered on an open page");
delete graph.replyChecks.low;
recordReplyChecks(graph,evidence("low"),[{...reply,streaming:true}],false,2);
assert.equal(replyCheckRows(graph).length,0,"streaming is not completion");
recordReplyChecks(graph,evidence("low"),[reply],false,3);
recordReplyChecks(graph,evidence("high"),[reply],false,4);
const rankedRows = replyCheckRows(graph);
assert.deepEqual(rankedRows.map(r=>r.nodeId),[second.nodeId,first.nodeId]);
assert.deepEqual(rankedRows.map(r=>r.queueRank),[1,2]);
assert.deepEqual(rankedRows.map(r=>r.priorityTier),["high","low"]);
graph.priority.orderedTaskIds = [first.nodeId, second.nodeId];
assert.deepEqual(replyCheckRows(graph).map(r=>r.nodeId),[first.nodeId,second.nodeId],
  "pending replies follow the current priority order after it changes");
graph.priority.orderedTaskIds = [second.nodeId, first.nodeId];
graph.bindings.high.taskId = first.nodeId;
assert.equal(replyCheckRows(graph).find(r => r.conversationId === "high").nodeId, first.nodeId,
  "a current conversation binding takes precedence over the captured task snapshot");
graph.bindings.high.taskId = second.nodeId;
assert.equal(highestPriorityNodeId(graph),second.nodeId);
graph.replyChecks.high.dismissed = true;
assert.equal(replyCheckRows(graph).length,1);
recordReplyChecks(graph,{source:{conversationId:"high"},messages:{a:{source:{text:reply.text},auto:{streaming:false}}}},[reply],false,5);
assert.equal(replyCheckRows(graph).length,1,"unchanged capture must not revive an acknowledged reply");
recordReplyChecks(graph,{source:{conversationId:"high"},messages:{a:{source:{text:"partial"},auto:{streaming:true}}}},[reply],true,6);
assert.equal(replyCheckRows(graph).length,2,"an observed completion after navigation still alerts");
const priorUser = { source: { role: "user", text: "TEST ONLY question" }, auto: { order: 1 } };
recordReplyChecks(graph, { source: { conversationId: "snapshot" }, messages: { u: priorUser } },
  [{ ...reply, id: "snapshot-answer" }], true, 7);
assert.equal(graph.replyChecks.snapshot?.messageId, "snapshot-answer",
  "a new assistant first seen in a replacement-main snapshot must alert");
recordReplyChecks(graph, evidence("history"), [reply], true, 8);
assert.equal(graph.replyChecks.history.messageId, "a", "an already completed reply must not be missed at injection");
delete graph.replyChecks.history;
const completedHistory = { source: { conversationId: "live-snapshot" }, messages: {
  u: { source: { role: "user", text: "old question" }, auto: { order: 0 } },
  a: { source: { role: "assistant", text: "old answer" }, auto: { order: 1, streaming: false } },
} };
recordReplyChecks(graph, completedHistory, [{ ...reply, id: "new-answer" }], false, 9);
assert.equal(graph.replyChecks["live-snapshot"]?.messageId, "new-answer",
  "a later live snapshot may contain a newly completed reply after old history");
delete graph.replyChecks["live-snapshot"];
delete graph.replyChecks.snapshot;
graph.tabToConversation = { 101: "low", 102: "high" };
assert.equal(replyCheckRows(graph, new Set(["low", "high"])).length, 2);
assert.deepEqual(replyCheckRows(graph, new Set(["low"])).map(row => row.conversationId), ["low"],
  "sidebar presence filtering hides stale replies even before background suppression");
assert.deepEqual(replyCheckRows(graph, new Set()), [],
  "no awake conversations means no sidebar reply reminders");
assert.equal(graph.replyChecks.high.dismissed, false, "view filtering does not mark replies reviewed");
delete graph.tabToConversation[102];
assert.equal(pruneClosedReplyChecks(graph, new Set(Object.values(graph.tabToConversation))), 1);
assert.equal(replyCheckRows(graph).length, 1, "closing a conversation completes its pending reminder");
assert.equal(graph.replyChecks.high.dismissed, true, "the completed identity remains durable");
assert.equal(pruneClosedReplyChecks(graph, new Set(Object.values(graph.tabToConversation))), 0,
  "repeated presence checks do not rewrite completed reminders");
recordReplyChecks(graph,{source:{conversationId:"high"},messages:{a:{source:{text:reply.text},auto:{streaming:false}}}},
  [reply],true,7);
assert.equal(replyCheckRows(graph).length, 1, "reopening the same reply does not restore the reminder");

const queueGraph = emptyGraph();
const queueEvidence = { source: { conversationId: "queue", title: "TEST ONLY conversation" }, messages: {} };
const answer = (id, text, ordinal, streaming = false) => ({
  id, role: "assistant", text, streaming, locator: { ordinal },
});
recordReplyChecks(queueGraph, queueEvidence, [answer("first", "first reply", 1)], false, 10);
recordReplyChecks(queueGraph, queueEvidence, [answer("second", "second reply", 3)], false, 11);
assert.equal(Object.keys(queueGraph.replyChecks).length, 1, "one queue entry per conversation");
assert.equal(queueGraph.replyChecks.queue.messageId, "second", "later replies replace the previous entry");
assert.equal(queueGraph.replyChecks.queue.preview, "second reply");
recordReplyChecks(queueGraph, queueEvidence, [answer("first", "older changed reply", 1)], false, 12);
assert.equal(queueGraph.replyChecks.queue.messageId, "second", "older message updates cannot replace the latest reply");
recordReplyChecks(queueGraph, queueEvidence, [answer("second", "regenerating", 3, true)], false, 13);
assert.equal(replyCheckRows(queueGraph).length, 1, "regeneration keeps the previous completed reply visible");
assert.equal(queueGraph.replyChecks.queue.preview, "second reply");
queueGraph.replyChecks.queue.dismissed = true;
queueEvidence.messages.second = {
  source: { role: "assistant", text: "second reply", locator: { ordinal: 3 } },
  auto: { order: 3, streaming: false },
};
recordReplyChecks(queueGraph, queueEvidence, [answer("second", "second reply", 3)], false, 14);
assert.equal(replyCheckRows(queueGraph).length, 0, "completed queue items stay hidden on unchanged capture");
recordReplyChecks(queueGraph, queueEvidence, [answer("third", "third reply", 5)], false, 15);
assert.equal(replyCheckRows(queueGraph).length, 1, "a fresh reply returns after explicit completion");
assert.equal(queueGraph.replyChecks.queue.messageId, "third");
assert.equal(replyCheckRows(queueGraph)[0].title, "TEST ONLY conversation", "unbound conversations remain identifiable");
assert.equal(dismissReplyCheck(queueGraph, "queue", 14, 16), false,
  "a delayed visit cannot clear a reply that completed after the visit");
queueGraph.nodes.task = { id: "task", type: "Task", user: { waiting: true, accepted: false } };
queueGraph.replyChecks.queue.taskId = "task";
assert.equal(dismissReplyCheck(queueGraph, "queue", 15, 16), true);
assert.deepEqual(queueGraph.nodes.task.user, { waiting: true, accepted: false },
  "visiting or closing a reply does not change its linked task");
assert.equal(dismissReplyCheck(queueGraph, "queue", 15, 17), false,
  "repeated visits are no-op writes");
recordReplyChecks(queueGraph, queueEvidence, [answer("fourth", "fourth reply", 7)], false, 18);
assert.equal(replyCheckRows(queueGraph).length, 1, "a new reply returns after automatic completion");

const recoveryGraph = emptyGraph();
const recoveryEvidence = { source: { conversationId: "recovery" }, messages: {
  prior: { source: { role: "assistant", text: "completed before reload" }, auto: { order: 1, streaming: false } },
} };
const recoveredMessages = [
  answer("older", "older reply", 0),
  answer("prior", "completed before reload", 1),
  answer("generating", "still generating", 3, true),
];
recordReplyChecks(recoveryGraph, recoveryEvidence, recoveredMessages, true, 20);
assert.equal(Object.keys(recoveryGraph.replyChecks).length, 1);
assert.equal(recoveryGraph.replyChecks.recovery.messageId, "prior",
  "the prior completed reply is recovered while the next reply is generating");
recoveryGraph.replyChecks.recovery.dismissed = true;
recordReplyChecks(recoveryGraph, recoveryEvidence, recoveredMessages, true, 21);
assert.equal(recoveryGraph.replyChecks.recovery.dismissed, true,
  "page refresh cannot restore a reply explicitly marked complete");

const state={graph:structuredClone(graph),editingNodeId:first.nodeId,editOriginal:{}};
const stale=structuredClone(state.graph), notices=[];
let done;
const editor=createOptimisticEdits({state,render(){},toast:m=>notices.push(m),request:()=>new Promise(resolve=>{done=resolve;})});
const save=editor.save(first.nodeId,{title:"TEST ONLY renamed"},{title:"TEST ONLY renamed"});
// Confirmed-save contract: the title changes only after the worker accepted it.
await Promise.resolve();
assert.equal(effectiveTitle(state.graph.nodes[first.nodeId]),"TEST ONLY low","unconfirmed edit is not shown as saved");
assert.equal(editor.busy(first.nodeId),true,"save is pending");
done({ok:true});await save;
assert.equal(effectiveTitle(state.graph.nodes[first.nodeId]),"TEST ONLY renamed");
assert.equal(state.editingNodeId,null,"editor closes after the save is confirmed");
assert.match(notices.at(-1),/已保存/);
state.editingNodeId=first.nodeId;
const failing=createOptimisticEdits({state,render(){},toast(){},request:async()=>{throw Error("TEST ONLY failure");}});
await failing.save(first.nodeId,{title:"unsaved"},{title:"unsaved"});
assert.equal(state.editingNodeId,first.nodeId);
assert.equal(failing.draft(first.nodeId).title,"unsaved");
assert.equal(effectiveTitle(state.graph.nodes[first.nodeId]),"TEST ONLY renamed");
console.log("reply UX: history, streaming, priority, acknowledgment, immediate edit and failure recovery passed");
