"use strict";

// Run only on the explicit loopback fixture. A probe returns a boolean.
// Only a separate click in the packaged popup can request the test values.
function testLogin(href, read) {
  if (window!==top || document.visibilityState!=="visible" || location.href!==href ||
      !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(href)) return false;
  const form=document.querySelector("form[data-rustpass-lab='success']");
  if (!form || form.action!==href || form.method!=="post") return false;
  const fields=Array.from(form.elements).filter(f=>f instanceof HTMLInputElement);
  if (fields.length!==2 || fields.some(f=>f.disabled || f.readOnly ||
      !f.checkVisibility({opacityProperty:true,visibilityProperty:true}))) return false;
  const [user,pass]=fields;
  if (user.type!=="email" || user.autocomplete!=="username" ||
      pass.type!=="password" || pass.autocomplete!=="current-password") return false;
  return read ? {login:user.value,password:pass.value} : true;
}

async function fixture(session,read) {
  const {tab,documentId}=session;
  if (!documentId || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(tab.url)) return false;
  const [frame]=await browser.scripting.executeScript({
    target:{tabId:tab.id,documentIds:[documentId]},func:testLogin,args:[tab.url,read]
  });
  return frame?.frameId===0 && frame.documentId===documentId && frame.result;
}

async function saveOptions(session,pair) {
  session.preference="muteSave:"+await hintKey(pair.hash,pair.id,session.origin);
  const muted=(await browser.storage.local.get(session.preference))[session.preference]===true;
  session.demo=!muted && await fixture(session,false).catch(()=>false)===true;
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
    const reply=await c.channel.call("rustpass-review-login",{
      hash:pair.hash,keys:[{id:pair.id,key:pair.key}],submitUrl:session.origin,login,password
    });
    if (connection===c) notify(view,reply.received===true && reply.hash===pair.hash?"received":"saveError");
  } catch {
    notify(view,"saveError");
  } finally {
    if (connection===c) {
      c.busy=false;
      schedule(5000);
    }
  }
}
