// Queue work before reading the graph. Waiting jobs then use a fresh snapshot
// and cannot consume an HTTP deadline or flood the storage write queue.
export function createSemanticWorkQueue(limit = 2) {
  const jobs = new Map();
  const pending = [];
  let active = 0;
  function drain() {
    while (active < limit && pending.length) {
      const job = pending.shift();
      active++;
      Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
        active--;
        jobs.delete(job.key);
        drain();
      });
    }
  }
  return {
    run(key, run) {
      if (jobs.has(key)) return jobs.get(key).promise;
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      const job = { key, run, promise, resolve, reject };
      jobs.set(key, job);
      pending.push(job);
      drain();
      return promise;
    },
  };
}

export const SETTLED_SUMMARY_CHARS = 160;

// Inbox integration needs a task catalog, not every historical conclusion.
// Keep the current entries' branches and all selected nodes' ancestors.
// catalog:false sends the branches alone (a conversation already bound to a
// Task). Catalog entries outside the branches carry titles only: the whole
// catalog with summaries was ~60k tokens on every fast-pass call.
export function inboxContextNodes(nodes, taskIds, branchLimit = 160, { catalog = true, catalogSummary = 0 } = {}) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map();
  const selected = new Set();
  for (const node of nodes) {
    if (catalog && (node.type === "Task" || node.type === "Project")) selected.add(node.id);
    if (!children.has(node.parent_id)) children.set(node.parent_id, []);
    children.get(node.parent_id).push(node.id);
  }
  const branches = new Set(taskIds.filter(id => byId.has(id)));
  const pending = [...branches];
  for (let i = 0; i < pending.length && branches.size < branchLimit; i++) {
    for (const id of children.get(pending[i]) || []) {
      if (branches.has(id)) continue;
      branches.add(id);
      pending.push(id);
      if (branches.size >= branchLimit) break;
    }
  }
  for (const id of branches) selected.add(id);
  for (const id of [...selected]) {
    let parent = byId.get(id)?.parent_id;
    while (parent && byId.has(parent) && !selected.has(parent)) {
      selected.add(parent);
      parent = byId.get(parent).parent_id;
    }
  }
  // Resolved/accepted nodes in the branch are background: a title and a
  // one-line summary are enough to reuse them instead of re-adding them.
  const brief = (node, length) => ({
    id: node.id, type: node.type, title: node.title, status: node.status,
    parent_id: node.parent_id, ...(node.accepted ? { accepted: true } : {}),
    summary: String(node.summary || "").slice(0, length),
  });
  const settled = node => node.status === "resolved" || node.accepted;
  const result = nodes.filter(node => selected.has(node.id)).map(node =>
    !branches.has(node.id) ? brief(node, catalogSummary)
      : settled(node) ? brief(node, SETTLED_SUMMARY_CHARS)
        : { ...node, summary: String(node.summary || "").slice(0, 768), resume: null });
  // Not serialized; lets contextEdges keep only edges that touch open work.
  const open = new Set(result.filter(node => branches.has(node.id) && !settled(node)).map(node => node.id));
  Object.defineProperty(result, "branchIds", { value: open });
  return result;
}

// Edges only matter around the open part of the branch; links among catalog
// or settled nodes are reorganization's job and were most of the edge payload.
export function contextEdges(edges, nodes) {
  const branch = nodes.branchIds || new Set(nodes.map(node => node.id));
  const ids = new Set(nodes.map(node => node.id));
  return edges.filter(edge => ids.has(edge.from) && ids.has(edge.to) &&
    (branch.has(edge.from) || branch.has(edge.to)));
}

export const SEMANTIC_INPUT_MAX_BYTES = 768 * 1024;

export function boundSemanticInput(input, maxBytes = SEMANTIC_INPUT_MAX_BYTES) {
  if (!input.local_graph) return input;
  for (const summaryLength of [768, 256, 64, 0]) {
    const nodes = input.local_graph.nodes.map(node => ({
      ...node,
      title: String(node.title || "").slice(0, 160),
      summary: String(node.summary || "").slice(0, summaryLength),
      resume: null,
    }));
    const ids = new Set(nodes.map(node => node.id));
    const bounded = {
      ...input,
      local_graph: {
        ...input.local_graph, nodes,
        edges: input.local_graph.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)),
        ...Object.fromEntries(["now", "binding"].filter(key => input.local_graph[key]).map(key =>
          [key, Object.fromEntries(Object.entries(input.local_graph[key]).map(([slot, id]) =>
            [slot, ids.has(id) ? id : null]))])),
      },
      context_note: input.local_graph.scope === "task_branch"
        ? "local_graph holds only the Task this conversation is bound to, with its ancestors; other Tasks are omitted, not missing. File new content under this Task unless it clearly starts unrelated work. Preserve existing Task identities and manual structure."
        : "Descriptions are abbreviated. Reuse the supplied active Task catalog across conversations and Agents; do not recreate omitted branches. Preserve existing Task identities and manual structure.",
    };
    if (bounded.conversation?.current_binding) bounded.conversation = {
      ...bounded.conversation, current_binding: bounded.local_graph.binding,
    };
    if (new TextEncoder().encode(JSON.stringify(bounded)).byteLength <= maxBytes) return bounded;
  }
  throw Object.assign(new Error("本批整理内容超过大小上限，未发送请求；原文与任务结构已保留，请分批整理。"), {
    code: "MODEL_INPUT_TOO_LARGE", retryable: false,
  });
}
