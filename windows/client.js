import { coreClient as transport } from "./transport.js";
import instance from "./instance.js";
export { coreOutbox, subscribeCore } from "./transport.js";

// The standalone token can only be used with this server. Don't put it in
// the legacy shared storage slot also used for other products.
export function coreClient() {
  return transport({
    url: instance.url,
    storage: {
      async get(key) {
        return key === "ctg:taskquay:v1" ? { [key]: { token: instance.token } } : chrome.storage.local.get(key);
      },
    },
    fetcher: (url, options) => fetch(url, { ...options, redirect: "error", credentials: "omit" }),
  });
}
