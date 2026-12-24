import test from "node:test";
import assert from "node:assert/strict";
import { beginGraphInteraction, endGraphInteraction, deferGraphWork } from "./graph-interaction.js";
import { projectDragRect, canDropNode } from "./node-drag.js";

test("overlapping gestures coalesce updates and flush the latest work only after release", () => {
  const frames = [], calls = [];
  globalThis.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
  beginGraphInteraction("node");
  beginGraphInteraction("wheel");
  assert.equal(deferGraphWork("load", () => calls.push("old")), true);
  deferGraphWork("load", () => calls.push("latest"));
  deferGraphWork("badge", () => calls.push("badge"));
  endGraphInteraction("node");
  assert.equal(frames.length, 0);
  endGraphInteraction("wheel");
  assert.equal(frames.length, 1);
  assert.deepEqual(calls, []);
  frames.shift()();
  assert.deepEqual(calls, ["latest", "badge"]);
});

test("a new gesture before the flush keeps background work paused; immediate work supersedes queued work", () => {
  const frames = [], calls = [];
  globalThis.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
  beginGraphInteraction("canvas");
  deferGraphWork("load", () => calls.push("stale"));
  endGraphInteraction("canvas");
  beginGraphInteraction("node");
  frames.shift()();
  assert.deepEqual(calls, []);
  deferGraphWork("load", () => calls.push("current"));
  endGraphInteraction("node");
  assert.equal(deferGraphWork("load", () => {}), false);
  frames.shift()();
  assert.deepEqual(calls, []);
});

test("world-space drop geometry follows camera pan and zoom without remeasuring cards", () => {
  const world = { left: 200, top: 300, width: 230, height: 120 };
  const bounds = { left: 250, top: 100 };
  const first = projectDragRect(world, bounds, { panX: 40, panY: -20, scale: 0.5 });
  assert.deepEqual(first, { left: 390, top: 230, width: 115, height: 60, right: 505, bottom: 290 });
  const moved = projectDragRect(world, bounds, { panX: 140, panY: 10, scale: 0.5 });
  assert.equal(moved.left - first.left, 100);
  assert.equal(moved.top - first.top, 30);
  assert.equal(moved.width, first.width);
  const zoomed = projectDragRect(world, bounds, { panX: 40, panY: -20, scale: 1 });
  assert.equal(zoomed.width, first.width * 2);
  assert.equal(zoomed.left, 490);
});

test("cached landing geometry cannot permit reparenting into a descendant", () => {
  const graph = { nodes: {
    parent: { id: "parent", auto: {} },
    child: { id: "child", auto: { parentId: "parent" } },
    other: { id: "other", auto: {} },
  } };
  assert.equal(canDropNode(graph, "parent", "child", "inside"), false);
  assert.equal(canDropNode(graph, "parent", "child", "before"), false);
  assert.equal(canDropNode(graph, "child", "other", "inside"), true);
});
