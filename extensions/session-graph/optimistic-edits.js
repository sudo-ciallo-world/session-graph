import { patchUserNode } from "./graph-core.js";
import { assertEditorBase, editorSnapshot } from "./editor-contract.js";

export function createOptimisticEdits({ state, render, request, toast }) {
  const pending = new Map(), drafts = new Map();
  const form = id => globalThis.document?.querySelector(`form[data-editor-node-id="${id}"]`);
  const status = (id, message, kind) => form(id)?.sgSetStatus?.(message, kind);
  function finish(id, entry) {
    if (entry.done) return { ok: true };
    entry.done = true; pending.delete(id); drafts.delete(id);
    try { state.graph = patchUserNode(state.graph, id, entry.patch); } catch { /* A newer source deletion wins. */ }
    state.editingNodeId = null; state.editOriginal = null;
    render(); toast("USER 修改已保存，AI 不会覆盖");
    return { ok: true };
  }
  return {
    draft: id => drafts.get(id),
    discard: id => drafts.delete(id),
    busy: id => pending.has(id),
    overlay: graph => graph,
    async save(id, patch, draft, original) {
      let entry = pending.get(id);
      if (entry?.saving) return { pending: true };
      drafts.set(id, draft);
      try {
        if (entry) {
          const result = await request("SG_GET_EDIT_RESULT", { mutationId: entry.mutationId, nodeId: id });
          if (result.committed) return finish(id, entry);
        } else {
          const base = original || editorSnapshot(state.graph, state.graph.nodes[id]);
          const expectedFields = Object.fromEntries(Object.keys(patch).map(key => [key, base[key]]));
          assertEditorBase(state.graph, id, expectedFields);
          patchUserNode(structuredClone(state.graph), id, patch);
          entry = { patch, expectedFields, mutationId: crypto.randomUUID(), saving: false };
          pending.set(id, entry);
        }
      } catch (error) {
        status(id, error.message, entry ? "unknown" : "error"); toast(error.message, true); return { error };
      }
      entry.saving = true;
      status(id, "正在保存…", "pending");
      try {
        await request("SG_PATCH_NODE", { nodeId: id, patch: entry.patch,
          mutationId: entry.mutationId, expectedFields: entry.expectedFields });
        return finish(id, entry);
      } catch (error) {
        const unknown = error.code === "SG_REQUEST_TIMEOUT" || /disconnect|port closed|message port|context invalidated/i.test(error.message);
        if (unknown) {
          status(id, "保存结果待确认；再次保存会先核对同一请求。", "unknown");
          error.pendingResponse?.then(() => finish(id, entry)).catch(failure => {
            if (entry.done) return;
            pending.delete(id); status(id, `保存失败：${failure.message}。草稿已保留。`);
          });
        } else {
          pending.delete(id); status(id, `保存失败：${error.message}。草稿已保留。`);
        }
        toast(error.message, true);
        return { pending: unknown, error };
      } finally { entry.saving = false; }
    },
  };
}
