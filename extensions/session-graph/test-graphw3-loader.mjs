import { readFile, access } from "node:fs/promises";
export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".js")) {
    const backup = new URL(url + ".before-graphw3-20261109");
    try {
      await access(backup);
      return { format: "module", source: await readFile(backup, "utf8"), shortCircuit: true };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return nextLoad(url, context);
}
