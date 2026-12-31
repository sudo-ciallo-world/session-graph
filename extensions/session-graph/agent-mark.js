// One look per local Agent, shared by the main panel and the side panel. Colours follow the Herdr sidebar:
// Claude Code orange, Codex blue, OMP purple, agy rainbow (user, 2026-12-24).
import { AGENT_SOURCES, SOURCE_LOGOS } from "./pending-source.js";

const NS = "http://www.w3.org/2000/svg";
const NAMES = { agy: "agy" };
const STROKES = {
  omp: "M4.5 7.5h15M9 7.5v10M15.5 7.5v7.2c0 1.9.9 2.8 2.7 2.8",
  agy: "M4 19c3.6 0 4.6-13.5 8-13.5S16.4 19 20 19",
};
const TERMINAL = "M5 7l4.5 5L5 17M12.5 17H19";

export const agentKindOf = value => {
  const key = String(value || "").replace(/^parked-/, "").toLowerCase();
  return Object.hasOwn(AGENT_SOURCES, key) ? key : "";
};
export const agentName = kind => NAMES[kind] || AGENT_SOURCES[kind]?.[0] || "Agent";

// The Google rainbow, for the agy wave and the Gemini star. It is drawn inside the svg that uses it.
export function rainbow(id) {
  const gradient = document.createElementNS(NS, "linearGradient");
  gradient.id = id;
  gradient.setAttribute("gradientUnits", "userSpaceOnUse");
  for (const [name, value] of [["x1", 3], ["y1", 0], ["x2", 21], ["y2", 0]]) gradient.setAttribute(name, value);
  for (const [offset, color] of [[0, "#4285f4"], [.35, "#a142f4"], [.6, "#ea4335"], [.8, "#f29900"], [1, "#34a853"]]) {
    const stop = document.createElementNS(NS, "stop");
    stop.setAttribute("offset", offset); stop.setAttribute("stop-color", color);
    gradient.append(stop);
  }
  return gradient;
}

export function agentMark(kind) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "agent-mark");
  const path = document.createElementNS(NS, "path");
  const logo = kind === "claude" ? SOURCE_LOGOS.claude : kind === "codex" ? SOURCE_LOGOS.openai : kind === "gemini" ? SOURCE_LOGOS.gemini : "";
  path.setAttribute("d", logo || STROKES[kind] || TERMINAL);
  path.setAttribute("class", logo ? "solid" : "line");
  if (kind === "agy") {
    svg.append(rainbow("agy-rainbow"));
    path.style.stroke = "url(#agy-rainbow)";
  } else if (kind === "gemini") {
    svg.append(rainbow("gemini-rainbow"));
    path.style.fill = "url(#gemini-rainbow)";
  }
  svg.append(path);
  return svg;
}
