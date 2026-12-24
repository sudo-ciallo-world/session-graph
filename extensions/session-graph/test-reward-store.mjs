import assert from "node:assert/strict";
import test from "node:test";
import { SAVED_REWARDS_KEY as bank, REWARD_RECORDS_KEY as records, awardRewards, consumeReward, completionRewardNodes, rewardWrites } from "./reward-store.js";
const node=(id,user={})=>({id,type:"Branch",auto:{title:id},user});
test("direct acceptance earns one credit and repeat acceptance/poll cannot mint another",()=>{
  const a=node("branch",{accepted:true}),child=node("child");
  const first=awardRewards({},[a],"acceptance",20);
  assert.equal(first.added.length,1);
  const stored=rewardWrites(first[bank],first[records]);
  assert.equal(awardRewards(stored,[a],"acceptance",30).added.length,0);
  assert.equal(stored[bank].some(item=>item.nodeId===child.id),false);
});
test("manual consumption is FIFO and the spent receipt survives reaccept and restart",()=>{
  const first=awardRewards({},[node("b")],"agent-closed",20);
  const second=awardRewards(first,[node("a")],"acceptance",30);
  const consumed=consumeReward(second,undefined,40);
  assert.equal(consumed.nodeId,"b");
  assert.deepEqual(consumed[bank].map(entry=>entry.nodeId),["a"]);
  assert.equal(consumed[records].b.syncPending,true);
  const restarted=JSON.parse(JSON.stringify(consumed));
  assert.equal(awardRewards(restarted,[node("b")],"completion-backfill").added.length,0);
  assert.equal(consumeReward(restarted,"b").duplicate,true);
  const last=consumeReward(restarted,undefined,50);
  assert.equal(last[bank].length,0);
  assert.throws(()=>consumeReward(last),/没有待领奖励/);
});
test("only explicit historical acceptance is backfilled; closure and AUTO resolution are not",()=>{
  const graph={nodes:{
    accepted:node("accepted",{accepted:true}),closed:node("closed",{status:"resolved"}),
    resumed:node("resumed",{status:"normal"}),auto:node("auto"),
  }};
  graph.nodes.auto.auto.status="resolved";
  const receipts=[
    {nodeId:"closed",phase:"completed",sessionClosed:true,createdAt:"2026-10-07T10:00:00Z"},
    {nodeId:"resumed",phase:"completed",sessionClosed:true,createdAt:"2026-10-07T10:00:00Z"},
    {nodeId:"resumed",phase:"running",createdAt:"2026-10-07T11:00:00Z"},
  ];
  assert.deepEqual(completionRewardNodes(graph,receipts).map(n=>n.id),["accepted"]);
});
test("ongoing reward claims and match reservations reject double consumption",()=>{
  const record={nodeId:"a",title:"A",savedAt:1,status:"claiming"};
  assert.throws(()=>consumeReward({[bank]:[record]},"a"),/正在领取/);
  record.status="reserved";record.id="reward-a";
  assert.throws(()=>consumeReward({[bank]:[record],"ctg:reward-ledger:v1":{matches:[{reward_id:"reward-a",status:"pending"}]}},"a"),/比赛结算/);
});
test("same-millisecond awards retain the order in which the user accepted them",()=>{
  const first=awardRewards({},[node("z"),node("a")],"acceptance",20);
  const second=awardRewards(first,[node("b")],"acceptance",20);
  assert.deepEqual(second[bank].map(entry=>entry.nodeId),["z","a","b"]);
  assert.deepEqual(second[bank].map(entry=>entry.savedAt),[20,21,22]);
});
