// TEST ONLY: actual extension HTTP headers, no real Graph or browser activation.
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await mkdtemp(path.join(os.tmpdir(), "TEST-ONLY-jump-http-"));
let browser, extensionId;
const sockets = [];
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const packet = JSON.parse(String(data)), call = pending.get(packet.id);
    if (!call) return;
    pending.delete(packet.id);
    clearTimeout(call.timer);
    if (packet.error || packet.result?.exceptionDetails) call.reject(Error(JSON.stringify(packet)));
    else call.resolve(packet.result);
  };
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject, timer: setTimeout(() => reject(Error("CDP timeout")), 10000) });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
const headers = [];
const server = createServer((req, res) => {
  headers.push({ origin: req.headers.origin || "", method: req.method, path: req.url });
  res.setHeader("Content-Type", "application/json");
  res.end('{"ok":true}');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "TEST ONLY jump HTTP probe", version: "1.0",
    host_permissions: ["http://127.0.0.1/*"], background: { service_worker: "probe.js" },
  }));
  await writeFile(path.join(directory, "probe.js"), `
    globalThis.result = fetch("http://127.0.0.1:${server.address().port}/web/focus/claim", {
      method: "POST", headers: {"Content-Type": "application/json", "X-Session-Graph-Token":"TEST ONLY"},
      body: "{}"
    }).then(r => r.json());
  `);
  const version = await (await fetch("http://127.0.0.1:9222/json/version")).json();
  browser = await connect(version);
  extensionId = (await browser("Extensions.loadUnpacked", { path: directory })).id;
  let worker;
  for (let count = 0; count < 100 && !worker; count++) {
    worker = (await (await fetch("http://127.0.0.1:9222/json/list")).json())
      .find(target => target.url === `chrome-extension://${extensionId}/probe.js`);
    if (!worker) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!worker) throw Error("TEST ONLY worker not found");
  const command = await connect(worker);
  await command("Runtime.runIfWaitingForDebugger");
  await command("Runtime.evaluate", {
    expression: "(async()=>{for(let i=0;i<100&&!globalThis.result;i++)await new Promise(r=>setTimeout(r,25));return await globalThis.result})()",
    awaitPromise: true, returnByValue: true,
  });
  console.log(JSON.stringify({ testOnly: true, extensionId, requests: headers }, null, 2));
} finally {
  if (extensionId) await browser("Extensions.uninstall", { id: extensionId });
  for (const socket of sockets) socket.close();
  await new Promise(resolve => server.close(resolve));
}
