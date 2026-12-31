import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { constants, setPriority, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const checkout = fileURLToPath(new URL("../../", import.meta.url));
export const sampleReply = "Compare the rain gauge with a manual reading before publishing the forecast.";
export const sampleId = "sg-example-reply";
export const sampleUrl = `/session-graph/c/${sampleId}`;

export function sandbox(parent = tmpdir()) {
  setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
  // No single Windows code page has both, so this fails wherever a path is converted to one.
  return mkdtempSync(join(realpathSync(parent), "sg test 测试한국-"));
}

// Only OS locations are inherited. No profile, Node modules, credentials,
// shell customisations or Session Graph settings from the build machine.
export function fixture(dir, { cwd = checkout, node = true, config = {} } = {}) {
  const profile = join(dir, "User profile"), local = join(profile, "AppData", "Local");
  const roaming = join(profile, "AppData", "Roaming"), temp = join(profile, "Temp");
  for (const path of [local, roaming, temp]) mkdirSync(path, { recursive: true });
  const win = process.env.SystemRoot, system = join(win, "System32");
  const env = {
    SystemRoot: win, WINDIR: win, ComSpec: join(system, "cmd.exe"),
    PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PATH: [...(node ? [dirname(process.execPath)] : []), system, win, join(system, "WindowsPowerShell", "v1.0")].join(";"),
    USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp, ...config,
  };
  const home = join(local, "SessionGraph-Standalone");
  const receipt = () => JSON.parse(readFileSync(join(home, "installation.json")));
  async function execute(exe, args, overrides = {}) {
    const start = performance.now();
    const child = spawn(exe, args, {
      windowsHide: true, cwd: resolve(cwd), env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "pipe"],
    });
    const output = [];
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => output.push(chunk));
    // Both the command and its pipes must close while the service is alive.
    // Bound a handle leak so the test's finally block can still uninstall.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill();
    }, 210_000);
    let code;
    try { [code] = await once(child, "close"); }
    finally { clearTimeout(timer); }
    if (timedOut) throw Error("The installer or its output pipes failed to close");
    const text = Buffer.concat(output).toString("utf8").replaceAll("\r", "").trim();
    return { code, text, ms: Math.round(performance.now() - start) };
  }
  function run(action = "", overrides = {}) {
    if (!["", "start", "check", "stop", "uninstall"].includes(action)) throw Error("Invalid action");
    return execute(env.ComSpec, ["/d", "/c", ".\\install.cmd", ...(action ? [action] : [])], overrides);
  }
  function downloadThrough(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid port");
    // Apply the failing proxy to the child process only. No OS settings,
    // network adapters, host files or real credentials are involved.
    return execute(join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
        `[Net.WebRequest]::DefaultWebProxy=[Net.WebProxy]::new('http://127.0.0.1:${port}'); ` +
        "& .\\windows\\bootstrap.ps1; exit $LASTEXITCODE"]);
  }
  async function request(path, data) {
    const { port, token } = receipt();
    const result = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "X-Session-Graph-Token": token, "content-type": "application/json" },
      ...(data && { method: "POST", body: JSON.stringify(data) }),
    });
    if (!result.ok) throw Error(`${path} returned ${result.status} ${await result.text()}`);
    return result.json();
  }
  return { dir, local, profile, home, run, receipt, request, downloadThrough };
}

export async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const result = await fn();
    if (result) return result;
    if (Date.now() > end) throw Error(`Timed out after ${timeout} ms: ${fn.toString().slice(0, 120)}`);
    await pause(125);
  }
}

export async function mockModel() {
  const key = randomUUID(), title = `Check the rain gauge ${randomUUID().slice(0, 8)}`;
  const calls = [];
  const mock = { calls, title, mode: "ok" };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    if (req.method !== "POST" || req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== `Bearer ${key}`) return res.writeHead(403).end();
    const request = JSON.parse(text);
    if (request.model !== "local-fixture" || request.messages[0].role !== "system" ||
        request.messages[1].role !== "user") return res.writeHead(400).end();
    const inputs = JSON.parse(request.messages[1].content);
    calls.push(inputs);
    if (typeof mock.mode === "number") return res.writeHead(mock.mode).end(`Do not display this: ${key}`);
    const cards = inputs.map(({ index, text }) => ({
      index, title: text === sampleReply ? title : "Unexpected input", summary: text, type: "NextAction",
    }));
    const content = mock.mode === "invalid" ? "bad JSON" : JSON.stringify({ task: "Weather app", cards });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  mock.config = { SG_MODEL_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
    SG_MODEL: "local-fixture", SG_MODEL_API_KEY: key };
  mock.close = () => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return mock;
}
