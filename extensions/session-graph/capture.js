// Full capture retains its explicit route/priority and Task-node response.
const params = new URLSearchParams(location.search);
if (params.get("mode") === "full") {
  document.documentElement.dataset.captureMode = "full";
  await import("./capture-full.js");
} else {
  document.documentElement.dataset.captureMode = "quick";
  await import("./capture-quick.js");
}
