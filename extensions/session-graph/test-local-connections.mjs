import test from "node:test";
import assert from "node:assert/strict";
import { bootstrapLocalConnections } from "./local-connections.js";

test("Only missing integrations are recovered; disabled/manual/profile choices are preserved", async () => {
  const oldChrome=globalThis.chrome,oldFetch=globalThis.fetch;
  const FF="ctg:focusflow:v1",C="ctg:cloud-sync:v1",T="ctg:taskquay:v1";
  let saved={},calls=0,granted=true,beforeReply=()=>{};
  const supplied={cloud:{endpoint:"http://100.64.0.1:8780",token:"TEST ONLY"},
    taskquay:{endpoint:"http://127.0.0.1:7676",token:"TEST ONLY"}};
  globalThis.chrome={storage:{local:{
    get:async keys=>structuredClone(Object.fromEntries(keys.filter(k=>k in saved).map(k=>[k,saved[k]]))),
    set:async v=>Object.assign(saved,structuredClone(v)),
  }},permissions:{contains:async()=>granted}};
  globalThis.fetch=async(url,options)=>{
    calls++;
    assert.equal(url,"http://127.0.0.1:8767/api/session-graph/local-connections");
    assert.equal(options.headers["X-Session-Graph-Token"],"TEST ONLY existing pairing");
    await beforeReply();
    return {ok:true,json:async()=>structuredClone(supplied)};
  };
  try {
    assert.equal(await bootstrapLocalConnections(),false);
    saved[FF]={token:"TEST ONLY existing pairing",instanceId:"daily",focusflowSyncDisabled:true};
    assert.equal(await bootstrapLocalConnections(),false);
    assert.equal(calls,0);
    saved[FF].focusflowSyncDisabled=false;
    granted=false;assert.equal(await bootstrapLocalConnections(),false);assert.equal(calls,0);
    granted=true;
    assert.equal(await bootstrapLocalConnections(),true);
    assert.equal(saved[C].enabled,true);
    assert.ok(saved[C].deviceId);
    assert.equal(saved[T].token,"TEST ONLY");
    const device=saved[C].deviceId;
    assert.equal(await bootstrapLocalConnections(),false);
    assert.equal(calls,1);
    saved[C].enabled=false;saved[T]={needsPairing:true};
    assert.equal(await bootstrapLocalConnections(),false);
    assert.equal(saved[C].enabled,false);
    assert.equal(saved[C].deviceId,device);
    delete saved[C];delete saved[T];
    beforeReply=()=>{saved[C]={enabled:false};saved[T]={needsPairing:true};};
    assert.equal(await bootstrapLocalConnections(),false);
    assert.deepEqual(saved[C],{enabled:false});
    assert.deepEqual(saved[T],{needsPairing:true});
    delete saved[C];delete saved[T];beforeReply=async()=>new Promise(r=>setTimeout(r,10));
    const before=calls;
    const both=await Promise.all([bootstrapLocalConnections(),bootstrapLocalConnections()]);
    assert.deepEqual(both,[true,true]);assert.equal(calls,before+1);
  } finally {globalThis.chrome=oldChrome;globalThis.fetch=oldFetch;}
});
