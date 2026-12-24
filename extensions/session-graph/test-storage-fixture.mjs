// Normalize older single-key stubs to Chrome's cloned multi-key/event contract.
export function upgradeStorageFixture(storage) {
  const get = storage.local.get.bind(storage.local);
  const set = storage.local.set.bind(storage.local);
  const listeners = new Set();
  storage.onChanged = {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
  };
  storage.local.get = async keys => {
    if (!Array.isArray(keys)) return structuredClone(await get(keys));
    const values = await Promise.all(keys.map(key => get(key)));
    return structuredClone(Object.assign({}, ...values));
  };
  storage.local.set = async values => {
    const previous = await storage.local.get(Object.keys(values));
    await set(structuredClone(values));
    const changes = Object.fromEntries(Object.entries(values)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(previous[key]))
      .map(([key, value]) => [key, { oldValue: previous[key], newValue: structuredClone(value) }]));
    if (Object.keys(changes).length) listeners.forEach(fn => fn(changes, "local"));
  };
}
