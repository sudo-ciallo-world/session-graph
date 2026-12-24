import { selectedWorkId, TASKQUAY_KEY } from "./taskquay-core.js";
import { agentQueueRows } from "./agent-queue.js";
import { nodeFocusTarget, sessionFocusTarget } from "./agent-focus.js";
import { createAgentFocusButton } from "./agent-focus-ui.js";

export function installHerdrPanel(getState, container, { queueOnly = false } = {}) {
  if (!container) return;
  if (!document.querySelector('link[href$="taskquay-panel.css"]')) {
    const style=document.createElement("link");style.rel="stylesheet";style.href=chrome.runtime.getURL("taskquay-panel.css");document.head.append(style);
  }
  const make=(tag,text="")=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const queueTrigger=make("button","执行队列");queueTrigger.type="button";queueTrigger.className="toolbar-button";container.append(queueTrigger);
  const sessionsTrigger=make("button","Agent 会话");sessionsTrigger.type="button";sessionsTrigger.className="toolbar-button";sessionsTrigger.id="agent-sessions-button";
  sessionsTrigger.onclick=()=>chrome.tabs.create({url:chrome.runtime.getURL("agent-session.html"),active:false});
  container.append(sessionsTrigger);
  const panel=make("section");panel.className="tq-panel herdr-panel";panel.hidden=true;
  panel.setAttribute("aria-label","Vikunja 执行队列");document.body.append(panel);
  let pinned="",busy=false,notice="",data={},generation=0,queueView=false,refreshing=false,queueRevision=0;
  let focusNotice = "";
  const labels={intent:"正在提交",queued:"排队中",paused:"已暂停 · 不会开始",running:"正在执行",waiting_input:"等你回答",
    completed:"已完成 · 待验收",cancelled:"已取消",accepted:"已验收 · 会话已关闭",closed:"会话已关闭 · 待核对",
    needs_review:"待核对",failed:"执行失败",unknown:"状态待核对",blocked:"执行受阻",dormant:"已休眠",
    manual_completed:"你已自己完成"};
  const button=(text,fn)=>{const n=make("button",text);n.type="button";n.disabled=busy;n.onclick=fn;return n;};
  async function request(type,payload={}) {
    const result=await chrome.runtime.sendMessage({type,...payload});
    if(!result?.ok)throw new Error(result?.error || "TaskQuay 未响应");
    return result;
  }
  async function perform(fn){
    if(busy)return;
    const version=generation;
    busy=true;notice="";render();
    try{await fn(version);}catch(error){if(version===generation)notice=error.message;}
    finally{if(version===generation){busy=false;render();}}
  }
  async function refreshQueue() {
    if (refreshing) return;
    const version = generation, revision = queueRevision;
    refreshing = true; render();
    try {
      const result = await request("SG_TQ_STATE");
      if (version === generation && revision === queueRevision) data = result;
    } catch (error) { if (version === generation) notice = error.message; }
    finally { refreshing = false; if (version === generation) render(); }
  }
  function open(nodeId){
    queueView=false;
    generation++;busy=false;
    pinned=nodeId || selectedWorkId(getState());
    data={};notice="";panel.hidden=false;
    void perform(async version=>{
      const result=await request("SG_TQ_STATE");
      if(version===generation)data=result;
    });
  }
  queueTrigger.onclick=async ()=>{
    generation++;busy=false;queueView=true;panel.hidden=false;notice="";
    const version=generation;
    const cfg=(await chrome.storage.local.get(TASKQUAY_KEY))[TASKQUAY_KEY] || {};
    if(version!==generation)return;
    data={...cfg,connected:Boolean(cfg.token)};render();
    void refreshQueue();
  };
  document.addEventListener("herdr-queue-open",()=>queueTrigger.click());
  document.addEventListener("herdr-prompt-open",e=>open(e.detail?.nodeId));
  function render(){
    if(panel.hidden)return;
    panel.replaceChildren();
    const close=button("关闭",()=>{generation++;busy=false;panel.hidden=true;});close.disabled=false;
    const header=make("header");header.append(make("h2",queueView?"执行队列":"执行状态"),close);panel.append(header);
    if(notice){const success = notice === focusNotice;
      const n=make("p",notice);n.className=success?"tq-status":"tq-error";n.setAttribute("role",success?"status":"alert");panel.append(n);}
    if(busy && !queueView){panel.append(make("p","正在读取执行状态…"));return;}
    if(!data.connected || data.needsPairing){
      panel.append(make("p","先连接本机执行队列服务。"),button("打开本机配对",()=>chrome.tabs.create({url:chrome.runtime.getURL("local-pair.html")})));return;
    }
    if(queueView){
      if(refreshing){const progress=make("p","正在刷新队列状态…");progress.setAttribute("role","status");panel.append(progress);}
      const gate=data.herdrGate;
      // The router writes a heartbeat every 2s; without it nothing queued can start.
      const beat=Date.parse(gate?.heartbeatAt || "");
      const routerDown=Number.isFinite(beat) && Date.now()-beat>90000;
      if(routerDown){const n=make("p",`执行后台已停止（最后心跳 ${new Date(beat).toLocaleString()}），排队任务不会开始。`);
        n.className="tq-error";n.setAttribute("role","alert");panel.append(n);}
      if(data.herdrStatusError)panel.append(make("p",`状态未确认：${data.herdrStatusError}`));
      else if(!routerDown && gate && !gate.allowed)panel.append(make("p",
        gate.reason==="gaming"?`游戏期间等待名额 · 活动 ${gate.used ?? "?"} / 上限 ${gate.limit ?? "?"}`:
          `等待执行条件 · ${gate.reason || "状态待核对"}`));
      const jobs=agentQueueRows(getState()?.graph, data.herdrSubmissions || []);
      const search=make("input");search.type="search";search.placeholder="搜索任务或 Agent 标题";
      search.setAttribute("aria-label","搜索执行队列");panel.append(search);
      search.oninput=()=>{for(const row of panel.querySelectorAll(".herdr-queue-row"))
        row.hidden=!row.textContent.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase());};
      const sections=[
        ["排队",j=>["queued","paused","intent"].includes(j.phase)],
        ["执行与待处理",j=>!["queued","paused","intent","accepted","cancelled","manual_completed"].includes(j.phase)],
        ["历史",j=>["accepted","cancelled","manual_completed"].includes(j.phase)]
      ];
      for(const [title,include] of sections){
        const selected=jobs.filter(include).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
        if(!selected.length)continue;
        const group=title==="历史"?make("details"):make("div");
        group.append(make(title==="历史"?"summary":"h3",`${title} · ${selected.length}`));
        for(const job of selected){
          const row=make("article");row.className="herdr-queue-row";row.dataset.jobId=job.id;row.dataset.phase=job.phase;
          row.append(make("strong",job.title || "未命名任务"),
            make("p",`${job.taskId?`#${job.taskId} · `:""}${job.observationStale?"状态未确认":labels[job.phase] || job.phase}`));
          if(job.agentName)row.append(make("p",`Herdr · ${job.agentName}`));
          if(job.graphAccepted && job.session?.open !== false && job.session)
            row.append(make("p","任务已验收，但 Agent 会话仍打开"));
          if(getState()?.graph?.nodes?.[job.nodeId]) row.append(button("查看任务",()=>open(job.nodeId)));
          const jump = createAgentFocusButton(
            job.session ? sessionFocusTarget(job.session) :
              sessionFocusTarget({ ...job, open: !job.sessionClosed }),
            (type, payload) => request(type, { payload }), (message, error) => {
              notice = message; focusNotice = error ? "" : message; render();
            });
          row.append(jump);
          if (jump.disabled) row.append(make("p", jump.title));
          if(job.session){
            row.append(button("查看会话",()=>chrome.tabs.create({url:chrome.runtime.getURL("agent-session.html")+
              "?conversation="+encodeURIComponent(job.session.id),active:false})));
            if(job.session.open !== false) row.append(button("验收并关闭会话",()=>{
              if(!confirm(`验收「${job.title}」并关闭对应 Agent 会话？未完成的执行也会停止。`))return;
              void perform(async version=>{
                queueRevision++;
                await request("SG_AGENT_CLOSE",{payload:{conversationId:job.session.id,paneId:job.session.paneId,
                  terminalId:job.session.terminalId,sessionId:job.session.sessionId,confirmed:true}});
                const result=await request("SG_TQ_STATE");if(version===generation)data=result;
              });
            }));
          }
          const control=action=>perform(async version=>{
            queueRevision++;
            notice=action==="cancel"?"正在取消排队…":"正在更新任务…";render();
            const result=await request("SG_TQ_HERDR_CONTROL",{id:job.id,action});
            if(version===generation){data=result;notice=action==="cancel"?"已从执行队列取消，任务内容保留。":"任务状态已更新。";}
          });
          if(job.taskId && ["queued","paused"].includes(job.phase)){
            row.append(job.phase==="paused"?button("继续",()=>control("resume")):button("暂停",()=>control("pause")));
            // Cancel the queued execution only; its task and draft remain available.
            const remove=button("删除",()=>control("cancel"));
            remove.title="取消排队，保留任务内容";
            remove.className="tq-danger";row.append(remove);
          }
          if(["queued","paused"].includes(job.phase)){
            row.append(button("改为自己做",()=>perform(async version=>{
              await request("SG_TQ_HERDR_CONTROL",{id:job.id,action:"cancel"});
              const result=await request("SG_TQ_STATE");if(version===generation)data=result;
            })));
          }
          if(["completed","needs_review","closed","failed"].includes(job.phase) && getState()?.graph?.nodes?.[job.nodeId]){
            row.append(button("验收并关闭",()=>perform(async version=>{
              await request("SG_SET_ACCEPTANCE",{payload:{nodeIds:[job.nodeId],accepted:true}});
              const result=await request("SG_TQ_STATE");if(version===generation)data=result;
            })));
          }
          // The user did it outside the queue: withdraw queued work and open questions.
          if(!["accepted","cancelled","manual_completed"].includes(job.phase) && !job.graphAccepted &&
              getState()?.graph?.nodes?.[job.nodeId]){
            const done=button("我已自己完成",()=>perform(async version=>{
              queueRevision++;
              const completed=await request("SG_COMPLETE_MANUALLY",{payload:{nodeId:job.nodeId}});
              const result=await request("SG_TQ_STATE");
              // pending: done locally and questions cleared, remote withdrawal still retrying.
              if(version===generation){data=result;notice=completed?.pending?"已完成，队列清理待重试。可在完成历史恢复。":"已标记为你自己完成，相关排队和提问已撤掉。可在完成历史恢复。";}
            }));
            done.title="你在队列外已经做完了：撤掉排队和待回答问题，任务进完成历史";
            row.append(done);
          }
          group.append(row);
        }
        panel.append(group);
      }
      if(!jobs.length)panel.append(make("p","暂无队列任务"));
      const refresh=button("刷新",()=>refreshQueue());refresh.disabled=refreshing || busy;panel.append(refresh);
      return;
    }
    const node=getState()?.graph?.nodes?.[pinned];
    if(!node){panel.append(make("p","先选择一个任务。"));return;}
    panel.append(make("h3",node.user?.title || node.auto?.title || "当前任务"));
    const jump = createAgentFocusButton(nodeFocusTarget(getState()?.graph, pinned),
      (type, payload) => request(type, { payload }), (message, error) => {
        notice = message; focusNotice = error ? "" : message; render();
      });
    if (jump) panel.append(jump);
    const jobs=(data.herdrSubmissions || []).filter(j=>j.nodeId===pinned);
    for(const job of jobs){
      const label=labels[job.phase] || job.phase;
      const status=make("p",`${label}${job.taskId ? ` · 任务 ${job.taskId}` : ""}`);status.className="herdr-status";panel.append(status);
      if(job.sessionClosed)panel.append(make("p","会话已关闭。误验收可在完成历史中恢复。"));
      else if(job.agentName)panel.append(make("p",`Herdr Agent：${job.agentName}${job.paneId ? `（${job.paneId}）` : ""}。直接在该会话继续对话。`));
      if(job.error)panel.append(make("pre",job.error));
      if(job.result){const details=make("details");details.append(make("summary","执行反馈"),make("pre",job.result));panel.append(details);}
    }
    if(data.herdrStatusError)panel.append(make("p",data.herdrStatusError));
    if(!jobs.length)panel.append(make("p","此任务没有执行队列记录。"));
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=="local" || !changes[TASKQUAY_KEY])return;
    const cfg=changes[TASKQUAY_KEY].newValue || {};data={...cfg,connected:Boolean(cfg.token)};
    const queued=(cfg.herdrSubmissions || []).filter(job=>job.phase==="queued").length;
    queueTrigger.textContent=queued?`执行队列 · ${queued}`:"执行队列";
    render();
  });
}
