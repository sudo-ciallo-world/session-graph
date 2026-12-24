// Only called with a TEST ONLY graph in the dedicated CDP browser.
import assert from "node:assert/strict";

export async function measureGraphDrag(page, control, assertFast = false, zoom = 0) {
  // Simulate page visibility for timing without activating any desktop window.
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.eval(`document.querySelector("#fit-graph").click();true`);
  await page.eval(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  if (zoom) {
    await page.eval(`(()=>{
      const viewport=document.querySelector("#viewport"),v=viewport.getBoundingClientRect();
      const header=[...document.querySelectorAll(".mind-node .node-topline")].find(e=>{
        const r=e.getBoundingClientRect();return r.left>v.left && r.right<v.right && r.top>v.top && r.bottom<v.bottom;});
      if(!header)throw Error("No zoom anchor");
      const r=header.getBoundingClientRect(),scale=parseFloat(document.querySelector("#zoom-value").textContent)/100;
      viewport.dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,ctrlKey:true,
        clientX:r.left+r.width/2,clientY:r.top+r.height/2,deltaY:-Math.log(${zoom}/scale)/0.002}));
      return true;
    })()`);
    await page.eval(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  }
  const points = await page.eval(`(()=>{
    const viewport=document.querySelector("#viewport"),v=viewport.getBoundingClientRect();
    const candidates=[...document.querySelectorAll(".mind-node .node-topline")];
    const header=candidates.find(e=>{const r=e.getBoundingClientRect();
      return r.left+r.width/2>v.left+40 && r.left+r.width/2<v.right-40 &&
        r.top+r.height/2>v.top+40 && r.top+r.height/2<v.bottom-40;});
    if(!header)throw Error("No visible test node");
    const r=header.getBoundingClientRect();
    return {from:{x:r.left+r.width/2,y:r.top+r.height/2},edge:{x:v.right-8,y:v.top+v.height/2},
      zoom:document.querySelector("#zoom-value").textContent,
      cards:candidates.length,paintedCards:document.querySelectorAll('.mind-node:not([style*="visibility: hidden"])').length,
      blank:{x:v.left+5,y:v.top+5}};
  })()`);
  await page.eval(`globalThis.dragMetrics={rects:0,frames:[],rebuilds:0,paintMs:[]};
    globalThis.dragOriginalRAF=requestAnimationFrame;
    globalThis.requestAnimationFrame=callback=>dragOriginalRAF(time=>{
      const started=performance.now();callback(time);
      if(callback.name==="paint")dragMetrics.paintMs.push(performance.now()-started);
    });
    globalThis.dragOriginalRect=Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect=function(){
      if(this.matches(".mind-node"))dragMetrics.rects++;
      return dragOriginalRect.call(this);
    };
    globalThis.dragTreeObserver=new MutationObserver(records=>dragMetrics.rebuilds+=records.length);
    dragTreeObserver.observe(document.querySelector("#graph-layer"),{childList:true});
    true`);
  const mouse = (type, point, extra = {}) => page.send("Input.dispatchMouseEvent",
    { type, ...point, button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mouseReleased" ? 0 : 1, clickCount: type === "mouseMoved" ? 0 : 1, ...extra });
  const sample = () => page.eval(`new Promise(resolve=>{
    let left=8,previous=performance.now();
    const tick=now=>{dragMetrics.frames.push(now-previous);previous=now;
      if(--left)requestAnimationFrame(tick);else resolve(true);};requestAnimationFrame(tick);
  })`);
  let node, pan;
  try {
    await mouse("mousePressed", points.from);
    await mouse("mouseMoved", { x: points.from.x + 12, y: points.from.y });
    await page.eval(`new Promise(resolve=>requestAnimationFrame(resolve))`);
    assert.equal(await page.eval('document.body.classList.contains("sg-node-dragging")'), true);
    await page.eval("dragMetrics.rects=0;dragMetrics.frames=[];dragMetrics.paintMs=[];true");
    await mouse("mouseMoved", points.edge);
    await page.eval(`window.dispatchEvent(new MouseEvent("mousemove",{
      clientX:${points.edge.x},clientY:${points.edge.y},buttons:1,bubbles:true}));true`);
    await sample();
    node = await page.eval("({...dragMetrics,active:document.body.classList.contains('sg-node-dragging')})");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await mouse("mouseReleased", points.edge);
    // Escape can release deferred layout work. Wait for it to paint before
    // choosing a blank hit target, including in throttled background tabs.
    await page.eval(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    points.blank = await page.eval(`(()=>{
      const viewport=document.querySelector("#viewport"),v=viewport.getBoundingClientRect();
      for(let y=v.top+5;y<v.bottom;y+=35)for(let x=v.left+5;x<v.right;x+=35){
        const hit=document.elementFromPoint(x,y);
        if(hit&&viewport.contains(hit)&&!hit.closest(".mind-node,button,input,select,textarea"))return {x,y};
      }
      throw Error("No blank canvas area after edge pan");
    })()`);
    await page.eval("dragMetrics.rects=0;dragMetrics.frames=[];dragMetrics.rebuilds=0;true");
    await mouse("mousePressed", points.blank);
    await mouse("mouseMoved", { x: points.blank.x + 45, y: points.blank.y + 35 });
    assert.equal(await page.eval('document.querySelector("#viewport").classList.contains("panning")'), true,
      "blank canvas must begin panning at " + JSON.stringify(points.blank));
    const changed = await control.eval(`(async()=>{
      const {readLocal,writeLocal}=await import("./graph-storage.js");
      const key="ctg:graph:v2",g=(await readLocal(key))[key];
      const node=Object.values(g.nodes).find(n=>n.id.includes("_perf_"));
      if(!node)throw Error("Only TEST ONLY fixture may be changed");
      node.auto.title="TEST ONLY refreshed during drag";
      await writeLocal({[key]:g});return node.id;
    })()`);
    await sample();
    pan = await page.eval("({...dragMetrics,active:document.querySelector('#viewport').classList.contains('panning')})");
    await mouse("mouseReleased", { x: points.blank.x + 45, y: points.blank.y + 35 });
    let refreshed = false;
    for (let i = 0; i < 100; i++) {
      refreshed = await page.eval(`document.querySelector('.mind-node[data-node-id="${changed}"] .node-title')?.textContent==="TEST ONLY refreshed during drag"`);
      if (refreshed) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(refreshed, true, "deferred update must appear after release");
    const viewportPaint = await page.eval(`(()=>{
      const v=document.querySelector("#viewport").getBoundingClientRect();
      let visible=0,missing=0;
      for(const card of document.querySelectorAll(".mind-node")){
        const r=card.getBoundingClientRect();
        if(r.right>v.left&&r.left<v.right&&r.bottom>v.top&&r.top<v.bottom){
          visible++;if(getComputedStyle(card).visibility==="hidden")missing++;
        }
      }
      return {visible,missing};
    })()`);
    assert.equal(viewportPaint.missing,0,"panning and zooming must reveal cards as they enter the viewport");
    if (assertFast) {
      assert.equal(node.active, true);
      assert.equal(node.rects, 0, "edge-pan frames must reuse measured node geometry");
      assert.equal(pan.rebuilds, 0, "storage refresh must not replace the tree during pan");
    }
    const summarize = item => ({ active: item.active, rectReads: item.rects, treeRebuilds: item.rebuilds,
      paintCalls:item.paintMs.length,maxPaintMs:Math.max(0,...item.paintMs),
      maxFrameMs: Math.max(...item.frames), averageFrameMs: item.frames.reduce((a,b)=>a+b,0)/item.frames.length,
      frames: item.frames.length });
    return { zoom:points.zoom,cards:points.cards,paintedCards:points.paintedCards,viewportPaint,
      edgeDrag: summarize(node), panWithStorageUpdate: summarize(pan), refreshedAfterRelease: refreshed };
  } finally {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
    await mouse("mouseReleased", points.blank).catch(() => {});
    await page.eval("Element.prototype.getBoundingClientRect=dragOriginalRect;requestAnimationFrame=dragOriginalRAF;dragTreeObserver.disconnect();true").catch(() => {});
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
  }
}
