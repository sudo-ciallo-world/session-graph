export const CAPTURE_PREFIX = "ctg:capture-receipt:v1:";
export const CAPTURE_STATUS_PREFIX = "ctg:capture-import:v1:";
export const QUICK_DRAFT_KEY = "ctg:quick-capture-draft:v1";
export const CAPTURE_ALARM = "ctg-capture-recovery";
export const receiptKey = id => CAPTURE_PREFIX + id;
export const captureStatusKey = id => CAPTURE_STATUS_PREFIX + id;
export const newCaptureId = () => `capture-${Date.now().toString(36)}-${crypto.randomUUID()}`;
export async function readCaptureRecords(storage) {
  const keys = await storage.getKeys();
  return storage.get(keys.filter(key => key.startsWith(CAPTURE_PREFIX) || key.startsWith(CAPTURE_STATUS_PREFIX)));
}

export function captureReceipt(value) {
  if (!value?.id || typeof value.id !== "string" ||
      typeof value.text !== "string" || !value.text.trim()) throw Error("请输入要保存的内容");
  return { id: value.id, text: value.text, capturedAt: Number(value.capturedAt) || Date.now(),
    source: "raycast", entry: "quick", priority: "", executionRoute: "assist", version: 1 };
}

export async function getCaptureReceipt(storage, id) {
  return (await storage.get(receiptKey(id)))[receiptKey(id)] || null;
}

// Producer keys are immutable; consumer state uses separate keys. The receipt
// and submitted draft marker commit together before the surface closes.
export async function persistCaptureReceipt(storage, input) {
  const receipt = captureReceipt(input);
  const existing = await getCaptureReceipt(storage, receipt.id);
  if (existing) {
    if (existing.text !== receipt.text) throw Error("此收件 ID 已保存其他内容，请先确认已保存的原文");
    return existing;
  }
  try {
    await storage.set({ [receiptKey(receipt.id)]: receipt,
      [QUICK_DRAFT_KEY]: { ...receipt, submitted: true } });
  } catch (error) {
    const confirmed = await getCaptureReceipt(storage, receipt.id).catch(() => null);
    if (confirmed?.text === receipt.text) return confirmed;
    throw error;
  }
  return receipt;
}

export function pendingCaptureItems(stored, inbox = { items: [] }) {
  const imported = new Set((inbox.items || []).map(item => item.id));
  return Object.entries(stored).filter(([key]) => key.startsWith(CAPTURE_PREFIX))
    .map(([, receipt]) => {
      const status = stored[captureStatusKey(receipt.id)] || {};
      return { ...receipt, capturePending: true, captureState: status.state || "pending",
        captureError: status.error || "", backup: status.backup || null };
    }).filter(item => !imported.has(item.id) && !["imported", "cancelled"].includes(item.captureState));
}

export function overlayCaptureItems(inbox, stored) {
  return { ...inbox, items: [...pendingCaptureItems(stored, inbox), ...(inbox.items || []).map(item => {
    const backup = stored[captureStatusKey(item.id)]?.backup;
    return backup ? { ...item, captureBackup: backup } : item;
  })] };
}

export function createCaptureConsumer({ storage, importReceipt, backupReceipt, now = Date.now,
  updateStatus = async (id, update) => {
    const key = captureStatusKey(id);
    await storage.set({ [key]: update((await storage.get(key))[key] || {}) });
  } }) {
  let running = null, again = false;
  async function drain() {
    const stored = await readCaptureRecords(storage), backups = [];
    for (const [key, receipt] of Object.entries(stored)) {
      if (!key.startsWith(CAPTURE_PREFIX)) continue;
      const statusKey = captureStatusKey(receipt.id);
      let status = (await storage.get(statusKey))[statusKey] || {};
      if (status.state === "cancelled") continue;
      if (status.state !== "imported") {
        try {
          // The import lock rechecks tombstones, then commits Inbox and status.
          await importReceipt(receipt);
        } catch (error) {
          await updateStatus(receipt.id, current => ["imported", "cancelled"].includes(current.state) ? current :
            { ...current, state: "error", error: error.message, attemptedAt: now() });
          continue;
        }
      }
      status = (await storage.get(statusKey))[statusKey] || {};
      if (status.state !== "imported" || status.backup?.state === "done") continue;
      backups.push(receipt);
    }
    for (const receipt of backups) {
      if (!backupReceipt) break;
      try {
        const backup = await backupReceipt(receipt);
        await updateStatus(receipt.id, current => ({ ...current, backup }));
      } catch (error) {
        await updateStatus(receipt.id, current => ({ ...current, backup: {
          state: error.name === "NotAllowedError" ? "permission" : "error", error: error.message } }));
      }
    }
  }
  return {
    resume() {
      if (running) { again = true; return running; }
      running = (async () => {
        do { again = false; await drain(); } while (again);
      })().finally(() => { running = null; });
      return running;
    },
  };
}
