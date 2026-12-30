// Opens the real task tree page with made-up data. No extension, account, model key or database.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const roots = { ui: resolve(process.env.SG_UI || join(here, "../extensions/session-graph")), demo: resolve(here, "task-tree") };
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };
const server = http.createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const [root, name] = path.startsWith("/demo/") ? [roots.demo, path.slice(6)] : [roots.ui, path === "/" ? "graph.html" : path.slice(1)];
  const file = resolve(root, name);
  try {
    if (!file.startsWith(root + sep)) throw Error("outside");
    let body = await readFile(file);
    if (path === "/") body = String(body).replace("<head>", '<head>\n<script src="/demo/shim.js"></script>\n<link rel="stylesheet" href="/demo/demo.css" />')
      .replace("</body>", '<script type="module" src="/demo/director.js"></script>\n</body>').replace('lang="zh-CN"', 'lang="en"');
    response.writeHead(200, { "content-type": types[extname(file)] || (path === "/" ? types[".html"] : "application/octet-stream"), "cache-control": "no-store" });
    response.end(body);
  } catch { response.writeHead(404); response.end(); }
});
server.listen(Number(process.env.PORT || 0), "127.0.0.1", () => console.log(`Open this in your browser: http://127.0.0.1:${server.address().port}/`));
