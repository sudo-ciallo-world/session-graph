// Reconstruct only this turn's pre-change bridge in memory for regression triage.
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.endsWith("/focusflow-bridge.js")) return result;
  let source = String(result.source).replace(/\r\n/g, "\n");
  if (!source.includes("createCoalescedRefresh")) return result;
  source = source.replace('import { createCoalescedRefresh } from "./coalesced-refresh.js";\n', "");
  const start = source.indexOf("  const refreshSync = createCoalescedRefresh");
  const end = source.indexOf("  const load = async", start);
  if (start < 0 || end < start) throw Error("Baseline reconstruction no longer matches");
  source = source.slice(0, start) + source.slice(end);
  source = source.replaceAll("refreshSync().catch", "serialized(sync).catch")
    .replaceAll("      invalidateBalance();\n", "");
  source = source.replace(
    /    if \(message\.type === "SG_FF_REWARD_BALANCE"\) \{[\s\S]*?\n    \}/,
    '    if (message.type === "SG_FF_REWARD_BALANCE") return { ledger: await syncRewardBank(cfg) };'
  );
  const invalidation = source.indexOf('    if (area === "local" && [...REWARD_STORAGE_KEYS');
  const evidence = source.indexOf('    if (area === "local" && Object.keys(changes)', invalidation);
  if (invalidation < 0 || evidence < invalidation) throw Error("Baseline invalidation boundary changed");
  source = source.slice(0, invalidation) + source.slice(evidence);
  if (source.includes("balanceGeneration") || source.includes("invalidateBalance")) {
    throw Error("Baseline still contains this turn's cache");
  }
  return { ...result, source };
}
