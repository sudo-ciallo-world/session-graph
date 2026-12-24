// Keep connected subtrees in place; appending every child would invalidate the
// layout and reset open controls even when the resulting order is unchanged.
export function reconcileChildren(parent, children) {
  let changed = false;
  let cursor = parent.firstChild;
  for (const child of children) {
    if (child === cursor) cursor = cursor.nextSibling;
    else { parent.insertBefore(child, cursor); changed = true; }
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    changed = true;
    cursor = next;
  }
  return changed;
}

export function intersectsViewport(box, view) {
  return box.left <= view.right && box.left + box.width >= view.left &&
    box.top <= view.bottom && box.top + box.height >= view.top;
}
