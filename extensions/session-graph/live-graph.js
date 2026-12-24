import { effectiveParentId, effectiveType, openConversationNodeIds } from "./graph-core.js";
import { waitingPresentation } from "./task-presentation.js";

const KEPT_TYPES = new Set(["Goal", "Project", "Task"]);

// The everyday view only needs open chats, active agents, Inbox, waiting work
// and the task skeleton. Reasoning cards from closed chats are ~90% of a large
// graph; dropping them before render keeps each refresh cheap. The page never
// writes the graph back, so the background copy stays complete.
export function liveGraph(graph, { keepIds = [] } = {}) {
  const nodes = graph?.nodes;
  if (!nodes) return graph;
  // With includeAccepted the open set already carries every Inbox branch.
  const keep = new Set(openConversationNodeIds(graph, { includeAccepted: true }));
  const children = new Map();
  for (const node of Object.values(nodes)) {
    if (KEPT_TYPES.has(effectiveType(node))) keep.add(node.id);
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node.id);
  }
  const roots = [...waitingPresentation(graph).roots, graph.view?.userFocusNodeId,
    graph.now?.activeTaskId, ...keepIds];
  const stack = roots.filter(id => nodes[id]), visited = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id); keep.add(id);
    stack.push(...(children.get(id) || []));
  }
  for (const id of [...keep]) {
    let node = nodes[effectiveParentId(nodes[id])];
    while (node && !keep.has(node.id)) { keep.add(node.id); node = nodes[effectiveParentId(node)]; }
  }
  if (keep.size >= Object.keys(nodes).length) return graph;
  const liveNodes = {};
  for (const id of keep) if (nodes[id]) liveNodes[id] = nodes[id];
  const edges = {};
  for (const [id, edge] of Object.entries(graph.edges || {})) {
    if (liveNodes[edge.from] && liveNodes[edge.to]) edges[id] = edge;
  }
  return { ...graph, nodes: liveNodes, edges };
}
