import assert from "node:assert/strict";
import test from "node:test";
import { encodeStoredGraph, decodeStoredGraph, readLocal, writeLocal, ACTIVE_GRAPH_KEY, GRAPH_STORAGE_KEY as KEY } from "./graph-storage.js";
import { emptyGraph, normalizeGraph, effectiveMessageRefs, hasConversationRef } from "./graph-core.js";

test("large graph encoding preserves manual structure, evidence and Unicode; old snapshots remain readable", () => {
  const graph = emptyGraph();
  for (let i=0;i<501;i++) graph.nodes["node"+i] = {
    id:"node"+i, type:"Task", auto:{ title:"\u7b49\u5f85 \ud83d\ude80", messageRefs:[{conversationId:"c",messageId:"m"+i}] },
    user:{ parentId:i?"node0":null, order:501-i, waiting:true, accepted:false, lockedFields:{parentId:true,order:true} }
  };
  graph.edges.link = { from:"node1",to:"node2",type:"supports" };
  graph.replyChecks = { c:{nextMessageId:"m1"} };
  graph.view.userFocusNodeId = "node8";
  const encoded = encodeStoredGraph(graph);
  assert.equal(typeof encoded.data, "string");
  assert.deepEqual(decodeStoredGraph(JSON.parse(JSON.stringify(encoded))), graph);
  assert.equal(decodeStoredGraph(graph), graph);
  assert.deepEqual(encoded.view, graph.view);
  assert.deepEqual(encoded.replyChecks, graph.replyChecks);
  assert.equal(normalizeGraph(encoded).nodes.node1.user.parentId, "node0");
  const small = emptyGraph();
  assert.equal(encodeStoredGraph(small), small);
  assert.throws(() => decodeStoredGraph({...encoded,data:"broken"}));
  assert.throws(() => decodeStoredGraph({...encoded,data:"null"}));
});

test("graph and reward state still use one atomic storage write and decode only the graph key", async () => {
  const previous = globalThis.chrome, calls = [];
  const graph = emptyGraph();
  for (let i=0;i<500;i++) graph.nodes[i]={id:String(i)};
  let stored = {};
  globalThis.chrome = { storage:{local:{
    async set(value) { calls.push(value); Object.assign(stored, structuredClone(value)); },
    async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, stored[key]]))); }
  }} };
  try {
    await writeLocal({[KEY]:graph,rewards:[{id:"TEST_ONLY"}]});
    assert.equal(calls.length,1);
    assert.equal(typeof stored[KEY].data,"string");
    assert.equal(decodeStoredGraph(stored[ACTIVE_GRAPH_KEY]).viewStats.totalNodeCount, 500);
    assert.deepEqual(await readLocal([KEY,"rewards"]),{[KEY]:graph,rewards:[{id:"TEST_ONLY"}]});
    assert.equal(graph.storageFormat,undefined);
  } finally { globalThis.chrome=previous; }
});

test("allocation-free source membership preserves user, duplicate, invalid and implicit Inbox references", () => {
  const nodes = [
    {},
    { auto:{messageRefs:[null,{}, {conversationId:"c"},{messageId:"m"}]} },
    { auto:{messageRefs:[{conversationId:"c",messageId:"m"},{conversationId:"c",messageId:"m"}]},
      user:{messageRefs:[{conversationId:"d",messageId:"n"}]} },
    { source:{createdBy:"inbox",inboxId:"capture"},auto:{messageRefs:[]} }
  ];
  for (const node of nodes) for (const id of ["c","d","ctg-inbox","absent"]) {
    const expected = effectiveMessageRefs(node).some(ref=>ref.conversationId===id);
    assert.equal(hasConversationRef(node,id),expected);
    assert.equal(hasConversationRef(node,new Set([id])),expected);
  }
});
