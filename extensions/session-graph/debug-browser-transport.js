// Web execution has one destination: the dedicated browser at CDP 9222.
// The caller's extension retains the job, Prompt, lifecycle and result.
const CDP = "http://127.0.0.1:9222";
const dedicatedSocket = url => /^ws:\/\/127\.0\.0\.1:9222\/devtools\/(?:browser|page)\//.test(url || "");
async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" });
  if (!response.ok) throw Error(`调试浏览器连接失败（${response.status}）`);
  return response.json();
}
export async function debugBrowserCommand(url, method, params = {}) {
  if (!dedicatedSocket(url)) throw Error("只允许连接专用调试浏览器 9222");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const finish = (error, result) => {
      clearTimeout(timer); socket.close();
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(() => finish(Error("调试浏览器操作超时；请核对原任务，未自动重发")), 10000);
    socket.onerror = () => finish(Error("调试浏览器连接断开；未自动重发"));
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onmessage = event => {
      const packet = JSON.parse(String(event.data));
      if (packet.id !== 1) return;
      if (packet.error || packet.result?.exceptionDetails)
        finish(Error("调试浏览器操作失败；请核对原任务，未自动重发"));
      else finish(null, packet.result);
    };
  });
}
export function createDebugBrowserTransport({ fetchJson: read = fetchJson, command = debugBrowserCommand } = {}) {
  const targets = () => read(`${CDP}/json/list`);
  async function get(id) {
    const target = (await targets()).find(target => target.id === id);
    if (!target) throw Error("调试浏览器中的原任务标签已关闭；未另开或重发");
    if (!dedicatedSocket(target.webSocketDebuggerUrl)) throw Error("只允许连接专用调试浏览器 9222");
    if (!/^https:\/\/chatgpt\.com(?:\/|$)/.test(target.url))
      throw Error("原任务标签已离开 ChatGPT；未操作其他页面");
    return target;
  }
  return {
    targets,
    get,
    async create(url) {
      if (!/^https:\/\/chatgpt\.com(?:\/|$)/.test(url)) throw Error("仅允许打开 ChatGPT 任务会话");
      const version = await read(`${CDP}/json/version`);
      if (!dedicatedSocket(version.webSocketDebuggerUrl)) throw Error("只允许连接专用调试浏览器 9222");
      const result = await command(version.webSocketDebuggerUrl, "Target.createTarget", { url, background: true });
      if (!result?.targetId) throw Error("任务标签创建结果未知；未重复打开");
      return result.targetId;
    },
    async evaluate(id, expression) {
      const target = await get(id);
      const result = await command(target.webSocketDebuggerUrl, "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true });
      return result?.result?.value;
    },
  };
}
