import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { fixture, sandbox, sampleUrl } from "./fixture.mjs";

function success(result, expected) {
  assert.equal(result.code, 0, result.text);
  assert.match(result.text, expected);
}
function failure(t, result, expected) {
  assert.equal(result.code, 1, result.text);
  assert.match(result.text, expected);
  t.diagnostic(result.text.split("\n").at(-1));
}
function noInstall(f) {
  assert.deepEqual(readdirSync(f.local).filter(x => x.startsWith("SessionGraph-Standalone")), []);
}
async function localServer(t) {
  const server = createServer((req, res) => res.end("existing service"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server;
}
const disposable = (t, options) => {
  const f = fixture(sandbox(), options);
  t.after(async () => {
    if (existsSync(join(f.home, "installation.json"))) success(await f.run("uninstall"), /Removed Session Graph/);
  });
  return f;
};

test("offline one-command install, self-check, idempotent restart and clean uninstall", async t => {
  const f = disposable(t, { config: { SG_OFFLINE: "1" } });
  const result = await f.run();
  success(result, /SQLite ready \| 36 cards \| loopback only/);
  assert.match(result.text, /Self-check passed/);
  assert.match(result.text, /Model: off/);
  const { port, token, publicKey } = f.receipt();
  assert.ok(!result.text.includes(token));
  const origin = `http://127.0.0.1:${port}`;
  const health = await f.request("/health");
  assert.equal(health.port, port);
  assert.equal((await fetch(origin + "/graph-ui")).status, 401);
  assert.equal((await fetch(origin + "/graph-ui", {
    headers: { Origin: "https://example.invalid", "X-Session-Graph-Token": token },
  })).status, 403);
  assert.equal(Object.keys((await f.request("/graph-ui")).graph.nodes).length, 36);
  const manifest = () => JSON.parse(readFileSync(join(f.home, "extension", "manifest.json")));
  assert.equal(manifest().key, publicKey);
  assert.deepEqual(manifest().host_permissions, ["http://127.0.0.1/*"]);
  assert.deepEqual(manifest().content_scripts[0].include_globs, [origin + sampleUrl]);
  assert.equal(manifest().content_scripts.length, 1);
  success(await f.run("check"), /Self-check passed/);
  success(await f.run(), /Already running/);
  assert.equal((await f.request("/health")).pid, health.pid);
  success(await f.run("stop"), /Session Graph stopped/);
  failure(t, await f.run("check"), /Service stopped/);
  success(await f.run("", { SG_CAPTURE_CHATS: "1" }), /36 cards/);
  assert.equal(f.receipt().port, port);
  assert.ok(f.receipt().token === token && manifest().key === publicKey);
  assert.ok(manifest().host_permissions.includes("https://chatgpt.com/*"));
  assert.ok(manifest().host_permissions.includes("https://claude.ai/*"));
  assert.ok(manifest().host_permissions.includes("https://gemini.google.com/*"));
  for (const rule of manifest().content_scripts) for (const file of rule.js) assert.ok(existsSync(join(f.home, "extension", file)), file);
  success(await f.run("uninstall"), /Removed Session Graph files/);
  noInstall(f);
  await assert.rejects(fetch(origin + "/health", { signal: AbortSignal.timeout(2000) }));
  success(await f.run("uninstall"), /Nothing installed/);
  t.diagnostic(`offline OK, ${port}, ${result.ms} ms, 36 cards, HTTP 401/403, restart kept identity, files gone`);
});

test("occupied port is explained, owner survives and automatic port works", async t => {
  const server = await localServer(t);
  const port = server.address().port;
  const f = disposable(t);
  failure(t, await f.run("", { SG_PORT: String(port) }), new RegExp(`Port ${port} is busy.*SG_PORT='0'`));
  noInstall(f);
  success(await f.run("", { SG_PORT: "0" }), /Self-check passed/);
  assert.notEqual(f.receipt().port, port);
  success(await f.run("uninstall"), /Removed Session Graph/);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "existing service");
  noInstall(f);
});

test("no Node on PATH and offline mode gives an actionable installation hint", async t => {
  const f = disposable(t, { node: false });
  const start = await f.run("", { SG_OFFLINE: "1" });
  failure(t, start, /Node\.js 24 is missing.*unset SG_OFFLINE/);
  assert.doesNotMatch(start.text, /Downloading/);
  noInstall(f);
});

test("a real failed runtime download cleans staging and explains offline recovery", async t => {
  const f = disposable(t, { node: false });
  const proxy = await localServer(t);
  const targets = [];
  proxy.on("connect", (req, socket) => { targets.push(req.url); socket.destroy(); });
  const result = await f.downloadThrough(proxy.address().port);
  assert.ok(targets.length > 0 && targets.every(target => target === "nodejs.org:443"));
  failure(t, result, /Cannot download Node\.js.*internet connection or proxy.*offline/);
  noInstall(f);
});

test("a user folder without an installation receipt is never adopted or deleted", async t => {
  const f = fixture(sandbox());
  mkdirSync(f.home);
  const foreign = join(f.home, "graph.sqlite3");
  writeFileSync(foreign, "unrelated");
  for (const action of ["", "uninstall"]) failure(t, await f.run(action), /Unowned/);
  assert.deepEqual(readdirSync(f.home), ["graph.sqlite3"]);
  assert.equal(readFileSync(foreign, "utf8"), "unrelated");
});

test("uninstall keeps added, modified, and linked user files and removes only owned files", async t => {
  const f = disposable(t);
  success(await f.run(), /Self-check passed/);
  const extra = join(f.home, "my notes.txt"), changed = join(f.home, "extension", "graph.html");
  const outside = join(f.dir, "untouched");
  mkdirSync(outside);
  const sentinel = join(outside, "keep.txt");
  for (const file of [extra, changed, sentinel]) writeFileSync(file, "mine");
  symlinkSync(outside, join(f.home, "other-folder"), "junction");
  success(await f.run("uninstall"), /Kept other or modified files/);
  for (const file of [extra, changed, sentinel]) assert.equal(readFileSync(file, "utf8"), "mine");
  assert.deepEqual(readdirSync(f.home).sort(), ["extension", "my notes.txt", "other-folder"]);
  assert.deepEqual(readdirSync(join(f.home, "extension")), ["graph.html"]);
  t.diagnostic("user notes, edited graph.html and junction target survived, database and generated credentials removed");
});

test("an installation junction cannot redirect writes or uninstall into another folder", async t => {
  const f = fixture(sandbox()), outside = join(f.dir, "elsewhere");
  mkdirSync(outside);
  symlinkSync(outside, f.home, "junction");
  for (const action of ["", "uninstall"]) failure(t, await f.run(action), /Unowned/);
  assert.deepEqual(readdirSync(outside), []);
  assert.ok(existsSync(f.home));
});

test("a pre-existing portable runtime is not executed, changed or removed", async t => {
  const f = fixture(sandbox()), runtime = f.home + ".runtime";
  mkdirSync(runtime);
  writeFileSync(join(runtime, "node.exe"), "not an executable");
  writeFileSync(join(runtime, "installed-by-session-graph.txt"), "not ours");
  for (const action of ["", "uninstall"]) failure(t, await f.run(action), /left untouched/);
  assert.equal(readFileSync(join(runtime, "node.exe"), "utf8"), "not an executable");
  assert.equal(readFileSync(join(runtime, "installed-by-session-graph.txt"), "utf8"), "not ours");
});
