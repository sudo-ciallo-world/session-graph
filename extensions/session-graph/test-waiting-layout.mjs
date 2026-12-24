// Checks the real production geometry helpers: the waiting band is a sibling of
// the viewport inside one column, so the viewport rect that pan/zoom/drag math
// reads is already the canvas rect. These assertions run against the shipping
// CSS source, not a re-implementation of the formula.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("./graph.css", import.meta.url), "utf8");

function ruleBody(selector) {
  const pattern = new RegExp(
    `(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`
  );
  const match = css.match(pattern);
  assert.ok(match, `missing CSS rule: ${selector}`);
  return match[1];
}

const column = ruleBody(".canvas-column");
assert.match(column, /display:\s*flex/, "canvas column is a flex column");
assert.match(column, /flex-direction:\s*column/);
assert.match(column, /min-height:\s*0/, "column can shrink inside the grid row");

const viewport = ruleBody(".viewport");
assert.match(viewport, /position:\s*relative/, "viewport keeps its own positioning context");
assert.match(viewport, /flex:\s*1 1 auto/, "viewport takes the space left by the band");
assert.doesNotMatch(viewport, /display:\s*flex/, "viewport must not become a flex container");
assert.match(viewport, /overflow:\s*hidden/);

const band = ruleBody(".waiting-band");
assert.match(band, /flex:\s*0 0 auto/, "band keeps its intrinsic height");
assert.match(band, /max-height:/, "band height is bounded");
assert.match(band, /overflow-y:\s*auto/, "band scrolls instead of truncating");
assert.doesNotMatch(band, /position:\s*(absolute|fixed)/, "band must not overlay the canvas");
assert.match(css, /\.waiting-band\[hidden\]\s*\{[^}]*display:\s*none/, "hidden band takes no space");

// The camera must keep the original absolute positioning it had before the band.
const camera = ruleBody(".camera");
assert.match(camera, /position:\s*absolute/);
assert.match(camera, /top:\s*0/);
assert.match(camera, /left:\s*0/);
assert.doesNotMatch(css, /\.viewport\s*>\s*\.camera/, "camera layout must not be overridden");

// The waiting list exposes every item; no truncation copy or arbitrary caps.
assert.doesNotMatch(css, /waiting-chip-more/, "no truncated-list placeholder remains");

console.log("test-waiting-layout: ok");
