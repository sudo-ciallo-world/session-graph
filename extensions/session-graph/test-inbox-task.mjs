import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, effectiveParentId } from "./graph-core.js";
import { inboxTaskNodes, hydrateInboxTasks, resolveInboxTask, currentTaskRows, partitionInboxItems } from "./inbox-task.js";
import { mayPlan } from "./taskquay-core.js";

function node(id, type="Task", parent=null, inboxId=null, user={}) {
  return { id, type, auto: { title:id, status:"normal", parentId:parent, order:9,
    messageRefs:inboxId ? [{conversationId:"ctg-inbox",messageId:inboxId}] : [] }, user };
}
test("Inbox child references reuse their nearest Task, with no duplicate or manual changes", () => {
  const graph=emptyGraph();
  graph.nodes={t:node("t","Task",null,null,{parentId:"project",order:4}),
    project:node("project","Project"),q:node("q","Question","t","i"),c:node("c","Conclusion","t","i")};
  const before=structuredClone(graph);
  assert.deepEqual(inboxTaskNodes(graph,"i").map(n=>n.id),["t"]);
  assert.equal(resolveInboxTask(graph,{id:"i",text:"TEST ONLY"}).nodeId,"t");
  assert.deepEqual(hydrateInboxTasks(graph,[{id:"i",text:"TEST ONLY"}]).created,[]);
  assert.deepEqual(graph,before);
});
test("Hydration is idempotent, available before model review, and does not lock user structure", () => {
  const graph=emptyGraph();
  graph.nodes.other=node("other","Task",null,null,{order:14,parentId:null});
  const before=structuredClone(graph.nodes.other);
  const item={id:"fresh",text:"TEST ONLY 新任务",capturedAt:1};
  const first=hydrateInboxTasks(graph,[item]);
  assert.equal(first.created.length,1);
  const id=first.created[0],task=graph.nodes[id];
  assert.deepEqual(hydrateInboxTasks(graph,[item]).created,[]);
  assert.equal(resolveInboxTask(graph,item).nodeId,id);
  assert.equal(task.user.lockedFields,undefined);
  assert.equal(effectiveParentId(task),null);
  assert.deepEqual(graph.nodes.other,before);
  const row=currentTaskRows(graph).find(n=>n.id===id);
  assert.equal(row.unreviewed,true);
  assert.equal(row.importanceTier,undefined);
  assert.equal(currentTaskRows(graph).some(n=>n.id==="other"),false,"closed unrelated task stays out");
});
test("unreviewed captures use FIFO tail order while leaving room for the next AI review", () => {
  const graph=emptyGraph();
  graph.nodes.reviewed=node("reviewed","Task",null,"reviewed");
  graph.priority.items.reviewed={id:"reviewed",decision:"keep"};
  graph.priority.orderedTaskIds=["reviewed"];
  const newer={id:"newer",text:"TEST ONLY newer",capturedAt:20,priority:"high"};
  const older={id:"older",text:"TEST ONLY older",capturedAt:10};
  hydrateInboxTasks(graph,[newer,older]);
  assert.deepEqual(currentTaskRows(graph).map(row=>row.id),["reviewed","inbox_task_older","inbox_task_newer"]);
  assert.equal(graph.nodes.inbox_task_newer.user.priority,"high");
  assert.equal(graph.nodes.inbox_task_newer.user.lockedFields,undefined);
  assert.equal(graph.priority.items.inbox_task_newer,undefined,"capture does not invent an AI assessment");
});
test("Closed Inbox work moves to history and is never recreated or executable", () => {
  const graph=emptyGraph();
  graph.nodes={
    accepted:node("accepted","Task",null,"accepted",{accepted:true}),
    done:node("done","Task",null,"done",{status:"resolved"}),
    deleted:node("deleted","Task",null,"deleted",{deleted:true}),
    excluded:node("excluded","Task",null,"excluded"),
    acceptedParent:node("acceptedParent","Project",null,null,{accepted:true}),
    child:node("child","Task","acceptedParent","child"),
    doneOrphan:node("doneOrphan","Conclusion",null,"orphan",{status:"resolved"}),
  };
  graph.priority.excludedTaskIds=["excluded"];
  const before=structuredClone(graph);
  const items=["accepted","done","deleted","excluded","child","orphan"].map(id=>({id,text:"TEST ONLY"}));
  assert.deepEqual(hydrateInboxTasks(graph,items).created,[]);
  const rows=currentTaskRows(graph);
  assert.deepEqual(rows.map(row=>row.id),[]);
  assert.ok(rows.every(row=>row.inactive===true));
  const groups=partitionInboxItems(graph,items);
  assert.deepEqual(groups.history.map(item=>item.id),["accepted","done","child","orphan"]);
  assert.deepEqual(groups.active.map(item=>item.id),[]);
  assert.deepEqual(groups.other.map(item=>item.id),["deleted","excluded"]);
  assert.equal(mayPlan(graph,"child"),false,"accepted ancestors also block automatic Prompt generation");
  assert.equal(mayPlan(graph,"excluded"),false);
  assert.deepEqual(graph,before);
  assert.throws(()=>resolveInboxTask(graph,items[2]),/不会重新创建/);
});
test("all unreviewed captures enter the current panel even if a persisted source loses its copied refs",()=>{
  const graph=emptyGraph(),items=[{id:"source",text:"TEST ONLY source"},{id:"new",text:"TEST ONLY new"}];
  graph.nodes.existing=node("existing");
  graph.nodes.existing.source={createdBy:"inbox",inboxId:"source"};
  assert.deepEqual(hydrateInboxTasks(graph,items).created,["inbox_task_new"]);
  assert.deepEqual(currentTaskRows(graph).map(row=>row.id),["existing","inbox_task_new"]);
  assert.equal(partitionInboxItems(graph,items).history.length,0);
});
test("an Inbox entry linked to both completed and unfinished tasks stays current until all are completed",()=>{
  const graph=emptyGraph(),item={id:"mixed",text:"TEST ONLY mixed"};
  graph.nodes={a:node("a","Task",null,"mixed",{accepted:true}),b:node("b","Task",null,"mixed")};
  assert.deepEqual(partitionInboxItems(graph,[item]).active,[item]);
  graph.nodes.b.user.status="resolved";
  assert.deepEqual(partitionInboxItems(graph,[item]).history,[item]);
});
test("Multiple Task ancestors require explicit selection; merged references follow the existing target", () => {
  const graph=emptyGraph();
  graph.nodes={a:node("a","Task",null,"i"),b:node("b","Task",null,"i"),
    old:node("old","Task",null,"merged",{mergedInto:"b"})};
  assert.throws(()=>resolveInboxTask(graph,{id:"i",text:"TEST ONLY"}),/多个任务/);
  assert.equal(resolveInboxTask(graph,{id:"merged",text:"TEST ONLY"}).nodeId,"b");
});
test("Reviewed order is preserved; excluded Inbox remains annotated and unrelated history stays out", () => {
  const graph=emptyGraph();
  graph.nodes={a:node("a","Task",null,"a"),b:node("b","Task",null,"b"),
    c:node("c","Task",null,"c"),closed:node("closed")};
  graph.priority.orderedTaskIds=["b","closed","a"];
  graph.priority.items={a:{id:"a",decision:"keep"},b:{id:"b",decision:"keep"},closed:{id:"closed"}};
  assert.deepEqual(currentTaskRows(graph).map(r=>r.id),["b","a","c"]);
  assert.equal(currentTaskRows(graph)[2].unreviewed,true);
  graph.priority.items.c={id:"c",decision:"exclude"};
  assert.deepEqual(currentTaskRows(graph).map(r=>r.id),["b","a"]);
});
