// Kill the store in the middle of writing, open it again and check that every confirmed write is still there.
// Everything happens in a temporary folder. Usage: node examples/crash-recovery.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Journal } from "../server/journal.mjs";
import { Store } from "../server/store.mjs";

const open = folder => new Store(join(folder, "graph.sqlite3"), { journal: new Journal(join(folder, "journal")) });

if (process.argv[2] === "writer") {
  const store = open(process.argv[3]);
  for (let i = 0; ; i += 1) {
    store.apply([{ entity: "nodes", id: `card-${i}`, expectedVersion: 0, data: { type: "Task", title: `Card ${i}` } }]);
    console.log(i); // printed only after the transaction is committed
  }
}

const folder = mkdtempSync(join(tmpdir(), "session-graph-demo-"));
try {
  const writer = spawn(process.execPath, [fileURLToPath(import.meta.url), "writer", folder],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  let confirmed = -1;
  for await (const line of createInterface({ input: writer.stdout })) {
    confirmed = Number(line);
    if (confirmed === 200) writer.kill("SIGKILL");
  }
  const store = open(folder);
  let kept = 0;
  while (kept <= confirmed && store.row("nodes", `card-${kept}`)) kept += 1;
  store.close();
  console.log(`confirmed before the kill: ${confirmed + 1}`);
  console.log(`still there after reopening: ${kept}`);
  if (kept !== confirmed + 1) process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
