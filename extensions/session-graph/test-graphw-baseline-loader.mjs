import { readFile } from "node:fs/promises";
export async function load(url, context, nextLoad) {
  if (url.endsWith(".js")) {
    try {
      return { format: "module", source: await readFile(new URL(url + ".before-graphw-20261109"), "utf8"),
        shortCircuit: true };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return nextLoad(url, context);
}
