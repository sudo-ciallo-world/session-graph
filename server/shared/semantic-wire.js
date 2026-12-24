// IDs repeat across the catalog, tree and bindings. Alias only structured node
// references on the wire; original evidence text and message IDs stay intact.
export function incrementalWire(input) {
  const graph = input.local_graph;
  if (!graph?.nodes?.length) return { input, restore: patch => patch };
  const toWire = new Map(), fromWire = new Map();
  const occupied = new Set([...graph.nodes, ...(graph.closed_tasks || [])].map(n => n.id));
  let index = 0;
  for (const node of [...graph.nodes, ...(graph.closed_tasks || [])]) {
    if (!node.id || toWire.has(node.id)) continue;
    let alias;
    do { alias = `sgref_${index++}`; } while (occupied.has(alias));
    toWire.set(node.id, alias); fromWire.set(alias, node.id);
  }
  const mapFields = (object, fields, mapping) => {
    if (!object) return object;
    return Object.fromEntries(Object.entries(object).map(([key, value]) =>
      [key, fields.includes(key) && mapping.has(value) ? mapping.get(value) : value]));
  };
  const context = (object, mapping) => mapFields(object, Object.keys(object || {}), mapping);
  const wire = structuredClone(input);
  wire.local_graph.nodes = graph.nodes.map(n => mapFields(n, ["id", "parent_id"], toWire));
  if (graph.closed_tasks) wire.local_graph.closed_tasks =
    graph.closed_tasks.map(n => mapFields(n, ["id", "parent_id"], toWire));
  wire.local_graph.edges = (graph.edges || []).map(e => mapFields(e, ["from", "to"], toWire));
  for (const key of ["now", "binding"]) if (graph[key]) wire.local_graph[key] = context(graph[key], toWire);
  if (toWire.has(graph.focus_node_id)) wire.local_graph.focus_node_id = toWire.get(graph.focus_node_id);
  if (wire.conversation?.current_binding)
    wire.conversation.current_binding = context(wire.conversation.current_binding, toWire);
  if (toWire.has(wire.task_priority_task_id))
    wire.task_priority_task_id = toWire.get(wire.task_priority_task_id);
  for (const message of wire.new_messages || []) {
    if (message.previous_findings) message.previous_findings =
      message.previous_findings.map(f => mapFields(f, ["node_id", "parent_id"], toWire));
    if (message.existing_task_ids) message.existing_task_ids =
      message.existing_task_ids.map(id => toWire.get(id) || id);
  }
  wire.node_id_contract = "sgref_ IDs identify existing nodes for this request only. Reuse them exactly. Create new nodes with normal type-prefixed IDs, never new sgref_ IDs. Do not use node IDs as source_message_ids.";
  return {
    input: wire,
    restore(patch) {
      if (!patch || typeof patch !== "object") return patch;
      const result = structuredClone(patch);
      for (const key of ["add_nodes", "update_nodes"])
        if (result[key]) result[key] = result[key].map(n => mapFields(n, ["id", "parent_id"], fromWire));
      if (result.add_edges) result.add_edges = result.add_edges.map(e => mapFields(e, ["from", "to"], fromWire));
      for (const key of ["now", "conversation_binding"])
        if (result[key]) result[key] = context(result[key], fromWire);
      if (fromWire.has(result.active_node)) result.active_node = fromWire.get(result.active_node);
      if (result.task_priority && typeof result.task_priority === "object")
        result.task_priority = mapFields(result.task_priority, ["id"], fromWire);
      return result;
    },
  };
}
