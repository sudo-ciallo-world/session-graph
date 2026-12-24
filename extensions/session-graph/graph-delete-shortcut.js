// Capture deletion before card details stop bubbling, but never edit text.
export function rememberDelete(stack, undo) {
  if (!undo) return;
  stack.push(undo);
  if (stack.length > 30) stack.splice(0, stack.length - 30);
}

export function handleDeleteShortcut(event, { blocked = false, selected = false, remove, undo }) {
  const target = event.target;
  if (blocked || event.isComposing || event.altKey ||
      target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], dialog, [role='dialog']")) return false;
  const revert = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z";
  const deleting = !event.ctrlKey && !event.metaKey && ["Delete", "Backspace"].includes(event.key);
  if (!revert && !(deleting && selected)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) (revert ? undo : remove)();
  return true;
}
