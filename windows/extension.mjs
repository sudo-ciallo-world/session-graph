import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { asset, baseUrl, folder, root, samplePath } from "./installation.mjs";

// Keep the distributed capture scripts, graph page and core transport intact.
// The standalone worker has no personal integrations or global shortcuts.
export function prepareExtension(data, chats) {
  const source = join(root, "extensions", "session-graph");
  const original = JSON.parse(readFileSync(join(source, "manifest.json")));
  const url = baseUrl(data), sample = url + samplePath;
  const manifest = {
    manifest_version: 3, name: "Session Graph (local)", version: original.version,
    minimum_chrome_version: original.minimum_chrome_version, key: data.publicKey,
    icons: original.icons, action: { default_title: "Session Graph" }, options_page: "graph.html",
    permissions: ["storage", "alarms"],
    host_permissions: ["http://127.0.0.1/*", ...(chats ? original.host_permissions.filter(p => p.startsWith("https://")) : [])],
    background: { service_worker: "worker.js", type: "module" },
    content_security_policy: { extension_pages: `script-src 'self'; object-src 'none'; connect-src 'self' ${url}` },
    content_scripts: [{
      matches: ["http://127.0.0.1" + samplePath], include_globs: [sample], js: ["content.js"], run_at: "document_idle",
    }, ...(chats ? original.content_scripts.filter(rule => rule.js?.includes("content.js")) : [])],
  };
  folder(data, "extension");
  folder(data, "extension/icons");
  const write = (name, value) => asset(data, `extension/${name}`, value);
  const copy = name => write(name, readFileSync(join(source, name)));
  for (const icon of Object.values(original.icons)) copy(icon);
  // Follow the public UI's static/module imports. No package install or bundler.
  const modules = new Set(["graph.js", "graph-find.js", "daily-goals.js",
    "content.js", "content-claude.js", "content-gemini.js", "web-source.js"]);
  for (const name of modules) {
    const text = readFileSync(join(source, name), "utf8");
    for (const [, next] of text.matchAll(/(?:from\s*|import\s*\(?\s*)["']\.\/([\w.-]+\.js)["']/g)) modules.add(next);
    write(name === "core-client.js" ? "transport.js" : name, text);
  }
  for (const file of readdirSync(source)) if (file.endsWith(".css")) copy(file);
  copy("graph.html");
  write("worker.js", readFileSync(new URL("./worker.js", import.meta.url)));
  write("core-client.js", readFileSync(new URL("./client.js", import.meta.url)));
  // Per-user pairing stays outside the checkout and is never web-accessible.
  write("instance.js", `export default ${JSON.stringify({ url, sample, chats, token: data.token })};\n`);
  write("manifest.json", JSON.stringify(manifest, null, 2));
}
