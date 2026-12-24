import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { graphFixture } from "./test-graphw-fixture.mjs";
import { writeLocal, readLocal, GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY as ACTIVE } from "./graph-storage.js";
import { hydrateAgentSession } from "./herdr-source.js";
const baseline = process.argv.includes("--baseline");
const values = {}, writes = [], listeners = new Set();
globalThis.chrome = { storage: { local: {
  get: async keys => structuredClone(Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]]))),
  set: async next => {
    const changes = Object.fromEntries(Object.entries(next).filter(([key,value]) =>
      JSON.stringify(values[key]) !== JSON.stringify(value)).map(([key,value]) =>
      [key,{ oldValue:values[key],newValue:structuredClone(value) }]));
    Object.assign(values,structuredClone(next));
    writes.push({keys:Object.keys(next),bytes:Buffer.byteLength(JSON.stringify(next))});
    for(const fn of listeners) fn(changes,"local");
  },
  remove: async keys => { for(const key of keys) delete values[key]; },
},onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}} };
const graph = graphFixture();
Object.assign(graph.semantic,{status:"idle",lastRunAt:1,lastError:""});
for(const node of Object.values(graph.nodes))
  Object.assign(node.auto,{agentState:"idle",agentTaskMessageId:"TEST_ONLY_START",agentSourceError:""});
graph.agentSessions = { TEST_ONLY:{id:"TEST_ONLY",state:"idle",open:true,observedAt:1} };
await writeLocal({[KEY]:graph});
writes.length=0;
const cpu=process.cpuUsage(),start=performance.now(),rounds=[];
for(let i=0;i<18;i++) {
  const type=i%6;
  if(type===0) graph.semantic.status="analyzing";
  if(type===1) {graph.semantic.status="idle";graph.semantic.lastRunAt++;}
  if(type===2) {graph.nodes.TEST_ONLY_0.auto.agentState=i%2?"blocked":"working";graph.agentSessions.TEST_ONLY.observedAt++;}
  if(type===3) graph.nodes.TEST_ONLY_0.auto.agentTaskMessageId="TEST_ONLY_"+i;
  if(type===4) graph.nodes.TEST_ONLY_0.user=Object.fromEntries(Object.entries(graph.nodes.TEST_ONLY_0.user).reverse());
  if(type===5) graph.semantic.metrics.totalCalls++;
  const offset=writes.length;
  await writeLocal({[KEY]:graph});
  const batch=writes.slice(offset);
  rounds.push({type,bytes:batch.reduce((sum,row)=>sum+row.bytes,0),cold:batch.some(row=>row.keys.includes(KEY)),
    active:batch.some(row=>row.keys.includes(ACTIVE))});
}
const usage=process.cpuUsage(cpu);
console.log(JSON.stringify({baseline,inputBytes:Buffer.byteLength(JSON.stringify(graph)),changes:18,
  fullWrites:rounds.filter(row=>row.cold).length,activeWrites:rounds.filter(row=>row.active).length,
  maxBytes:Math.max(...rounds.map(row=>row.bytes)),meanBytes:Math.round(rounds.reduce((sum,row)=>sum+row.bytes,0)/18),
  cpuMsPerChange:Math.round((usage.user+usage.system)/18000),wallMsPerChange:Math.round((performance.now()-start)/18),
  byType:Array.from({length:6},(_,type)=>({type,maxBytes:Math.max(...rounds.filter(row=>row.type===type).map(row=>row.bytes))}))}));
if(!baseline) {
  assert.ok(rounds.every(row=>!row.cold&&!row.active&&row.bytes<200*1024));
  assert.ok(isDeepStrictEqual((await readLocal([KEY]))[KEY],graph),"all fields roundtrip");
  writes.length=0;
  graph.nodes.TEST_ONLY_NEW={id:"TEST_ONLY_NEW",type:"Task",auto:{title:"TEST ONLY new node"},user:{}};
  graph.edges.TEST_ONLY_NEW={id:"TEST_ONLY_NEW",from:"TEST_ONLY_NEW",to:"TEST_ONLY_0",type:"related"};
  await writeLocal({[KEY]:graph});
  assert.equal(writes.filter(row=>row.keys.includes(KEY)&&row.keys.includes(ACTIVE)).length,1);
  console.log("PASS only real node/edge changes write the full graph");
  const a={id:"herdr:codex:TEST_ONLY_A",agent:"codex",title:"TEST ONLY Agent",state:"idle",observedAt:1};
  const b={...a,id:"herdr:codex:TEST_ONLY_B"};
  const messagesA=[{id:"TEST_ONLY_PROMPT_A",role:"user",text:"TEST ONLY A"}];
  const messagesB=[{id:"TEST_ONLY_PROMPT_B",role:"user",text:"TEST ONLY B"}];
  graph.nodes.TEST_ONLY_0.source.conversationId=a.id;
  hydrateAgentSession(graph,a,messagesA,{taskId:"TEST_ONLY_0",now:1});
  hydrateAgentSession(graph,b,messagesB,{taskId:"TEST_ONLY_0",now:1});
  await writeLocal({[KEY]:graph}); writes.length=0;
  for(let i=0;i<12;i++) {
    graph.semantic.status=i%2?"idle":"analyzing"; graph.semantic.lastRunAt=i;
    hydrateAgentSession(graph,{...a,state:i%2?"idle":"working",observedAt:100+i},messagesA,{now:100+i});
    hydrateAgentSession(graph,{...b,state:i%2?"working":"blocked",observedAt:100+i},messagesB,{now:100+i});
    await writeLocal({[KEY]:graph});
  }
  assert.ok(writes.every(row=>!row.keys.includes(KEY)&&!row.keys.includes(ACTIVE)&&row.bytes<200*1024));
  assert.equal(graph.nodes.TEST_ONLY_0.auto.agentTaskMessageId,"TEST_ONLY_PROMPT_A");
  console.log(JSON.stringify({steadyState:"actual Agent hydrator plus semantic run-state loop",ticks:12,
    fullWrites:0,maxBytes:Math.max(...writes.map(row=>row.bytes))}));
}
