import assert from "node:assert/strict";
import {test} from "node:test";
import {herdrJobProjection} from "./taskquay-core.js";
import {vikunjaStatus} from "./vikunja-status.js";

test("router closure defers to native presence and cannot reverse resume",()=>{
  const node={id:"TEST ONLY",user:{waiting:true,status:"normal"}};
  const closed={phase:"closed",lifecycleRevision:1,sessionClosed:true};
  Object.assign(node.user,herdrJobProjection(closed,null,node));
  assert.deepEqual(node.user,{waiting:true,status:"normal"});
  const resumed={phase:"waiting_input",lifecycleRevision:2,sessionClosed:false};
  Object.assign(node.user,herdrJobProjection(resumed,closed,node));
  assert.equal(node.user.executionPhase,"waiting_input");
  assert.equal(herdrJobProjection(closed,resumed,node),null,"stale completion cannot reverse resume");
  const closedAgain={...closed,lifecycleRevision:3};
  assert.equal(herdrJobProjection(closedAgain,closed,node),null);
  assert.equal(herdrJobProjection({...closed,phase:"completed",sessionClosed:false},null,{user:{}}).executionPhase,"completed");
});

test("completion awaits acceptance and old receipts cannot mutate rerouted work",()=>{
  const job={phase:"completed",lifecycleRevision:1,sessionClosed:true};
  assert.deepEqual(herdrJobProjection(job,job,{user:{waiting:true,status:"normal"}}),
    {waiting:true,status:"normal",executionPhase:"completed",executionRoute:"agent"});
  assert.equal(herdrJobProjection(job,job,{user:{waiting:true,status:"normal",executionPhase:"completed",executionRoute:"agent"}}),null);
  assert.equal(herdrJobProjection(job,null,{user:{executionRoute:"human"}}),null);
  assert.equal(herdrJobProjection({...job,createdAt:"2026-10-10T12:00:00Z"},null,
    {user:{executionRoute:"agent",executionRouteAt:Date.parse("2026-10-10T13:00:00Z")}}),null);
  assert.equal(herdrJobProjection({...job,phase:"unexpected"},null,{user:{}}).executionPhase,"unknown");
  assert.equal(herdrJobProjection(job,null,{user:{accepted:true}}),null);
  assert.equal(herdrJobProjection(job,null,{user:{deleted:true}}),null);
});

test("a closed session distinguishes execution completion from human acceptance",()=>{
  const config={transport:"online",lastCheckedAt:new Date().toISOString(),
    herdrSubmissions:[{nodeId:"TEST",taskId:999,phase:"closed",sessionClosed:true}]};
  assert.equal(vikunjaStatus(config,"TEST").label,"会话已关闭 · 待核对");
  config.herdrSubmissions[0].phase="completed";
  assert.equal(vikunjaStatus(config,"TEST").label,"成果待验收");
  assert.equal(vikunjaStatus(config,"TEST",Date.now(),true).label,"已验收");
});

test("first observed route retains receipt; explicit cancel is not blocked by old automatic route timestamp",()=>{
  const job={id:"TEST_ONLY_RECEIPT",phase:"queued",createdAt:"2026-10-01T00:00:00Z"};
  assert.equal(herdrJobProjection(job,null,{user:{}}).executionReceiptId,job.id);
  const node={user:{executionRoute:"agent",executionRouteAt:Date.parse("2026-10-29T00:00:00Z")}};
  assert.equal(herdrJobProjection({...job,phase:"cancelled"},job,node),null);
  assert.equal(herdrJobProjection({...job,phase:"cancelled"},job,node,{confirmedControl:true}).executionPhase,"cancelled");
});
