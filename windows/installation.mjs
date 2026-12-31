import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const home = resolve(process.env.LOCALAPPDATA, "SessionGraph-Standalone");
const receipt = join(home, "installation.json");
const format = "SessionGraph-Windows/1";
const hash = data => createHash("sha256").update(data).digest("hex");
const stat = path => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = info => `${info.dev}/${info.ino}/${info.birthtimeNs}`;
const refuse = () => { throw new Error("Unowned, changed or linked installation file. Keep your files and use a clean SessionGraph-Standalone folder."); };
const directories = new Set(["extension", "extension/icons", "journal", "migration"]);

function validEntry([name, entry]) {
  if (!entry || !/^\d+\/\d+\/\d+$/.test(entry.id)) return false;
  if (entry.folder === true) return directories.has(name) && !entry.hash;
  if (entry.folder !== false) return false;
  if (/^(graph\.sqlite3(-wal|-shm)?|journal\/\d{4}-\d{2}-\d{2}\.jsonl)$/.test(name)) return !entry.hash;
  if (!/^[a-f0-9]{64}$/.test(entry.hash)) return false;
  return /^migration\/[a-f0-9]{64}\.json$/.test(name) ||
    /^extension\/(?:[\w.-]+\.(js|css)|manifest\.json|graph\.html|icons\/icon-(16|32|48|128)\.png)$/.test(name);
}

// Every entry is relative to this installation. Never follow a link, trust a
// path from a receipt, search for files by suffix or delete a directory tree.
export function local(name) {
  if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) ||
      name.split("/").some(part => part.endsWith(".") || /^(con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(part))) refuse();
  const path = resolve(home, name);
  if (relative(home, path).split(sep).join("/") !== name) refuse();
  let current = home;
  for (const part of ["", ...name.split("/")]) {
    current = join(current, part);
    const info = stat(current);
    if (info && (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1n)))) refuse();
  }
  return path;
}

export function load() {
  const base = stat(home);
  if (!base) return null;
  if (!base.isDirectory() || base.isSymbolicLink() || !stat(local("installation.json"))) refuse();
  let data;
  try { data = JSON.parse(readFileSync(receipt, "utf8")); } catch { refuse(); }
  if (data?.format !== format || data.directory !== identity(base) ||
      !/^[0-9a-f]{48}$/.test(data.control) || !/^[0-9a-f]{64}$/.test(data.token) ||
      !Number.isInteger(data.port) || data.port < 0 || data.port > 65535 ||
      !data.files || typeof data.files !== "object" || Array.isArray(data.files) ||
      !Object.entries(data.files).every(validEntry) || !data.publicKey) refuse();
  return data;
}

export function create() {
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" },
  });
  mkdirSync(home);
  const data = {
    format, directory: identity(stat(home)), port: 0, files: {},
    control: randomBytes(24).toString("hex"), token: randomBytes(32).toString("hex"),
    publicKey: publicKey.toString("base64"),
  };
  writeFileSync(receipt, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
  return data;
}

export function save(data) {
  const temp = local(`saving-${randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
  try { renameSync(temp, local("installation.json")); }
  catch (error) { unlinkSync(temp); throw error; }
}

export const pipeName = data => `\\\\.\\pipe\\session-graph-${data.control}`;
export const extensionId = data => hash(Buffer.from(data.publicKey, "base64")).slice(0, 32)
  .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
export const baseUrl = data => `http://127.0.0.1:${data.port}`;
export const samplePath = "/session-graph/c/sg-example-reply";

function matches(entry, info, path) {
  return entry && entry.id === identity(info) && entry.folder === info.isDirectory() &&
    (!entry.hash || entry.hash === hash(readFileSync(path)));
}

// SQLite and the journal update their own files in place. Static extension
// assets additionally require a byte-for-byte match before update or removal.
export function owned(data, name) {
  const path = local(name), info = stat(path);
  if (info && !matches(data.files[name], info, path)) refuse();
  return path;
}

export function record(data, name, immutable = false) {
  const path = local(name), info = stat(path);
  if (!info) return;
  data.files[name] = { id: identity(info), folder: info.isDirectory(),
    ...(immutable && { hash: hash(readFileSync(path)) }) };
}

export function folder(data, name) {
  const path = owned(data, name);
  if (!stat(path)) { mkdirSync(path); record(data, name); }
  return path;
}

export function asset(data, name, content) {
  const path = owned(data, name);
  if (stat(path) && data.files[name].hash === hash(content)) return;
  writeFileSync(path, content, { flag: stat(path) ? "w" : "wx", mode: 0o600 });
  record(data, name, true);
}

export function remove(data) {
  if (load()?.control !== data.control) refuse();
  const entries = Object.entries(data.files).sort(([a], [b]) => b.length - a.length);
  let kept = false;
  for (const [name, entry] of entries) {
    let path;
    try { path = local(name); } catch { kept = true; continue; }
    const info = stat(path);
    if (!info) continue;
    if (!matches(entry, info, path)) { kept = true; continue; }
    if (!info.isDirectory()) unlinkSync(path);
    else if (!readdirSync(path).length) rmdirSync(path);
    else kept = true;
  }
  unlinkSync(receipt);
  if (!readdirSync(home).length) rmdirSync(home);
  else kept = true;
  return kept;
}
