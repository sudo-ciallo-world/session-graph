// Keep one corpus scan in flight, even when writes invalidate its summaries.
export function singleFlight(read) {
  let pending = null;
  return () => {
    if (!pending) {
      const operation = Promise.resolve().then(read).finally(() => {
        if (pending === operation) pending = null;
      });
      pending = operation;
    }
    return pending;
  };
}

// Do not retain a storage result containing the entire conversation corpus.
export async function visitRecords(keys, read, visit) {
  for (const key of keys) {
    const values = await read(key);
    await visit(key, values[key]);
  }
}
