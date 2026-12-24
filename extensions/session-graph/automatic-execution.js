// The background bridge may observe and close existing work. Starting new work is opt-in.
export const AUTOMATIC_AGENT_EXECUTION = false;

const existingWork = new Set([
  "/health", "/state", "/complete", "/herdr/state", "/herdr/control",
  "/herdr/sessions", "/herdr/changes", "/herdr/session", "/herdr/input",
  "/herdr/reply", "/herdr/reply/resolve", "/herdr/close"
]);

export function allowAgentRequest(path) {
  return existingWork.has(path) || AUTOMATIC_AGENT_EXECUTION;
}

export function allowAgentCommand(type) {
  return AUTOMATIC_AGENT_EXECUTION || !/^SG_(?:(?:TQ_|HERDR_|AGENT_|FF_)?(?:AUTO_)?(?:SUBMIT|DISPATCH|START_AGENT|RUN_AGENT)|TQ_HERDR_(?:SUBMIT|DISPATCH|START))/.test(type ?? "");
}
