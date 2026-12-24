(() => {
  if (globalThis.__sgCmMountLoaded) {
    return;
  }
  globalThis.__sgCmMountLoaded = true;

  if (
    globalThis.__CHATGPT_CM_PERF_FIX__ ||
    globalThis.__LCP_CM_MOUNT__
  ) {
    return;
  }

  const nodePrototype = Node.prototype;
  const appendDescriptor = Object.getOwnPropertyDescriptor(
    nodePrototype,
    "appendChild"
  );
  const nativeAppendChild = appendDescriptor?.value;
  if (typeof nativeAppendChild !== "function") {
    return;
  }

  const pendingMounts = [];
  const pendingNodes = new WeakSet();
  let flushing = false;
  let flushTimer = 0;

  function isUninitializedCodeMirrorRoot(parent, child) {
    if (flushing) {
      return false;
    }
    if (!(parent instanceof Element) || !(child instanceof Element)) {
      return false;
    }
    if (
      !parent.isConnected ||
      child.isConnected ||
      child.ownerDocument !== document
    ) {
      return false;
    }
    if (child.classList.contains("cm-editor")) {
      return false;
    }

    const announced = child.firstElementChild;
    const scroller = announced && announced.nextElementSibling;
    return (
      child.childElementCount === 2 &&
      !!announced &&
      announced.classList.contains("cm-announced") &&
      !!scroller &&
      scroller.classList.contains("cm-scroller") &&
      scroller.nextElementSibling === null
    );
  }

  function flushPendingMounts() {
    flushTimer = 0;
    if (pendingMounts.length === 0) {
      return;
    }

    const batch = pendingMounts.splice(0, pendingMounts.length);
    flushing = true;
    try {
      for (const { parent, child } of batch) {
        if (!parent.isConnected || child.isConnected || child.parentNode) {
          continue;
        }
        nativeAppendChild.call(parent, child);
      }
    } finally {
      flushing = false;
    }
  }

  function patchedAppendChild(child) {
    if (isUninitializedCodeMirrorRoot(this, child)) {
      if (!pendingNodes.has(child)) {
        pendingNodes.add(child);
        pendingMounts.push({ parent: this, child });
      }
      if (!flushTimer) {
        flushTimer = window.setTimeout(flushPendingMounts, 0);
      }
      return child;
    }
    return nativeAppendChild.call(this, child);
  }

  Object.defineProperty(patchedAppendChild, "name", {
    configurable: true,
    value: "appendChild"
  });

  Object.defineProperty(nodePrototype, "appendChild", {
    ...appendDescriptor,
    value: patchedAppendChild
  });
})();
