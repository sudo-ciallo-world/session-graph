import assert from "node:assert/strict";

export async function measureGraphMutations(page, worker, prefix) {
  await page.send("Profiler.enable");
  await page.send("Profiler.start");
  await worker.eval(`globalThis.sgOriginalGet=chrome.storage.local.get.bind(chrome.storage.local);
    globalThis.sgOriginalSet=chrome.storage.local.set.bind(chrome.storage.local);
    globalThis.sgStorageMetrics=[];
    chrome.storage.local.get=async(...args)=>{
      const start=performance.now(),result=await sgOriginalGet(...args);
      sgStorageMetrics.push({kind:"get",ms:performance.now()-start,graph:!!result["ctg:graph:v2"]});
      return result;
    };
    chrome.storage.local.set=async(value,...args)=>{
      const start=performance.now();await sgOriginalSet(value,...args);
      sgStorageMetrics.push({kind:"set",ms:performance.now()-start,graph:"ctg:graph:v2" in value});
    };true`);
  try {
    const result = await page.eval(`(async()=>{
      const {readLocal}=await import("./graph-storage.js");
      const id=${JSON.stringify(prefix)}+"_perf_0_0";
      const editId=${JSON.stringify(prefix)}+"_perf_1_0";
      const acknowledgements=new Map(),send=chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage=(message,...args)=>{
        const result=send(message,...args);
        if(message.type==="SG_PATCH_NODE"&&[id,editId].includes(message.payload?.nodeId)){
          acknowledgements.set(message.payload.nodeId,result.then(response=>{
            if(!response?.ok)throw Error(response?.error||"Mutation failed");
            return performance.now();
          }));
        }
        return result;
      };
      try {
      let graphRebuilds=0;
      const layer=document.querySelector("#graph-layer");
      const beforeCards=new Map([...layer.querySelectorAll(".mind-node")].map(e=>[e.dataset.nodeId,e]));
      const observer=new MutationObserver(records=>graphRebuilds+=records.length);
      observer.observe(layer,{childList:true});
      const clickStart=performance.now();
      [...layer.querySelector('.mind-node[data-node-id="'+id+'"]').querySelectorAll("button")]
        .find(b=>b.textContent==="等待反馈").click();
      const waitingClickMs=performance.now()-clickStart;
      if(!acknowledgements.has(id))throw Error("Waiting request missing");
      const waitingAckMs=(await acknowledgements.get(id))-clickStart;
      const waited=(await readLocal("ctg:graph:v2"))["ctg:graph:v2"];
      if(!waited.nodes[id]?.user?.waiting)throw Error("Waiting write not confirmed");
      const waitingConfirmMs=performance.now()-clickStart;
      await new Promise(r=>setTimeout(r,1200));
      const replacedCards=[...layer.querySelectorAll(".mind-node")].filter(e=>beforeCards.get(e.dataset.nodeId)!==e).length;
      layer.querySelector('.mind-node[data-node-id="'+editId+'"]').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
      const form=layer.querySelector(".mind-editor");
      if(!form)throw Error("Editor missing");
      const title=form.querySelector('input[name="title"]')||form.querySelector("input");
      title.value="TEST ONLY saved edit";
      const saveStart=performance.now();
      form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
      const saveClickMs=performance.now()-saveStart;
      if(!acknowledgements.has(editId))throw Error("Save request missing");
      const saveAckMs=(await acknowledgements.get(editId))-saveStart;
      const saved=(await readLocal("ctg:graph:v2"))["ctg:graph:v2"];
      if(saved.nodes[editId]?.user?.title!=="TEST ONLY saved edit")throw Error("Edit write not confirmed");
      const saveConfirmMs=performance.now()-saveStart;
      observer.disconnect();
      return {confirmationMethod:"request-acknowledgement-and-readback",
        waitingClickMs,waitingAckMs,waitingConfirmMs,saveClickMs,saveAckMs,saveConfirmMs,replacedCards,graphRebuilds};
      } finally {chrome.runtime.sendMessage=send;}
    })()`);
    result.storage = await worker.eval("sgStorageMetrics.filter(x=>x.graph)");
    const { profile } = await page.send("Profiler.stop");
    result.cpu = profile.nodes.filter(n => n.hitCount).sort((a,b) => b.hitCount-a.hitCount).slice(0,16)
      .map(n => ({ name:n.callFrame.functionName, hits:n.hitCount, line:n.callFrame.lineNumber+1 }));
    if (process.argv.includes("--encoding-benchmark")) result.encoding = await page.eval(`(async()=>{
      const sgOriginalGet=chrome.storage.local.get.bind(chrome.storage.local);
      const sgOriginalSet=chrome.storage.local.set.bind(chrome.storage.local);
      const {decodeGraphSnapshot}=await import("./graph-storage.js");
      const g=await decodeGraphSnapshot((await sgOriginalGet("ctg:graph:v2"))["ctg:graph:v2"]);
      if(!Object.keys(g.nodes).every(id=>id.startsWith("TEST_ONLY")))throw Error("Refuse real graph benchmark");
      const keys=["TEST_ONLY_storage_object","TEST_ONLY_storage_json","TEST_ONLY_storage_gzip"];
      const output={};
      try{
        for(const [index,value] of [g,JSON.stringify(g)].entries()){
          const start=performance.now();
          await sgOriginalSet({[keys[index]]:value});
          const saved=performance.now();
          const read=(await sgOriginalGet(keys[index]))[keys[index]];
          const fetched=performance.now();
          const decoded=typeof read==="string"?JSON.parse(read):read;
          output[index? "json":"object"]={setMs:saved-start,getMs:fetched-saved,decodeMs:performance.now()-fetched,nodes:Object.keys(decoded.nodes).length};
        }
        const started=performance.now(), json=JSON.stringify(g);
        const {compressGraphText,decompressGraphText}=await import("./graph-compression.js");
        const encoded=await compressGraphText(json),encodedAt=performance.now();
        await sgOriginalSet({[keys[2]]:encoded});
        const saved=performance.now(),read=(await sgOriginalGet(keys[2]))[keys[2]],fetched=performance.now();
        const restored=await decompressGraphText(read);
        const decoded=JSON.parse(restored);
        if(restored!==json)throw Error("Compressed snapshot mismatch");
        output.gzip={encodeMs:encodedAt-started,setMs:saved-encodedAt,getMs:fetched-saved,
          decodeMs:performance.now()-fetched,bytes:encoded.length,originalBytes:new TextEncoder().encode(json).length,
          nodes:Object.keys(decoded.nodes).length};
        return output;
      }finally{await chrome.storage.local.remove(keys);}
    })()`);
    console.log(JSON.stringify({mutationMetrics:result}));
    assert.ok(result.waitingConfirmMs > 0);
    assert.ok(result.replacedCards < 10, "waiting must retain unrelated card DOM");
    assert.ok(result.waitingClickMs < 250, "waiting must not rebuild the full graph");
    assert.ok(result.saveClickMs < 250, "save must not rebuild the full graph: " + JSON.stringify(result));
    return result;
  } finally {
    await page.send("Profiler.stop").catch(() => {});
    await page.send("Profiler.disable");
    await worker.eval("chrome.storage.local.get=sgOriginalGet;chrome.storage.local.set=sgOriginalSet;true");
  }
}
