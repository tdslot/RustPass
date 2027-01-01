"use strict";

// Run only on the explicit loopback fixture. A probe returns a boolean.
// Read on a trusted Orbit success click or explicit toolbar review only.
function testLogin(href, read, token, click) {
  if (click && globalThis.__rpDemoClick!==click) return false;
  // When Firefox omits documentId, require the isolated top-frame binding.
  if (token!==null && (!token || globalThis.__rustPassDocument?.token!==token ||
      globalThis.__rustPassDocument.href!==href)) return false;
  if (window!==top || document.visibilityState!=="visible" || location.href!==href ||
      !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(href)) return false;
  const form=document.querySelector("form[data-rustpass-lab='success']");
  if (!form || form.action!==href || form.method!=="post") return false;
  const fields=Array.from(form.elements).filter(f=>f instanceof HTMLInputElement);
  const users=fields.filter(f=>f.id==="orbit-email");
  const passwords=fields.filter(f=>f.id==="orbit-password");
  if (users.length!==1 || passwords.length!==1) return false;
  const user=users[0],pass=passwords[0];
  if ([user,pass].some(f=>f.disabled || f.readOnly ||
      !f.checkVisibility({opacityProperty:true,visibilityProperty:true}))) return false;
  if (user.type!=="email" || user.autocomplete!=="username" ||
      pass.type!=="password" || pass.autocomplete!=="current-password") return false;
  // Use the site label only on this known fixture. Never copy arbitrary tab titles.
  const label=document.querySelector('meta[name="application-name"]')?.content?.trim();
  const siteName=label && /^[\p{L}\p{N} ._-]{1,64}$/u.test(label) ? label : "";
  return read ? {login:user.value,password:pass.value,siteName} : {siteName};
}

async function fixture(session,read) {
  const {tab,documentId}=session;
  if ((!documentId && !session.token && !session.click) || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(tab.url)) return false;
  const [frame]=await browser.scripting.executeScript({
    target:documentId ? {tabId:tab.id,documentIds:[documentId]} : {tabId:tab.id,frameIds:[0]},
    func:testLogin,args:[tab.url,read,documentId || session.click ? null : session.token,session.click]
  });
  return frame?.frameId===0 && (!documentId || frame.documentId===documentId) && frame.result;
}

async function saveOptions(session,pair) {
  session.preference="muteSave:"+await hintKey(pair.hash,pair.id,session.origin);
  const muted=(await browser.storage.local.get(session.preference))[session.preference]===true;
  const probe=!muted && await fixture(session,false).catch(()=>false);
  session.demo=!!probe;
  session.siteName=probe?.siteName;
  return {muted,demo:session.demo};
}

async function requestSave(view,cmd) {
  const session=selections.get(view), c=connection, pair=pairing;
  if (!session?.preference || session.inline || !views.has(view) || view.name!=="status" ||
      state!=="connected" || !pair || !c) return notify(view,"expired");
  if (c.busy) return notify(view,"busy");
  c.busy=true;
  clearTimeout(timer);
  const valid=async()=>{
    const tab=await currentTab();
    return connection===c && pairing===pair && state==="connected" && views.has(view) &&
      selections.get(view)===session && tab?.id===session.tab.id && tab.url===session.tab.url;
  };
  try {
    if (!await valid()) return notify(view,"expired");
    if (cmd.savePreference) {
      if (cmd.savePreference==="mute") await browser.storage.local.set({[session.preference]:true});
      else if (cmd.savePreference==="resume") await browser.storage.local.remove(session.preference);
      else return;
      const save=await saveOptions(session,pair);
      if (await valid()) notify(view,"entries",{origin:session.origin,entries:session.entries,field:session.field,save});
      return;
    }
    let values;
    if (cmd.reviewLogin==="manual") values=cmd;
    else if (cmd.reviewLogin==="demo" && session.demo &&
      !(await browser.storage.local.get(session.preference))[session.preference])
      values=await fixture(session,true);
    const {login,password}=values||{};
    if (typeof login!=="string" || !login || login.trim()!==login || login.length>256 ||
        typeof password!=="string" || !password || password.length>4096 || !await valid())
      return notify(view,"saveError");
    selections.delete(view);
    notify(view,"reviewing");
    const result=await planOffer(c,pair,session,login,password);
    if (connection!==c) return;
    if (result==="ready") showOffer(view,session.tab,pair);
    else notify(view,result);
  } catch {
    notify(view,"saveError");
  } finally {
    if (connection===c) {
      c.busy=false;
      schedule(5000);
    }
  }
}

// One pending review. The password stays out of the popup, badge and storage.
let pendingOffer;
function clearOffer(){
  const old=pendingOffer;
  pendingOffer=undefined;
  if (!old) return;
  clearTimeout(old.timer);
  browser.browserAction.setBadgeText({tabId:old.tab.id,text:""}).catch(()=>{});
  for (const view of old.shown) selections.delete(view);
}
function showOffer(view,tab,pair){
  const o=pendingOffer;
  if (!o || o.pair!==pair || o.tab.id!==tab.id || o.tab.url!==tab.url || view.name!=="status") return false;
  o.shown.add(view);
  selections.set(view,{offer:o});
  notify(view,o.setup?"setup":"offer",o.data);
  return true;
}
function authFor(pair,origin){
  return {hash:pair.hash,keys:[{id:pair.id,key:pair.key}],submitUrl:origin};
}
async function planOffer(c,pair,session,login,password){
  const {origin,tab,preference}=session;
  const reply=await c.channel.call("rustpass-plan-login",{...authFor(pair,origin),login,password});
  const active=await currentTab();
  if (connection!==c || pairing!==pair || state!=="connected" ||
      active?.id!==tab.id || active.url!==tab.url) return "expired";
  clearOffer();
  if (reply.hash===pair.hash && reply.skipped===true) return "skipped";
  const setup=reply.errorCode==="8";
  if (!setup && (reply.hash!==pair.hash || !reply.ticket || !Array.isArray(reply.folders) ||
      !reply.folders.length || !reply.folders.every(f=>typeof f.id==="string" && typeof f.path==="string")))
    return "saveError";
  const title=session.siteName || reply.title || origin.split("://")[1];
  const data=setup?{}:{origin,login,title,update:reply.update===true,folders:reply.folders,selected:reply.selected};
  const o={pair,tab,origin,preference,data,setup,ticket:reply.ticket,shown:new Set()};
  pendingOffer=o;
  o.timer=setTimeout(()=>{
    if (pendingOffer!==o) return;
    clearOffer();
    for (const view of o.shown) notify(view,"expired");
  },55000);
  return "ready";
}

async function settleOffer(view,cmd){
  const o=pendingOffer,c=connection;
  if (!o || o.setup || !o.shown.has(view) || selections.get(view)?.offer!==o ||
      view.name!=="status" || !views.has(view) || !c || pairing!==o.pair ||
      state!=="connected") return notify(view,"expired");
  if (c.busy) return notify(view,"offerBusy");
  const apply=cmd.offerAction==="apply";
  if (!["apply","cancel","mute"].includes(cmd.offerAction) ||
      (apply && !o.data.folders.some(f=>f.id===cmd.folder))) return notify(view,"expired");
  c.busy=true;
  clearTimeout(timer);
  try {
    const tab=await currentTab();
    if (tab?.id!==o.tab.id || tab.url!==o.tab.url || connection!==c ||
        pendingOffer!==o || !views.has(view)) return notify(view,"expired");
    clearOffer();
    if (cmd.offerAction==="mute") await browser.storage.local.set({[o.preference]:true});
    const result=await c.channel.call(apply?"rustpass-apply-login":"rustpass-cancel-login",
      {...authFor(o.pair,o.origin),ticket:o.ticket,folder:cmd.folder,
        ...(apply && !o.data.update ? {title:cmd.title ?? o.data.title} : {})});
    if (connection!==c) return;
    const ok=result.hash===o.pair.hash && (apply?result.applied:result.cancelled)===true;
    notify(view,!ok?"expired":apply?(o.data.update?"updated":"saved"):"dismissed");
  } catch { notify(view,"saveError"); }
  finally { if(connection===c){c.busy=false;schedule(5000)} }
}

async function orbitReview(message,sender){
  const url=sender.url;
  if (sender.id!==browser.runtime.id || sender.frameId!==0 || !sender.tab ||
      !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(url) ||
      !/^[a-f0-9-]{36}$/.test(message.orbitReview)) return;
  const c=connection,pair=pairing;
  if (!c || !pair || state!=="connected") return;
  for(let i=0;i<20 && c.busy;i++) await new Promise(resolve=>setTimeout(resolve,50));
  if (connection!==c || c.busy || pairing!==pair || state!=="connected") return;
  c.busy=true;
  clearTimeout(timer);
  let result;
  try {
    const tab=await currentTab();
    if (tab?.id!==sender.tab.id || tab.url!==url) return;
    const origin=new URL(url).origin;
    const preference="muteSave:"+await hintKey(pair.hash,pair.id,origin);
    if ((await browser.storage.local.get(preference))[preference]) return "muted";
    const session={tab,origin,preference,documentId:sender.documentId,click:message.orbitReview};
    const values=await fixture(session,true);
    if (!values?.login || !values.password || values.login.length>256 || values.password.length>4096 ||
        connection!==c || pairing!==pair) return;
    session.siteName=values.siteName;
    result=await planOffer(c,pair,session,values.login,values.password);
  } finally {
    if (connection===c) { c.busy=false; schedule(5000); }
  }
  if (result!=="ready") return result;
  const o=pendingOffer;
  try {
    await browser.browserAction.openPopup();
    return o.setup?"setup":"opened";
  } catch {
    if (pendingOffer===o) await browser.browserAction.setBadgeText({tabId:o.tab.id,text:"!"});
    return o.setup?"setup":"badge";
  }
}

if (browser.runtime?.onMessage) {
  browser.runtime.onMessage.addListener((msg,sender)=>{
    if (msg?.orbitReview) return orbitReview(msg,sender).catch(()=>"saveError");
  });
  browser.tabs.onUpdated.addListener((id,info)=>{
    if (pendingOffer?.tab.id===id && (info.url || info.status==="loading")) clearOffer();
  });
  browser.tabs.onRemoved.addListener(id=>{if(pendingOffer?.tab.id===id) clearOffer()});
}
