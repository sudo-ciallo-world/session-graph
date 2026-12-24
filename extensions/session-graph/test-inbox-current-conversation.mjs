import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, openConversationNodeIds } from "./graph-core.js";
import { currentTaskRows } from "./inbox-task.js";
import { mayPlan } from "./taskquay-core.js";
import { focusedDisplayNodeId } from "./focusflow-bridge.js";
const node=(id,type,parentId,refs=[],user={})=>({
  id,type,auto:{title:id,parentId,status:"normal",messageRefs:refs},user,
});
const ref=id=>({conversationId:"ctg-inbox",messageId:id});

test("Inbox is an always-open source: include full task branches, not unrelated siblings",()=>{
  const graph=emptyGraph();
  graph.nodes={
    project:node("project","Project",null),
    task:node("task","Task","project"),
    cited:node("cited","Question","task",[ref("i")]),
    branch:node("branch","Branch","task"),
    step:node("step","NextAction","branch"),
    unrelated:node("unrelated","Task","project"),
    closed:node("closed","Task",null),
  };
  const before=structuredClone(graph);
  const ids=openConversationNodeIds(graph);
  for(const id of ["project","task","cited","branch","step"])assert.ok(ids.has(id),id+" must be in current conversation");
  assert.equal(ids.has("unrelated"),false);
  assert.equal(ids.has("closed"),false);
  assert.deepEqual(graph,before,"view projection must not reparent or reorder");
});
test("completed Inbox ancestors leave current work but remain inspectable without changing dispatch guards",()=>{
  const graph=emptyGraph();
  graph.nodes={
    project:node("project","Project",null,[],{accepted:true}),
    task:node("task","Task","project",[ref("i")]),
    step:node("step","NextAction","task"),
    excluded:node("excluded","Task",null,[ref("e")]),
  };
  graph.priority.excludedTaskIds=["excluded"];
  const before=structuredClone(graph);
  const ids=openConversationNodeIds(graph);
  assert.equal(ids.has("task"),false);
  assert.equal(ids.has("step"),false);
  assert.ok(openConversationNodeIds(graph,{includeAccepted:true}).has("step"));
  const rows=currentTaskRows(graph);
  assert.equal(rows.find(row=>row.id==="task"),undefined);
  // AI-excluded tasks leave task views and wait in 需要你判断 (decision-queue.js).
  assert.equal(rows.find(row=>row.id==="excluded"),undefined);
  assert.equal(mayPlan(graph,"task"),false);
  assert.equal(mayPlan(graph,"excluded"),false);
  assert.deepEqual(graph,before);
});

test("visible Inbox history cannot supply FocusFlow or sidebar focus through descendants",()=>{
  for (const state of ["accepted", "resolved", "excluded"]) {
    const graph=emptyGraph();
    graph.nodes={
      parent:node("parent","Task",null,[ref("i")]),
      step:node("step","NextAction","parent"),
    };
    if(state==="excluded")graph.priority.excludedTaskIds=["parent"];
    else graph.nodes.parent.user=state==="accepted"?{accepted:true}:{status:"resolved"};
    graph.view.userFocusNodeId="step";
    graph.now.nextActionId="step";
    assert.ok(openConversationNodeIds(graph,{includeAccepted:true}).has("step"),"history remains inspectable");
    assert.equal(focusedDisplayNodeId(graph),null,state+" ancestor blocks focus");
  }
  const graph=emptyGraph();
  graph.nodes={task:node("task","Task",null,[ref("i")])};
  graph.nodes.task.auto.status="resolved";
  assert.equal(focusedDisplayNodeId(graph),"task","AI status is not explicit completion");
});
