// Lives inside the canvas column, so it can never cover the left or right rail.
export function installGraphLegend() {
  const legend = document.createElement("details");
  legend.className = "graph-legend";
  legend.setAttribute("aria-label", "颜色图例");
  // Starts folded: the tags on the cards already say what they mean.
  legend.open = false;
  const heading = document.createElement("summary");
  heading.textContent = "图例";
  heading.title = "卡片颜色和标记代表什么";
  legend.append(heading);
  const group = (title, entries, render) => {
    const section = document.createElement("div");
    section.className = "legend-group";
    const label = document.createElement("strong"); label.textContent = title; section.append(label);
    for (const entry of entries) section.append(render(...entry));
    legend.append(section);
    return section;
  };
  const swatchItem = (className, text, decorate = () => {}) => {
    const item = document.createElement("span");
    item.className = "legend-item";
    const swatch = document.createElement("i");
    swatch.className = className;
    decorate(swatch);
    item.append(swatch, document.createTextNode(text));
    return item;
  };
  group("优先级（卡片左上角标签）", [["extreme", "极高"], ["high", "高"], ["medium", "中"], ["low", "低"]],
    (tier, text) => {
      const card = document.createElement("span"), tag = document.createElement("span");
      card.className = "mind-node-legend"; card.dataset.priority = tier;
      tag.className = "tier-tag"; tag.textContent = text;
      card.append(tag);
      return card;
    });
  // Source chips are shown as real chips with their own text, exactly as on a card.
  group("开着的来源", [["web", "GPT 网页"], ["web", "Claude 网页"], ["web", "Gemini 网页"], ["claude", "Claude Code"], ["codex", "Codex"],
    ["omp", "OMP"], ["pi", "Pi"]],
    (kind, text) => {
      const chip = document.createElement("span");
      chip.className = "source-chip";
      chip.dataset.source = kind === "web" ? "web" : "agent";
      if (kind !== "web") chip.dataset.agent = kind;
      chip.textContent = text;
      return chip;
    });
  group("状态", [["current", "正在推进"], ["waiting", "等待中"], ["accepted", "已验收"]],
    (status, text) => swatchItem(`legend-state ${status}`, text));
  // 11-20: the two kinds of lines.
  group("连线", [["parent", "上下级（空心圈=上级，实心点=下级）"], ["dependency", "前置：先做 → 后做"]],
    (kind, text) => swatchItem(`legend-line ${kind}`, text))
    .append(Object.assign(document.createElement("span"), { className: "legend-hint",
      textContent: "鼠标停在卡片上：只亮它的线，相关卡片标出上级 / 下级 / 先做 / 后做" }));
  (document.querySelector(".canvas-column") || document.body).append(legend);
}
