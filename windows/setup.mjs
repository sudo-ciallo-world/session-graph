import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import {
  baseUrl, create, extensionId, load, local, owned, pipeName, remove, samplePath,
} from "./installation.mjs";

const lines = [];
const report = line => lines.push(line);

function command(data, action) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipeName(data));
    let response = "";
    socket.setEncoding("utf8");
    socket.setTimeout(8000, () => socket.destroy(Error("The service is busy. Retry shortly.")));
    socket.once("connect", () => socket.write(action));
    socket.on("data", text => { response += text; });
    socket.once("end", () => {
      try { resolve(JSON.parse(response)); }
      catch { reject(Error("The local service did not confirm the command.")); }
    });
    socket.once("error", error => ["ENOENT", "ECONNREFUSED"].includes(error.code) ? resolve(null) : reject(error));
  });
}

async function selfCheck(data, status) {
  const url = baseUrl(data);
  const get = async (path, authenticated = false) => {
    const response = await fetch(url + path, { redirect: "error", signal: AbortSignal.timeout(8000),
      headers: authenticated ? { "X-Session-Graph-Token": data.token } : {} });
    if (!response.ok) throw Error(`Self-check ${path} failed (HTTP ${response.status}).`);
    return response;
  };
  const health = await (await get("/health")).json();
  if (!health.ok || health.pid !== status.pid || health.port !== data.port || health.service !== "sg-core")
    throw Error("Another service answered. Check SG_PORT.");
  const imported = await (await get("/import-status", true)).json();
  const state = await (await get("/graph-ui", true)).json();
  const demo = await (await get("/?scene=free")).text();
  const sample = await (await get(samplePath)).text();
  const manifest = JSON.parse(readFileSync(owned(data, "extension/manifest.json")));
  if (!imported.ready || !state.graph?.nodes || !demo.includes("sg/graph.js") ||
      !sample.includes('data-message-id="weather-reply"') || manifest.key !== data.publicKey ||
      !manifest.content_scripts[0].include_globs.includes(url + samplePath))
    throw Error("Self-check failed: database, sample or local extension is incomplete.");
  report(`[OK] Session Graph ready | SQLite ready | ${Object.keys(state.graph.nodes).length} cards | loopback only`);
  report(`[OK] Built-in tree: ${url}/?scene=free`);
  report(`Extension folder: ${local("extension")}`);
  report(`Extension ID: ${extensionId(data)} | sites: ${status.chats ? "sample + ChatGPT + Claude + Gemini" : "sample only"}`);
  report(`Sample reply: ${url}${samplePath}`);
  report(`Model: ${status.model ? `configured | classified batches: ${status.classified}` : "off (the sample tree works offline)"}`);
  if (status.error) throw Error(status.error);
  report("[OK] Self-check passed.");
}

async function main(action) {
  let data = load();
  const fresh = !data;
  if (!data && action !== "start") {
    if (action === "check") throw Error("Not installed. Run .\\install.cmd first.");
    report("[OK] Nothing installed.");
    return;
  }
  data ??= create();
  if (action === "stop" || action === "uninstall") {
    const result = await command(data, "stop");
    if (result && !result.stopped) throw Error("Service is starting. Retry shortly.");
    report(result ? "[OK] Session Graph stopped." : "[OK] Already stopped.");
    if (action === "uninstall") {
      const kept = remove(load());
      report("[OK] Removed Session Graph files." + (kept ? " Kept other or modified files." : ""));
    }
    return;
  }
  let status = await command(data, "status");
  if (status?.starting) throw Error("Service is starting. Retry shortly.");
  if (status) {
    if (action === "start") report("Already running. To change port, model or capture settings, run .\\install.cmd stop first.");
    return selfCheck(data, status);
  }
  if (action === "check") throw Error("Service stopped. Run .\\install.cmd to start it.");
  let service;
  try {
    service = await import("./service.mjs");
    await service.launch();
    data = load();
    status = await command(data, "status");
    if (!status || status.starting) throw Error("The new service is not responding.");
    await selfCheck(data, status);
  } catch (error) {
    await service?.close();
    const current = load();
    if (fresh && current?.control === data.control) remove(current);
    throw error;
  }
}

try { await main(process.argv[2]); }
catch (error) {
  report(`[ERROR] ${error.message}`);
  process.exitCode = 1;
}
if (process.argv[2] === "start" && /^sg-ready-[0-9a-f]{32}$/.test(process.argv[3])) {
  const ready = createConnection(`\\\\.\\pipe\\${process.argv[3]}`);
  ready.on("error", () => { process.exitCode = 1; });
  ready.end(JSON.stringify({ ok: !process.exitCode, lines }) + "\n");
} else console.log(lines.join("\n"));
