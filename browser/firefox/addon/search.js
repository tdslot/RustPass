"use strict";

// Only a live picker may start a selection. An approval can outlive popup focus.
const selections = new Map();
// A recent successful fill can reorder existing matches only. Never keep
// credentials here or use this hint to authorize or initiate a fill.
const flows=new Map();
function pruneFlows(status){
  for(const [id,flow] of flows){
    if(status!=="connected" || flow.until<=Date.now()) flows.delete(id);
  }
}
browser.tabs.onRemoved?.addListener(id=>flows.delete(id));
function noteStep(tabId,origin,pair,field,item){
  flows.delete(tabId);
  if(item.url!==origin || field==="otp") return;
  flows.set(tabId,{origin,hash:pair.hash,id:pair.id,uuid:item.uuid,field,until:Date.now()+120000});
}
function prioritizeStep(tabId,origin,pair,field,entries){
  const flow=flows.get(tabId);
  if(!flow) return;
  if(flow.until<=Date.now() || flow.origin!==origin || flow.hash!==pair.hash || flow.id!==pair.id){
    flows.delete(tabId);
    return;
  }
  if(field!=="otp" && !(field==="password" && flow.field==="username")) return;
  const i=entries.findIndex(e=>e.url===origin && e.uuid===flow.uuid);
  if(i>0) entries.unshift(...entries.splice(i,1));
}
const siteAllowed = url => !url.username && !url.password &&
  (url.protocol === "https:" || (url.protocol === "http:" &&
   ["127.0.0.1","localhost","[::1]"].includes(url.hostname)));

async function currentTab() {
  const [tab] = await browser.tabs.query({active:true,lastFocusedWindow:true});
  if (!tab?.url || tab.status !== "complete" || !siteAllowed(new URL(tab.url))) return null;
  return {id:tab.id,url:tab.url};
}
function notify(view, event, data = {}) {
  if (views.has(view)) {
    try { view.postMessage({event,...data}); } catch { selections.delete(view); }
  }
}
async function listFor(view,c,pair) {
  if (!views.has(view) || selections.has(view)) return;
  let tab;
  try { tab = await currentTab(); } catch {}
  if (!tab) return notify(view,"unsupported");
  const inline=view.name?.startsWith("inline:");
  if (!inline && typeof showOffer==="function" && showOffer(view,tab,pair)) return;
  if (inline && (tab.id!==view.sender.tab.id || new URL(tab.url).origin!==new URL(view.sender.url).origin))
    return notify(view,"expired");
  if (!inline && typeof installInline==="function") await installInline(tab.id).catch(()=>{});
  const origin = new URL(tab.url).origin;
  const request = {hash:pair.hash, keys:[{id:pair.id,key:pair.key}], submitUrl:origin};
  const token = crypto.randomUUID();
  let documentId, field, hints, manual;
  try {
    const [frame] = await browser.scripting.executeScript({
      target:{tabId:tab.id,frameIds:[0]},func:rustPassForm,args:[origin,token,null,inline?view.name:null]
    });
    if (inline && frame?.result===false) return notify(view,"noform");
    if (!frame?.result || frame.frameId !== 0) throw new Error();
    documentId = frame.documentId;
    field = frame.result;
    if (inline) {
      const {shape,kind,role}=frame.result;
      if (!shape) return notify(view,"expired");
      field=kind;
      manual=role;
      try {
        hints=await hintsFor(pair,tab,shape);
        const remembered=hints.rows.find(r=>r.form===hints.form && r.path===hints.path)?.role;
        if (!manual && remembered) {
          const [bound]=await browser.scripting.executeScript({
            target:{tabId:tab.id,frameIds:[0]},func:rustPassForm,
            args:[origin,token,null,view.name,remembered]});
          if (bound?.result?.shape!==shape || bound.result.kind!==remembered)
            return notify(view,"expired");
          field=manual=remembered;
        }
      } catch { /* Optional learning must not prevent a normal selection. */ }
      if (!["login","username","password","otp"].includes(field)) return notify(view,"noform");
    }
  } catch { return notify(view,"unsupported"); }
  if (connection !== c || !views.has(view)) return;
  if (field==="otp") request.includeOtpPeriod=true;
  const result = await c.channel.call("get-database-entries",request);
  if (connection !== c || !views.has(view)) return;
  if (result.errorCode === "limit") return notify(view,"limit");
  if (result.success !== "true" || result.hash !== pair.hash || !Array.isArray(result.entries))
    return notify(view,"disabled");
  const entries = [];
  for (const item of result.entries) {
    if (typeof item?.title !== "string" || typeof item.url !== "string" ||
        typeof item.uuid !== "string" || !/^[a-f0-9-]{36}$/.test(item.uuid)) continue;
    const url = new URL(item.url);
    if (inline && url.origin!==origin) continue;
    if (siteAllowed(url) && url.origin === item.url) {
      const row={uuid:item.uuid,title:item.title,url:url.origin,related:item.related===true};
      if (field==="otp" && url.origin===origin && Number.isSafeInteger(item.otpPeriod) && item.otpPeriod>0)
        row.otpPeriod=item.otpPeriod;
      entries.push(row);
    }
  }
  if (hints) await rankMatches(entries,hints).catch(()=>{});
  if (!inline) entries.sort((a,b)=>a.title.localeCompare(b.title));
  prioritizeStep(tab.id,origin,pair,field,entries);
  if (connection!==c || !views.has(view)) return;
  const session={tab,token,documentId,origin,entries,field,hints,manual,inline};
  let save;
  if (!inline && typeof saveOptions==="function") {
    save=await saveOptions(session,pair).catch(()=>undefined);
    if (connection!==c || !views.has(view)) return;
  }
  selections.set(view,session);
  notify(view,"entries",{origin,entries,field,save});
}

async function fillSelection(view,uuid) {
  const session=selections.get(view), c=connection, pair=pairing;
  const item=session?.entries.find(entry=>entry.uuid===uuid);
  if (!item || !c || !pair || state!=="connected") return notify(view,"expired");
  const {field} = session;
  if (!["login","username","password","otp"].includes(field)) return notify(view,"noform");
  if (c.busy) return notify(view,"busy");
  c.busy=true;
  clearTimeout(timer);
  selections.clear();
  const {tab,token,origin,documentId}=session;
  const deadline=Date.now()+65000;
  let changed=false;
  const onUpdate=(id,info)=>{
    if (id===tab.id && (info.status==="loading" || info.url)) changed=true;
  };
  const onActivate=info=>{ if (info.tabId!==tab.id) changed=true; };
  browser.tabs.onUpdated.addListener(onUpdate);
  browser.tabs.onActivated.addListener(onActivate);
  const valid=async()=>{
    const active=await currentTab();
    return !changed && connection===c && pairing===pair && active?.id===tab.id &&
      active.url===tab.url && Date.now()<deadline;
  };
  try {
    if (!await valid() || !views.has(view)) return notify(view,"expired");
    notify(view,"confirm");
    const reply=await c.channel.call("get-logins",{
      keys:[{id:pair.id,key:pair.key}],hash:pair.hash,submitUrl:origin,
      url:"keepassxc://by-uuid/"+item.uuid,savedOrigin:item.url,title:item.title,field
    });
    if (reply.success!=="true" || reply.hash!==pair.hash || !Array.isArray(reply.entries) ||
        reply.entries.length!==1) return notify(view,"cancelled");
    const [entry]=reply.entries;
    if (entry?.uuid!==uuid || !await valid()) return notify(view,"expired");
    const credentials={};
    if (field==="username" || field==="login") credentials.login=entry.login;
    if (field==="password" || field==="login") credentials.password=entry.password;
    if (field==="otp") credentials.otp=entry.otp;
    if (Object.values(credentials).some(value=>typeof value!=="string" || !value))
      return notify(view,"expired");
    let timing=null;
    if (field==="otp" && Number.isSafeInteger(entry.otpPeriod) && entry.otpPeriod>0 &&
        Number.isSafeInteger(entry.otpExpiresAt) && Number.isSafeInteger(entry.otpExpiresAt*1000)) {
      timing={expires:entry.otpExpiresAt*1000,period:entry.otpPeriod*1000};
      if (timing.expires<=Date.now()) return notify(view,"expired");
    }
    const target = documentId ? {tabId:tab.id,documentIds:[documentId]} : {tabId:tab.id,frameIds:[0]};
    const [frame]=await browser.scripting.executeScript({target,func:rustPassForm,
      args:[origin,token,credentials,null,null,timing]});
    if (frame?.result===true && connection===c && pairing===pair && state==="connected") {
      noteStep(tab.id,origin,pair,field,item);
      if (session.hints) await rememberFill(session,item).catch(()=>{});
    }
    notify(view,frame?.result===true?"filled":"noform");
  } catch {
    notify(view,"expired");
  } finally {
    browser.tabs.onUpdated.removeListener(onUpdate);
    browser.tabs.onActivated.removeListener(onActivate);
    if (connection===c) {
      c.busy=false;
      schedule(5000);
    }
  }
}
