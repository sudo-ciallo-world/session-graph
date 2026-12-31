import { rainbow } from "./agent-mark.js";
import { pendingSource, SOURCE_LOGOS } from "./pending-source.js";

export function decoratePendingSource(element, row) {
  const source = pendingSource(row);
  element.classList.add("pending-source");
  element.dataset.pendingSource = source.key;
  element.dataset.sourceKind = source.sourceKind;
  element.dataset.agentKind = source.agentKind;
  element.style.setProperty("--pending-accent", source.color);
  return source;
}

export function sourceLogo(source) {
  if (!SOURCE_LOGOS[source.logo]) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14"); svg.setAttribute("height", "14");
  svg.setAttribute("class", "pending-source-logo");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", SOURCE_LOGOS[source.logo]);
  if (source.logo === "gemini") { svg.append(rainbow("gemini-rainbow")); path.style.fill = "url(#gemini-rainbow)"; }
  svg.append(path);
  return svg;
}
