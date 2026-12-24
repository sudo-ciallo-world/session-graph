// 前置任务排在等它的任务前面；其余保持传入的顺序。dependencies: Map(任务 id → 前置任务 id 集合)。
export function prerequisitesFirst(nodes, dependencies) {
  if (!dependencies?.size || nodes.length < 2) return nodes;
  const here = new Map(nodes.map(node => [node.id, node])), placed = new Set(), result = [];
  const place = node => {
    if (placed.has(node.id)) return;
    placed.add(node.id);   // 先占位，成环时不会死循环
    for (const id of dependencies.get(node.id) || []) if (here.has(id)) place(here.get(id));
    result.push(node);
  };
  for (const node of nodes) place(node);
  return result;
}
