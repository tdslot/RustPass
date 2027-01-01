"use strict";

// Only top-level content scripts. No pairing, retry, cross-site search or
// general extension commands are accepted on this port.
const inlineViews = new Map();
function acceptInline(view) {
  const s=view.sender;
  if (s?.id!==browser.runtime.id || s.frameId!==0 || !s.tab ||
      !/^inline:[a-f0-9-]{36}$/.test(view.name) || !siteAllowed(new URL(s.url))) return false;
  const id=s.tab.id;
  inlineViews.get(id)?.disconnect();
  inlineViews.set(id,view);
  views.add(view);
  view.onDisconnect.addListener(()=>{
    if (inlineViews.get(id)===view) inlineViews.delete(id);
    views.delete(view);
    selections.delete(view);
  });
  view.onMessage.addListener(async cmd=>{
    if (!views.has(view)) return;
    if (cmd?.fill) return fillSelection(view,cmd.fill);
    if (cmd==="unlock" && state==="locked" && !connection?.busy) {
      const tab=await currentTab();
      if (views.has(view) && tab?.id===id && new URL(tab.url).origin===new URL(s.url).origin && state==="locked") poll(false,true);
    }
  });
  view.postMessage(state);
  poll(false);
  return true;
}
async function installInline(id) {
  await browser.scripting.executeScript({target:{tabId:id,frameIds:[0]},files:["countdown.js","inline.js"]});
}
const fieldMenus = {username:"Fill username", password:"Fill password", otp:"Fill OTP"};
for (const [id,title] of Object.entries(fieldMenus))
  browser.menus.create({id,title,contexts:["editable"],documentUrlPatterns:[
    "https://*/*","http://localhost/*","http://127.0.0.1/*"]});
browser.menus.onClicked.addListener(async(info,tab)=>{
  const role=info.menuItemId;
  if (!Object.hasOwn(fieldMenus,role) || info.frameId>0 || info.targetElementId==null ||
      !tab?.url || !siteAllowed(new URL(tab.url))) return;
  try {
    await installInline(tab.id);
    await browser.tabs.sendMessage(tab.id,{role,target:info.targetElementId},{frameId:0});
  } catch { /* Unsupported or navigated document. */ }
});

// Bounded, profile-local hints. Do not persist URLs, DOM strings, field
// values, vault titles, pairing keys or entry UUIDs in the preferences.
async function hintKey(...parts) {
  const bytes=new TextEncoder().encode(JSON.stringify(parts));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
    b=>b.toString(16).padStart(2,"0")).join("");
}
async function hintsFor(pair,tab,shape) {
  const site=await hintKey(pair.hash,pair.id,new URL(tab.url).origin);
  const form=await hintKey(site,shape);
  const path=await hintKey(site,new URL(tab.url).pathname);
  const {history=[]}=await browser.storage.local.get("history");
  return {site,form,path,rows:history.filter(r=>r.site===site)};
}
async function rankMatches(entries,hints) {
  const {site,form,path,rows}=hints;
  const scores=new Map();
  await Promise.all(entries.map(async e=>{
    const id=await hintKey(site,e.uuid);
    const used=rows.filter(r=>r.id===id);
    const score=Math.max(0,...used.map(r=>
      (r.form===form?40:0)+(r.path===path?20:0)+Math.min(r.count,8)+(r===rows[0]?10:0)));
    scores.set(e,score);
  }));
  entries.sort((a,b)=>scores.get(b)-scores.get(a)||a.title.localeCompare(b.title));
}
async function rememberFill(session,item) {
  const {site,form,path}=session.hints;
  const id=await hintKey(site,item.uuid);
  const {history=[]}=await browser.storage.local.get("history");
  const same=r=>r.form===form && r.path===path && r.id===id;
  const count=Math.min(8,1+(history.find(same)?.count||0));
  const role=session.manual || undefined;
  await browser.storage.local.set({history:[{site,form,path,id,count,role},
    ...history.filter(r=>!same(r))].slice(0,200)});
}
