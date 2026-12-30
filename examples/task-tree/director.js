// Plays the opening on the real task tree page, then hands the page over. The dimming, the captions and the pointer are
// demo effects. Every card, line, button and message underneath is the extension's own code reacting to its own events.
import { commit, modelUpdate } from "/demo/core.js";
import { CARDS, CHATS, STRAY_RENAMED, TIERS, addTier, card, linkChat } from "/demo/data.js";
import { english, missing } from "/demo/labels.js";
import { pendingSource } from "/pending-source.js";
import { sourceLogo } from "/pending-source-ui.js";

const zh = window.SG_LANG === "zh", scene = window.SG_SCENE, say = (en, cn) => zh ? cn : en;
if (!zh) english();
window.__untranslated = missing;
if (new URLSearchParams(location.search).has("clip")) document.body.classList.add("demo-clip");
const title = document.querySelector(".brand h1");
title.textContent = "Session Graph"; document.title = "Session Graph";

const $ = selector => document.querySelector(selector);
const el = (tag, className, html = "") => Object.assign(document.createElement(tag), { className, innerHTML: html });
const sleep = ms => new Promise(done => setTimeout(done, ms));
const until = async (test, limit = 8000) => { for (let waited = 0; waited < limit; waited += 40) { const hit = test(); if (hit) return hit; await sleep(40); } throw Error(`demo: waited too long for ${test}`); };
const node = id => $(`.mind-node[data-node-id="${id}"]`);
const middle = (target, x = .5, y = .5) => { const r = target.getBoundingClientRect(); return [r.left + r.width * x, r.top + r.height * y]; };
const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

// Caption
const line = document.body.appendChild(el("div", "demo-line"));
async function caption(html) {
  if (Number(line.style.opacity)) await line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: "forwards" }).finished;
  line.innerHTML = html; line.style.opacity = html ? 1 : 0;
  if (html) line.animate([{ opacity: 0, transform: "translate(-50%, 10px)" }, { opacity: 1, transform: "translate(-50%, 0)" }], { duration: 260, easing: "ease-out", fill: "forwards" });
}
// Everything except the listed cards steps back
const dim = document.head.appendChild(el("style", ""));
dim.textContent = "";
function spotlight(...ids) {
  if (!ids.length) { dim.textContent = ".mind-node, #relation-layer { transition: opacity .35s; }"; return; }
  const lit = ids.map(id => `[data-node-id="${id}"]`).join(",");
  dim.textContent = `.mind-node, #relation-layer { transition: opacity .35s, box-shadow .35s; } .mind-node:not(:is(${lit})), .fold-siblings { opacity: .26 !important; } #relation-layer { opacity: .3; }
    .mind-node:is(${lit}) { box-shadow: 0 0 0 4px #1f8a63, 0 0 0 11px rgb(31 138 99 / .2), 0 18px 44px rgb(23 53 42 / .26) !important; }`;
}

// Pointer. It sends the same events a mouse does.
const pointer = document.body.appendChild(el("div", "demo-cursor", '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M5 2.5v17.2l4.5-4.3 2.9 6.5 3-1.3-2.9-6.4h6.3z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'));
let at = [innerWidth * .82, innerHeight * .9], held = null;
const place = () => { pointer.style.transform = `translate(${at[0] - 6}px, ${at[1] - 3}px)`; };
const fire = (type, target, buttons = 0) => target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, buttons, clientX: at[0], clientY: at[1], pointerId: 7, isPrimary: true, pointerType: "mouse" }));
const under = () => document.elementFromPoint(...at) || document.body;
function glide([x, y], ms = 520) {
  const from = [...at], start = performance.now(); pointer.style.opacity = 1;
  return new Promise(done => { const step = () => {
    const t = Math.min(1, (performance.now() - start) / ms), k = ease(t);
    at = [from[0] + (x - from[0]) * k, from[1] + (y - from[1]) * k]; place();
    if (held) { fire("pointermove", window.document.body, 1); fire("mousemove", document.body, 1); }
    t < 1 ? requestAnimationFrame(step) : done();
  }; requestAnimationFrame(step); });
}
function ripple() {
  const ring = document.body.appendChild(el("div", "demo-ripple")); ring.style.left = `${at[0]}px`; ring.style.top = `${at[1]}px`;
  ring.animate([{ transform: "scale(.3)", opacity: 1 }, { transform: "scale(1.2)", opacity: 0 }], { duration: 420, easing: "ease-out" }).finished.then(() => ring.remove());
}
const press = () => { const target = under(); fire("pointerdown", target, 1); fire("mousedown", target, 1); return target; };
const release = () => { const target = under(); fire("pointerup", target); fire("mouseup", target); return target; };
async function click(target, ms) { await glide(middle(target), ms); await sleep(90); ripple(); const hit = press(); await sleep(70); release(); fire("click", hit); }
const leave = () => pointer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240 }).finished.then(() => { pointer.style.opacity = 0; });

// The page's own "centre this card", with its own glide
function center(id) { const camera = $("#camera"); camera.classList.add("gliding"); dispatchEvent(new CustomEvent("sg-find-center", { detail: { nodeId: id } })); setTimeout(() => camera.classList.remove("gliding"), 300); }
const openCard = async (id, child) => { fire("click", (await until(() => node(id))).querySelector(".collapse-node")); await until(() => node(child)); };

async function opening() {
  const stage = document.body.appendChild(el("div", "demo-chats")), top = 66, room = innerHeight - top - 96, columns = innerWidth < 700 ? 2 : 4, rows = Math.ceil(CHATS.length / columns);
  const wobble = [[-8, 6, -3], [10, -4, 2], [-4, 14, -1.5], [8, 2, 3], [14, 2, 2.5], [-10, 10, -2], [6, -6, 1.5], [-12, 8, -3], [-6, 2, 1.5], [12, 8, -2.5], [-2, -4, 2], [6, 6, -1]];
  const chats = CHATS.map(([id, site, name, reply, task], i) => {
    const source = pendingSource({ sourceKind: site === "Claude" ? "claude_web" : "gpt_web" }), box = stage.appendChild(el("article", "demo-chat", `<header><span></span>${site}<i></i></header><b></b><p></p>`));
    box.style.setProperty("--brand", site === "Claude" ? "#a27c1d" : source.color);
    box.querySelector("header span").replaceWith(sourceLogo(source)); box.querySelector("b").textContent = name; box.querySelector("p").textContent = reply;
    const wide = innerWidth / columns, tall = room / rows, [dx, dy, turn] = wobble[i];
    const x = (i % columns + .5) * wide - 112 + dx, y = top + (Math.floor(i / columns) + .5) * tall - 46 + dy;
    box.style.transform = `translate(${x}px, ${y}px) rotate(${turn}deg)`;
    return { id, task, box, x, y, turn };
  });
  await sleep(150);
  caption(say("12 AI chats. Which one was next?", "12 个 AI 聊天，刚才该做哪个？"));
  chats.forEach(({ box, x, y, turn }, i) => {
    box.animate([{ opacity: 0, transform: `translate(${x}px, ${y + 26}px) rotate(${turn}deg) scale(.86)` }, { opacity: 1, transform: `translate(${x}px, ${y}px) rotate(${turn}deg)` }], { duration: 300, delay: i * 45, easing: "cubic-bezier(.2,.8,.3,1.2)", fill: "both" });
  });
  await sleep(2300);

  // The first three chats become the three tasks, the other nine join them. Every landing is one change row, the same kind
  // the local service sends after it has read a reply.
  caption(say("Session Graph sorts them into one tree.", "Session Graph 把它们理成一棵树"));
  const land = async ({ id, box, x, y, turn }, [tx, ty], after) => {
    await box.animate([{ opacity: 1, transform: `translate(${x}px, ${y}px) rotate(${turn}deg) scale(1)` }, { opacity: 1, offset: .75, transform: `translate(${tx - 112 + (x - tx + 112) * .08}px, ${ty - 46 + (y - ty + 46) * .08}px) rotate(0deg) scale(.5)` }, { opacity: 0, transform: `translate(${tx - 112}px, ${ty - 46}px) scale(.25)` }], { duration: 560, easing: "cubic-bezier(.5,0,.2,1)", fill: "both" }).finished;
    after?.();
  };
  const first = chats.slice(0, 3), rest = chats.slice(3), side = Math.min(300, innerWidth * .3);
  await Promise.all(first.map((chat, i) => land(chat, [innerWidth / 2 + [-side, 0, side][i], innerHeight * .6])));
  commit(g => {
    for (const c of CARDS) g.nodes[c[0]] = card(c[0]);
    for (const { task } of first) addTier(g, task);
    for (const { id } of first) linkChat(g, id);
  });
  await openCard("proj", "task-post"); await sleep(320);
  await Promise.all(rest.map(async (chat, i) => {
    await sleep(i * 150);
    await land(chat, middle(node(chat.task), .3, .8), () => commit(g => linkChat(g, chat.id)));
  }));
  stage.remove();
  await sleep(500);

  // One card stays lit.
  await click(node("task-login").querySelector(".collapse-node"), 560);
  await until(() => node("next-retest")); await sleep(420);
  spotlight("next-retest"); leave();
  caption(say("12 chats. <em>One next step.</em>", "12 个聊天，<em>只看这一步。</em>"));
  await sleep(2100);
  await click(node("next-retest"), 480); await sleep(480);
  await click(await until(() => node("next-retest")?.querySelector(".accept-node")), 420);
  await sleep(620);
  spotlight("next-tests"); leave(); center("next-tests");
  caption(say("Done. <em>Then the next one.</em>", "做完了，<em>接着是下一步。</em>"));
  await sleep(2100);
}

async function drag() {
  const model = document.body.appendChild(el("div", "demo-model"));
  await openCard("proj", "task-colour"); await sleep(400); fire("click", node("task-colour").querySelector(".node-title")); await sleep(250);
  caption(say("Wrong place? Drag it.", "放错了？自己拖过去。"));
  await sleep(900);
  await glide(middle(node("task-colour").querySelector(".node-title"), .3, .5), 620); await sleep(160);
  held = press(); await sleep(120);
  await glide(middle(node("task-chart"), .5, .4), 1150); await sleep(620);
  release(); held = null;
  await until(() => !node("task-colour")); await sleep(900);
  await click(node("task-chart").querySelector(".collapse-node"), 420);
  const moved = await until(() => node("task-colour")); await sleep(500); leave();
  caption(say("Then the AI updates the tree.", "接着，AI 又来整理这棵树"));
  const x = moved.getBoundingClientRect().right - 226, y = moved.getBoundingClientRect().bottom;
  model.innerHTML = `<strong>${say("AI update", "AI 更新")}</strong><span class="yes">${say("Rename the card", "改标题")}</span><span class="no">${say("Move it back", "挪回原处")}</span>`;
  model.animate([{ opacity: 0, transform: `translate(${x}px, ${y + 90}px)` }, { opacity: 1, transform: `translate(${x}px, ${y + 22}px)` }], { duration: 420, easing: "ease-out", fill: "forwards" });
  await sleep(1250);
  // A real model update: a new title and a request to go back to the old place.
  modelUpdate({ update_nodes: [{ id: "task-colour", title: STRAY_RENAMED, parent_id: "proj", order: 0 }] });
  await sleep(260);
  const [yes, no] = model.querySelectorAll("span");
  yes.dataset.kept = say("accepted", "已接受"); await sleep(420); no.dataset.kept = say("refused", "不接受");
  spotlight("task-colour");
  caption(say("New title, yes. <em>Your move stays.</em>", "标题可以改，<em>你拖的位置不动。</em>"));
  await sleep(2700);
}

let help, helpTimer;
const invite = say("Your turn: open a card, drag it, double-click it.", "换你试：点开一张、拖一张，再双击看看。");
function handOver() {
  help = document.body.appendChild(el("div", "demo-help", `<span></span><button type="button">${say("Replay", "重播")}</button>`));
  help.firstChild.textContent = invite;
  help.querySelector("button").onclick = () => { const url = new URL(location.href); url.searchParams.set("scene", "opening"); location.href = url; };
}
function note(text) { if (!help) return; help.firstChild.textContent = text; clearTimeout(helpTimer); helpTimer = setTimeout(() => { help.firstChild.textContent = invite; }, 3500); }
// These need the real extension, so they only say what they would do.
addEventListener("dblclick", event => {
  if (!event.isTrusted || !event.target.closest?.(".mind-node") || event.target.closest("button, a")) return;
  event.preventDefault(); event.stopImmediatePropagation();
  note(say("In the extension this opens the chat and scrolls to the exact reply.", "在扩展里，双击会打开原来的聊天，滚到对应的那条回复。"));
}, true);
addEventListener("click", event => {
  if (!event.isTrusted) return;
  const chip = event.target.closest?.("a.source-chip"), button = event.target.closest?.(".node-actions button");
  const text = chip ? say("In the extension this opens the chat the card came from.", "在扩展里，点这里会打开这张卡来自的聊天。")
    : button && ["Split", "拆解"].includes(button.textContent.trim()) ? say("Splitting a task asks your model, so it is off in this demo.", "拆解要调用你的模型，演示里没有接。") : "";
  if (text) { event.preventDefault(); event.stopImmediatePropagation(); note(text); }
}, true);

await until(() => scene === "opening" ? document.querySelector("#graph-layer") && !document.body.classList.contains("loading") : node("proj"));
window.__scene = "playing";
let skipped = false;
if (scene !== "free") {
  const skip = event => { if (event.isTrusted && !skipped) { skipped = true; const url = new URL(location.href); url.searchParams.set("scene", "free"); location.href = url; } };
  addEventListener("pointerdown", skip, true);
  await (scene === "drag" ? drag() : opening());
  removeEventListener("pointerdown", skip, true);
}
window.__scene = "done";
if (!new URLSearchParams(location.search).has("clip")) { caption(""); spotlight(); if (scene === "free") await openCard("proj", "task-post"); handOver(); }
