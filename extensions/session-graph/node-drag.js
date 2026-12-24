import { effectiveParentId, effectiveTitle } from "./graph-core.js";
import { beginGraphInteraction, endGraphInteraction } from "./graph-interaction.js";

export function projectDragRect(rect, bounds, camera) {
  const left = bounds.left + camera.panX + rect.left * camera.scale;
  const top = bounds.top + camera.panY + rect.top * camera.scale;
  const width = rect.width * camera.scale, height = rect.height * camera.scale;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

export function canDropNode(graph, sourceId, targetId, position) {
  if (!graph.nodes[sourceId] || !graph.nodes[targetId] || sourceId === targetId) return false;
  let id = position === "inside" ? targetId : effectiveParentId(graph.nodes[targetId]);
  const seen = new Set();
  while (id && !seen.has(id)) {
    if (id === sourceId) return false;
    seen.add(id); id = effectiveParentId(graph.nodes[id]);
  }
  return true;
}

export function installNodeDrag({ viewport, state, drop, finish, pan, canStart = () => true }) {
  let session = null, frame = null, suppressedClick = false, blurTimer = null;
  const ghost = document.createElement("div"); ghost.className = "sg-drag-ghost"; ghost.hidden = true;
  const slot = document.createElement("div"); slot.className = "sg-drop-slot"; slot.hidden = true;
  const hint = document.createElement("div"); hint.className = "sg-drop-hint"; hint.hidden = true;
  hint.setAttribute("role", "status");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("sg-drop-connector");
  const path = document.createElementNS(svg.namespaceURI, "path"); svg.append(path);
  document.body.append(svg, ghost, slot, hint);
  let previewElement = null, previewValid = false;
  const text = (element, value) => { if (element.textContent !== value) element.textContent = value; };
  function clearPreview() {
    previewElement?.classList.remove("sg-drop-target", "sg-drop-invalid");
    previewElement = null;
    slot.hidden = true; hint.hidden = true; path.removeAttribute("d");
  }
  // Card geometry is measured once when the drag arms. Re-measuring every
  // candidate every pointermove interleaved a layout read with the class
  // writes above, forcing a full reflow per frame.
  let targetRects = null, viewportBounds = null;
  function measureTargets() {
    targetRects = new Map();
    viewportBounds = viewport.getBoundingClientRect();
    for (const element of viewport.querySelectorAll(".mind-node")) {
      if (element.dataset.nodeId === session?.nodeId) continue;
      const rect = element.getBoundingClientRect();
      targetRects.set(element, {
        left: (rect.left - viewportBounds.left - state.panX) / state.scale,
        top: (rect.top - viewportBounds.top - state.panY) / state.scale,
        right: (rect.right - viewportBounds.left - state.panX) / state.scale,
        bottom: (rect.bottom - viewportBounds.top - state.panY) / state.scale,
        width: rect.width / state.scale, height: rect.height / state.scale,
      });
    }
    return targetRects;
  }
  function findTarget(x, y) {
    if (!targetRects) measureTargets();
    // Camera movement changes only this transform, not the measured card layout.
    const worldX = (x - viewportBounds.left - state.panX) / state.scale;
    const worldY = (y - viewportBounds.top - state.panY) / state.scale;
    let best = null, distance = Infinity;
    for (const [element, rect] of targetRects) {
      const dx = Math.max(rect.left - worldX, worldX - rect.right, 0);
      const dy = Math.max(rect.top - worldY, worldY - rect.bottom, 0);
      if (dx > 28 / state.scale || dy > 54 / state.scale) continue;
      const score = dx * dx + dy * dy;
      if (score < distance) { best = { element, rect }; distance = score; }
    }
    if (!best) return null;
    const { element } = best;
    const rect = projectDragRect(best.rect, viewportBounds, state);
    const ratio = (x - rect.left) / rect.width;
    const position = y > rect.bottom + 4 ? "inside" : ratio < .2 ? "before" : ratio > .8 ? "after" : "inside";
    return { element, rect, nodeId: element.dataset.nodeId, position };
  }
  function paint() {
    frame = null;
    if (!session?.active) return;
    const { x, y } = session;
    if (!targetRects) measureTargets();
    const bounds = viewportBounds;
    const dx = x < bounds.left + 30 ? 9 : x > bounds.right - 30 ? -9 : 0;
    const dy = y < bounds.top + 30 ? 9 : y > bounds.bottom - 30 ? -9 : 0;
    if (dx || dy) {
      pan(dx, dy);
    }
    // Read pass: resolve the landing target before any preview class or style is
    // written, so the browser never has to re-layout between the two.
    const target = findTarget(x, y);
    const targetElement = target?.element ?? null;
    const targetPosition = target?.position ?? null;
    const targetRect = target?.rect ?? null;
    let valid = false;
    if (target) {
      valid = canDropNode(state.graph, session.nodeId, target.nodeId, target.position);
    }

    // Write pass: from here on only styles and classes change.
    ghost.style.transform = `translate3d(${Math.min(x + 16, innerWidth - 245)}px,${Math.min(y + 16, innerHeight - 70)}px,0)`;
    if (previewElement !== targetElement || previewValid !== valid) {
      clearPreview();
      previewElement = targetElement; previewValid = valid;
      previewElement?.classList.add(valid ? "sg-drop-target" : "sg-drop-invalid");
    }
    if (!target || !valid) { slot.hidden = true; path.removeAttribute("d"); }
    state.dropTarget = null;
    if (valid || !target) delete hint.dataset.invalid;
    hint.hidden = false;
    hint.style.transform = `translate3d(${Math.max(8, Math.min(x + 16, innerWidth - 280))}px,${Math.max(8, Math.min(y + 54, innerHeight - 38))}px,0)`;
    if (!target) {
      text(hint, "左侧：插入同级之前 · 右侧：之后 · 中间：成为子节点 · Esc 取消");
    } else if (!valid) {
      text(hint, "不能移动到自己的子树中"); hint.dataset.invalid = "true";
    } else {
      state.dropTarget = { nodeId: target.nodeId, position: targetPosition };
      const rect = targetRect;
      const position = targetPosition;
      const label = position === "inside" ? "成为子节点（改变父级）" : position === "before" ? "插入目标同级之前（左侧）" : "插入目标同级之后（右侧）";
      text(hint, `松手：${label}`);
      slot.hidden = false;
      slot.dataset.position = position;
      if (position === "inside") {
        const width = Math.min(rect.width, 190);
        const left = rect.left + rect.width / 2 - width / 2, top = rect.bottom + 18;
        slot.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:30px`;
        text(slot, "新子节点位置");
        const x1 = rect.left + rect.width / 2, y1 = rect.bottom;
        path.setAttribute("d", `M${x1},${y1} C${x1},${y1 + 10} ${x1},${top - 8} ${x1},${top}`);
      } else {
        const left = position === "before" ? rect.left - 12 : rect.right + 8;
        slot.style.cssText = `left:${left}px;top:${rect.top}px;width:4px;height:${rect.height}px`;
        text(slot, "");
        path.removeAttribute("d");
      }
    }
    if (dx || dy) frame = requestAnimationFrame(paint);
  }
  function end(commit) {
    if (!session) return;
    clearTimeout(blurTimer);
    blurTimer = null;
    const active = session.active;
    const nodeId = session.nodeId, target = state.dropTarget;
    session.element.classList.remove("dragging");
    session = null;
    if (frame) cancelAnimationFrame(frame);
    frame = null; ghost.hidden = true; clearPreview();
    targetRects = null;
    state.dragNodeId = null; state.dropTarget = null;
    document.body.classList.remove("sg-node-dragging");
    endGraphInteraction("node");
    if (active) {
      suppressedClick = true; setTimeout(() => { suppressedClick = false; }, 0);
      if (commit && target) Promise.resolve(drop(nodeId, target.nodeId, target.position)).finally(finish);
      else finish();
    } else finish();
  }
  viewport.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || !canStart()) return;
    if (event.target.closest("button, input, textarea, select, [role='button'], form")) return;
    const element = event.target.closest(".mind-node:not(.editing)");
    if (!element) return;
    targetRects = null;
    session = { nodeId: element.dataset.nodeId, element, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false };
    // Freeze background DOM replacement from press, not only after the threshold.
    state.dragNodeId = session.nodeId;
    beginGraphInteraction("node");
    event.preventDefault();
  });
  // Listen at window level instead of relying on pointer capture. Chromium can
  // emit lostpointercapture immediately after a threshold-crossing move in an
  // extension page, which used to cancel the gesture before the first preview.
  // Window-level events keep following the mouse across the viewport without
  // retargeting ordinary clicks away from their node.
  function handleMove(event) {
    if (!session || (event.type !== "mousemove" && session.pointerId !== event.pointerId)) return;
    clearTimeout(blurTimer);
    blurTimer = null;
    session.x = event.clientX; session.y = event.clientY;
    if (!session.active) {
      if (Math.hypot(session.x - session.startX, session.y - session.startY) < 6) return;
      measureTargets();
      session.active = true; state.dragNodeId = session.nodeId;
      session.element.classList.add("dragging"); document.body.classList.add("sg-node-dragging");
      ghost.textContent = effectiveTitle(state.graph.nodes[session.nodeId]); ghost.hidden = false;
    }
    event.preventDefault();
    if (!frame) frame = requestAnimationFrame(paint);
  }
  window.addEventListener("pointermove", handleMove, true);
  // Some extension-page input paths emit mouse events without a follow-up
  // pointermove. Keep the pointer session but accept the legacy event stream
  // too, so a real drag cannot remain armed with no preview.
  window.addEventListener("mousemove", handleMove, true);
  function handleUp(event) {
    if (!session || (event.type !== "mouseup" && session.pointerId !== event.pointerId)) return;
    clearTimeout(blurTimer);
    blurTimer = null;
    // Recompute the final landing point even if the last pointer frame was coalesced.
    if (session.active) { session.x = event.clientX; session.y = event.clientY; paint(); }
    end(true);
  }
  window.addEventListener("pointerup", handleUp, true);
  window.addEventListener("mouseup", handleUp, true);
  window.addEventListener("pointercancel", () => end(false), true);
  window.addEventListener("resize", () => {
    targetRects = null;
    if (session?.active && !frame) frame = requestAnimationFrame(paint);
  });
  window.addEventListener("scroll", () => {
    targetRects = null;
    if (session?.active && !frame) frame = requestAnimationFrame(paint);
  }, true);
  window.addEventListener("blur", () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => end(false), 180);
  });
  window.addEventListener("focus", () => {
    clearTimeout(blurTimer);
    blurTimer = null;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) end(false);
  });
  document.addEventListener("keydown", event => {
    if (session && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); end(false); }
  }, true);
  document.addEventListener("click", event => {
    if (suppressedClick) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
}
