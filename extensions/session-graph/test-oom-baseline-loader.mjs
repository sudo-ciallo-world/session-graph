import { readFile } from "node:fs/promises";
export async function load(url, context, nextLoad) {
  if (url.endsWith(".js")) {
    try {
      const source = await readFile(new URL(url + ".before-oom2-20261109"), "utf8");
      return { format: "module", source, shortCircuit: true };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return nextLoad(url, context);
}
