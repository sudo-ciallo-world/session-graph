function equalValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && equalValue(left[key], right[key]));
}

// Preserve the serialized order on disk and array order in business data.
// Object insertion order alone must not trigger a multi-megabyte rewrite.
export function sameJsonContent(left, right) {
  if (left === right) return true;
  if (typeof left !== "string" || typeof right !== "string") return false;
  return equalValue(JSON.parse(left), JSON.parse(right));
}
