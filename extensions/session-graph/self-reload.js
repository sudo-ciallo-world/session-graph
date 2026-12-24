// 2026-11-18: reload this unpacked extension without touching any browser window.
// Write a new value into reload-token.txt (this folder); within ~30 s the worker sees
// the change and calls chrome.runtime.reload(). The baseline lives in storage.session,
// which survives worker sleep but is cleared by the reload itself.
const TOKEN_FILE = "reload-token.txt";
const ALARM = "ctg-self-reload";
const BASELINE_KEY = "ctg:self-reload:baseline";
export const APPLIED_KEY = "ctg:self-reload:applied";

export async function readReloadToken(fetchImpl = fetch) {
  try {
    const response = await fetchImpl(chrome.runtime.getURL(TOKEN_FILE), { cache: "no-store" });
    return response.ok ? (await response.text()).trim() : "";
  } catch {
    return "";
  }
}

export async function checkSelfReload({ fetchImpl = fetch, reload = () => chrome.runtime.reload() } = {}) {
  const token = await readReloadToken(fetchImpl);
  const stored = (await chrome.storage.session.get(BASELINE_KEY))[BASELINE_KEY];
  if (stored === undefined) {
    await chrome.storage.session.set({ [BASELINE_KEY]: token });
    // Proof for the outside writer that this token is now loaded.
    if (token) await chrome.storage.local.set({ [APPLIED_KEY]: { token, at: Date.now() } });
    return false;
  }
  if (token === stored) return false;
  reload();
  return true;
}

export function installSelfReload() {
  chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) checkSelfReload().catch(console.error);
  });
  checkSelfReload().catch(console.error);
}
