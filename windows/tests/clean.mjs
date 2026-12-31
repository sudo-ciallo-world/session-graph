import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { checkout, fixture, sandbox } from "./fixture.mjs";

const hash = input => createHash("sha256").update(input).digest("hex");
function inventory(dir) {
  const files = [];
  function walk(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        assert.ok(entry.isFile(), "Only regular files are supported in the checkout");
        files.push([relative(dir, path).split(sep).join("/"), hash(readFileSync(path))]);
      }
    }
  }
  walk(dir);
  return files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}
const files = inventory(checkout);
const digest = hash(JSON.stringify(files));
for (const name of ["README.md", "README.zh-CN.md"]) {
  const text = readFileSync(join(checkout, name), "utf8").replaceAll("\r\n", "\n");
  assert.match(text, /^ *```powershell\n *\.\\install\.cmd\n *```$/m, `Check the install command in ${name}`);
}
const ids = new Set();
console.log(`source files=${files.length} manifest-sha256=${digest}`);
for (let run = 1; run <= 3; run++) {
  const dir = sandbox(), cwd = join(dir, "Session Graph");
  assert.deepEqual(readdirSync(dir), []);
  mkdirSync(cwd);
  assert.deepEqual(readdirSync(cwd), []);
  assert.equal(realpathSync(cwd), cwd);
  for (const [file] of files) {
    const target = join(cwd, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(checkout, file), target);
  }
  assert.deepEqual(inventory(cwd), files);
  const f = fixture(dir, { cwd, node: false });
  assert.deepEqual(readdirSync(f.local), []);
  console.log(`run=${run} folder=${dir.split(sep).at(-1)} emptyDestination=true filesIdentical=true freshProfile=true command=.\\install.cmd`);
  try {
    const result = await f.run();
    console.log(`run=${run} installMs=${result.ms} exit=${result.code}`);
    console.log(result.text.replace(/^Extension folder: .*$/m, "Extension folder: <fresh user profile>/SessionGraph-Standalone/extension"));
    assert.equal(result.code, 0);
    assert.match(result.text, /Node\.js 24 or newer was not found on PATH/);
    assert.match(result.text, /Verified SHA-256 for both/);
    assert.match(result.text, /SQLite ready \| 36 cards \| loopback only/);
    assert.match(result.text, /Model: off/);
    assert.match(result.text, /Self-check passed\./);
    assert.ok(result.text.includes(join(f.home, "extension")));
    const id = result.text.match(/Extension ID: ([a-p]{32}) /)[1];
    assert.ok(!ids.has(id));
    ids.add(id);
    const origin = `http://127.0.0.1:${f.receipt().port}`;
    assert.ok(result.text.includes(`${origin}/?scene=free`));
    const status = await f.run("check");
    assert.equal(status.code, 0, status.text);
    assert.match(status.text, /Self-check passed\./);
    const health = await f.request("/health");
    assert.equal(health.ok, true);
    assert.equal(health.port, f.receipt().port);
    assert.equal(Object.keys((await f.request("/graph-ui")).graph.nodes).length, 36);
    console.log(`run=${run} independentCheck=OK service=${health.service} port=${health.port} cards=36`);
  } finally {
    const cleanup = await f.run("uninstall");
    console.log(`run=${run} uninstallExit=${cleanup.code}`, cleanup.text);
    assert.equal(cleanup.code, 0);
    assert.ok(!existsSync(f.home) && !existsSync(f.home + ".runtime"));
    assert.deepEqual(readdirSync(f.local).filter(x => x.startsWith("SessionGraph-Standalone")), []);
    assert.deepEqual(inventory(cwd), files, "setup must not change its checkout");
    // Keep Windows' profile caches. Remove only the verified input copies.
    const folders = new Set([cwd]);
    for (const [file] of files) {
      const target = join(cwd, file);
      unlinkSync(target);
      for (let folder = dirname(target); folder !== cwd; folder = dirname(folder)) folders.add(folder);
    }
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) rmdirSync(folder);
  }
}
assert.deepEqual(inventory(checkout), files);
console.log("PASS 3/3 clean copies, independent checks and removals, input unchanged.");
