import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, openConversationNodeIds } from "./graph-core.js";
import { taskPresentation } from "./task-presentation.js";
import { closeConversationTasks, restoreLegacyWebClosures } from "./task-lifecycle.js";
import { reconcileAgentPresence } from "./herdr-source.js";
import { agentQueueRows } from "./agent-queue.js";

const fixture = () => {
  const g = emptyGraph();
  for (const [id, type, parentId] of [["outer","Project",null],["project","Project","outer"],
    ["task","Task","project"],["branch","Branch","task"],["question","Question","branch"]])
    g.nodes[id] = { id, type, auto: { parentId, messageRefs: [{conversationId:"herdr:test",messageId:"u"}] }, user: {} };
  g.bindings["herdr:test"] = {taskId:"task",projectId:"outer"};
  g.agentSessions = {"herdr:test":{id:"herdr:test",sessionId:"test",title:"TEST ONLY",open:true,hasTask:true}};
  return g;
};
test("active source identity appears only on binding and nearest project", () => {
  const g=fixture(),rows=taskPresentation(g);
  for(const id of ["project","task"])assert.equal(rows.get(id).agents.length,1);
  for(const id of ["outer","branch","question"])assert.equal(rows.get(id).agents.length,0);
  g.agentSessions["herdr:test"].dormant=true;
  assert.equal(taskPresentation(g).get("task").agents.length,0);
  g.nodes.task.auto.messageRefs.push({conversationId:"web",messageId:"r"});
  assert.deepEqual(taskPresentation(g).get("task").webSources,[]);
  g.tabToConversation={42:"web"};
  assert.equal(taskPresentation(g).get("task").webSources[0].tabId,"42");
});
test("web closure and legacy migration preserve work, reopening restores visibility", () => {
  const g=emptyGraph();
  g.nodes.task={id:"task",type:"Task",auto:{messageRefs:[{conversationId:"web",messageId:"r"}]},user:{}};
  g.bindings.web={taskId:"task"};
  closeConversationTasks(g,"web",new Set(),10);
  assert.notEqual(g.nodes.task.user.status,"resolved");
  assert.equal(openConversationNodeIds(g).has("task"),false);
  g.tabToConversation={42:"web"};
  assert.equal(openConversationNodeIds(g).has("task"),true);
  g.nodes.task.user={status:"resolved",completionReason:"gpt_tab_closed"};
  assert.equal(restoreLegacyWebClosures(g),true);
  assert.equal(g.nodes.task.user.status,"normal");
});
test("confirmed closure preserves waiting work and its visible subtree", () => {
  const g=fixture();
  g.nodes.task.user={waiting:true,manualWaiting:true};
  reconcileAgentPresence(g,[{id:"herdr:test"}],5);
  reconcileAgentPresence(g,[],10,{confirmed:false});
  assert.notEqual(g.nodes.task.user.accepted,true);
  reconcileAgentPresence(g,[],20,{confirmed:true});
  assert.notEqual(g.nodes.task.user.accepted,true);
  reconcileAgentPresence(g,[],40,{confirmed:true});
  assert.notEqual(g.nodes.task.user.accepted,true);
  assert.notEqual(g.nodes.task.user.status,"resolved");
  assert.equal(g.nodes.task.user.waiting,true);
  assert.equal(g.nodes.task.user.completionReason,undefined);
});
test("inventory retains accepted-but-blocked VHR task and includes non-submitted native sessions", () => {
  const g=fixture();g.nodes.task.user.accepted=true;g.agentSessions["herdr:test"].state="blocked";
  let rows=agentQueueRows(g,[{id:"receipt",sessionId:"test",nodeId:"task",phase:"waiting_input"}]);
  assert.equal(rows.length,1);assert.equal(rows[0].phase,"waiting_input");
  assert.equal(rows[0].graphAccepted,true);
  assert.equal(rows[0].session.id,"herdr:test");
  rows=agentQueueRows(g,[]);assert.equal(rows.length,1);assert.equal(rows[0].native,true);
});
