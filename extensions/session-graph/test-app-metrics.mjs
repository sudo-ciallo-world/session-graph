import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

export async function measureAppUpdates(page, worker, control, prefix) {
  const folder = new URL("./.impeccable/review/app-performance/", import.meta.url);
  await mkdir(folder, { recursive: true });
  await page.send("Profiler.enable");
  await page.send("Profiler.start");
  await page.send("Performance.enable");
  await page.eval(`globalThis.appAudit={reads:0,rects:0,rectStacks:[],railMutations:0,longTasks:[],marks:[]};
    globalThis.appGet=chrome.storage.local.get.bind(chrome.storage.local);
    chrome.storage.local.get=async(...args)=>{appAudit.reads++;return appGet(...args);};
    globalThis.appRect=Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect=function(...args){
      if(this.matches(".mind-node")){
        appAudit.rects++;if(appAudit.rects===1)appAudit.rectStacks.push({
          stack:new Error().stack,invalidation:performance.getEntriesByName("sg:geometry-invalidation").at(-1)?.detail});}
      return appRect.apply(this,args);};
    globalThis.appLongTask=new PerformanceObserver(list=>{
      for(const entry of list.getEntries())appAudit.longTasks.push(entry.duration);});
    appLongTask.observe({type:"longtask",buffered:false});
    globalThis.appRail=new MutationObserver(records=>appAudit.railMutations+=records.length);
    for(const id of ["priority-list","inbox-list","waiting-list","priority-changes","priority-question-list"]){
      const element=document.getElementById(id);if(element)appRail.observe(element,{childList:true,subtree:true});}
    true`);
  const metrics = async () => Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map(x => [x.name, x.value]));
  const before = await metrics();
  try {
    const updates = [];
    for (let i = 0; i < 3; i++) {
      const marker = 910001 + i;
      const start = Date.now();
      await control.eval(`(async()=>{
        const {readLocal,writeLocal}=await import("./graph-storage.js");
        const graph=(await readLocal("ctg:graph:v2"))["ctg:graph:v2"];
        if(!Object.keys(graph.nodes).every(id=>id.startsWith("TEST_ONLY")))throw Error("Test fixture required");
        graph.semantic.metrics.totalCalls=${marker};
        await writeLocal({"ctg:graph:v2":graph});
        await chrome.runtime.sendMessage({type:"SG_STATE_CHANGED"}).catch(()=>{});
      })()`);
      for (let tries = 0; tries < 100; tries++) {
        if (await page.eval(`document.body.textContent.includes(${JSON.stringify(String(marker).replace(/\B(?=(\d{3})+(?!\d))/g, ","))}) ||
          document.body.textContent.includes(${JSON.stringify(String(marker))})`)) break;
        if (tries === 99) throw Error("Status update did not render");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      updates.push(Date.now() - start);
      await new Promise(resolve => setTimeout(resolve, 1100));
    }
    const after = await metrics();
    const audit = await page.eval("({...appAudit,hidden:document.hidden,visibility:document.visibilityState})");
    const { profile } = await page.send("Profiler.stop");
    const tag = process.argv.includes("--audit-after") ? "after" : "before";
    await writeFile(new URL(`${tag}.cpuprofile`, folder), JSON.stringify(profile));
    const result = {
      prefix, updates, ...audit,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
      taskMs: (after.TaskDuration - before.TaskDuration) * 1000,
      layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      cpu: profile.nodes.filter(n => n.hitCount).sort((a,b) => b.hitCount-a.hitCount).slice(0,12)
        .map(n => ({ name:n.callFrame.functionName, hits:n.hitCount, line:n.callFrame.lineNumber+1 })),
    };
    await writeFile(new URL(`${tag}.json`, folder), JSON.stringify(result, null, 2));
    assert.equal(result.updates.length, 3);
    if (process.argv.includes("--audit-after")) {
      assert.equal(result.railMutations, 0, "model statistics must not rebuild work lists");
      assert.equal(result.reads, 0, "storage events already carry the snapshot");
      assert.equal(result.rects, 0, "status changes must not remeasure graph geometry");
      result.geometry = await page.eval(`(()=>{
        const scale=new DOMMatrixReadOnly(getComputedStyle(document.querySelector("#camera")).transform).a;
        const origin=document.querySelector("#graph-layer").getBoundingClientRect();
        const boxes=new Map([...document.querySelectorAll(".mind-node")].map(element=>{
          const r=appRect.call(element);return[element.dataset.nodeId,{
            x:(r.left-origin.left+r.width/2)/scale,top:(r.top-origin.top)/scale,
            bottom:(r.bottom-origin.top)/scale}];}));
        let maxError=0,count=0;
        for(const path of document.querySelectorAll(".relation-parent")){
          const a=boxes.get(path.dataset.from),b=boxes.get(path.dataset.to);if(!a||!b)continue;
          const start=path.getPointAtLength(0),end=path.getPointAtLength(path.getTotalLength());
          maxError=Math.max(maxError,Math.abs(start.x-a.x),Math.abs(end.x-b.x),
            Math.abs(start.y-(b.top<a.top?a.top:a.bottom)),Math.abs(end.y-(b.top<a.top?b.bottom:b.top)));
          count++;
        }
        return{count,maxError};
      })()`);
      assert.ok(result.geometry.count > 100);
      assert.ok(result.geometry.maxError < 1, "incremental lines must match actual card positions: " + JSON.stringify(result.geometry));
    }
    await writeFile(new URL(`${tag}.json`, folder), JSON.stringify(result, null, 2));
    return result;
  } finally {
    await page.send("Profiler.stop").catch(() => {});
    await page.send("Profiler.disable");
    await page.eval(`chrome.storage.local.get=appGet;Element.prototype.getBoundingClientRect=appRect;
      appLongTask.disconnect();appRail.disconnect();true`);
  }
}
