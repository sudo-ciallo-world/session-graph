import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createPipe } from "node:net";
import { join } from "node:path";
import { constants, setPriority } from "node:os";
import { Store } from "../server/store.mjs";
import { Journal, journalName } from "../server/journal.mjs";
import { digestOf, importBytes, normalizeDump } from "../server/migration.mjs";
import { makeServer } from "../server/server.mjs";
import { extractSourceSteps } from "../server/shared/source-steps.js";
import { CHATS, fullGraph } from "../examples/task-tree/data.js";
import { captureJobs, settings } from "./model.mjs";
import { prepareExtension } from "./extension.mjs";
import { baseUrl, extensionId, folder, load, owned, pipeName, record, root, samplePath, save } from "./installation.mjs";

setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
const install = load();
const legacy = join(root, "server", "shared");
const status = { pid: process.pid, model: false, classified: 0, error: "" };
let store, core, jobs, ready = false, closing;

// Keep the journal's real creation times and file IDs. An unrelated dated
// file dropped into this directory must never be treated as our own.
class LocalJournal extends Journal {
  files() {
    return super.files().filter(file => {
      owned(install, `journal/${file}`);
      return true;
    });
  }
  append(rows) {
    const names = new Set(rows.map(row => `journal/${journalName(row.at)}`));
    const added = [...names].filter(name => !install.files[name]);
    for (const name of added) owned(install, name);
    super.append(rows);
    if (added.length) {
      for (const name of added) record(install, name);
      save(install);
    }
  }
}

async function openStore() {
  const db = "graph.sqlite3", database = owned(install, db);
  if (install.files[db] && !existsSync(database)) throw Error("Session Graph database missing. Restore your data before starting.");
  for (const suffix of ["-wal", "-shm"]) owned(install, db + suffix);
  const journal = new LocalJournal(folder(install, "journal"));
  store = new Store(database, { journal, guardCards: true });
  for (const suffix of ["", "-wal", "-shm"]) record(install, db + suffix);
  save(install);
  if (store.db.prepare("SELECT 1 FROM imports LIMIT 1").get()) return;

  const seed = { "ctg:graph:v2": fullGraph() };
  for (const [id, , , text] of CHATS) {
    seed[`ctg:evidence:${id}`] = { messages: [{ id: `${id}-m`, role: "assistant", text }] };
  }
  const directory = folder(install, "migration");
  const bytes = JSON.stringify(normalizeDump(seed));
  const name = `migration/${digestOf(bytes)}.json`;
  owned(install, name);
  owned(install, name + ".part");
  try { await importBytes(store, Buffer.from(bytes), { legacy, directory }); }
  finally { record(install, name, true); save(install); }
  // The graph's "open" view uses webLastSeenAt, not a stale tab id.
  store.apply(CHATS.map(([id, , title]) => {
    const row = store.row("sessions", id);
    return { entity: "sessions", id, expectedVersion: row.version,
      data: { ...row.data, title, webLastSeenAt: Date.now(), messageOrdinal: 1 } };
  }));
}

// These two bundled pages have no access to the pairing token or live data.
// The original API handles all graph operations, authentication and streams.
const pages = new Map([
  ["/", readFileSync(join(root, "docs", "demo", "index.html"))],
  [samplePath, readFileSync(join(root, "examples", "reply.html"))],
]);
const http = createServer((req, res) => {
  if (!ready) { res.writeHead(503).end(); return; }
  const path = req.url.split("?")[0];
  if (req.method === "GET" && pages.has(path)) {
    if (req.headers.host !== new URL(baseUrl(install)).host) { res.writeHead(403).end(); return; }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(pages.get(path));
    return;
  }
  core.emit("request", req, res);
});

// Lifecycle commands go over a per-installation Windows pipe, never a PID
// from a stale file, a shared port, or an endpoint accessible to web pages.
const control = createPipe(socket => {
  socket.setTimeout(4000, () => socket.destroy());
  socket.on("error", () => {});
  socket.once("data", async bytes => {
    if (!ready) { socket.end('{"starting":true}'); return; }
    if (bytes.toString() === "stop") {
      await close();
      socket.end('{"stopped":true}');
    } else socket.end(JSON.stringify(status));
  });
});

export function close() {
  return closing ??= (async () => {
    ready = false;
    if (control.listening) control.close();
    if (http.listening) {
      const done = once(http, "close");
      http.close();
      http.closeAllConnections();
      await done;
    }
    await jobs?.close();
    core?.close();
    store?.close();
  })();
}

async function start() {
  const config = settings();
  status.model = !!config;
  const port = process.env.SG_PORT || install.port;
  if (!/^\d{1,5}$/.test(String(port)) || Number(port) > 65535) throw Error("Set SG_PORT to 0 (automatic) or a port from 1 to 65535.");
  control.listen(pipeName(install));
  await once(control, "listening");
  http.listen(Number(port), "127.0.0.1");
  await once(http, "listening");
  install.port = http.address().port;
  await openStore();
  jobs = captureJobs(store, config, status);
  core = makeServer({ store, token: install.token, legacy, allowedOrigin: `chrome-extension://${extensionId(install)}`,
    migrationDirectory: folder(install, "migration"), jobs, extractSourceSteps });
  status.chats = process.env.SG_CAPTURE_CHATS === "1";
  prepareExtension(install, status.chats);
  save(install);
  ready = true;
}

export async function launch() {
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  try { await start(); }
  catch (error) {
    await close();
    save(install);
    if (["EADDRINUSE", "EACCES"].includes(error.code) && error.syscall === "listen") {
      const port = process.env.SG_PORT || install.port;
      throw Error(`Port ${port} is busy or unavailable. Leave the other app running. Set $env:SG_PORT='0' for a free port and rerun .\\install.cmd.`);
    }
    throw error;
  }
}
