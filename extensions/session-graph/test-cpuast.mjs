import assert from "node:assert/strict";
import * as pc from "./priority-core.js";
import { openConversationNodeIds } from "./graph-core.js";

const raw = {}, tasks = [];
for (let i = 0; i < 80; i++) {
  const id = `t${i}`;
  raw[id] = { id, auto: {type:"Task"}, user: i === 2 ? {accepted:true} : {}, source:{createdBy:"inbox", inboxId:id} };
  tasks.push(raw[id]);
  raw[`p${i}`] = { id:`p${i}`, auto:{type:"NextAction",parentId:id}, user:{} };
}
let scans = 0;
const graph = {nodes:new Proxy(raw,{ownKeys(o){scans++; return Reflect.ownKeys(o)}}),bindings:{},agentSessions:{},edges:{},tabToConversation:{}};
const single = () => tasks.map(n => pc.taskMetaFromGraph(graph,n));
const expected = single(); scans=0;
assert.deepEqual(pc.batchTaskMetadata ? pc.batchTaskMetadata(graph,tasks) : single(),expected);
const metaScans=scans; scans=0;
const open=openConversationNodeIds(graph);const openScans=scans;
assert.equal(open.has("t2"),false);
assert.equal(open.has("t1"),true);
assert.equal(openConversationNodeIds(graph,{includeAccepted:true}).has("t2"),true);
console.log({metaScans,openScans});
assert.ok(metaScans <= 1,"metadata must scan nodes once per batch");
assert.ok(openScans <= 6,"do not rebuild the full Inbox projection to filter completed nodes");
