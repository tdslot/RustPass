"use strict";
const labels = {
  storage:["Storage unavailable","Cannot restore the pairing","Check Firefox profile storage, then reconnect. No new pairing was created."],
  missing:["Offline · H1","Firefox cannot find the host","Check the lab host registration and the extension ID."],
  host:["Offline · H2","Native host disconnected","Check that the registered proxy is executable and Firefox can start it."],
  desktop:["Offline · D1","Proxy cannot reach RustPass","Enable browser integration. If another app owns the desktop socket, quit it and restart RustPass."],
  timeout:["Offline · T1","Request timed out","Check for a pending approval in RustPass and retry."],
  handshake:["Offline · K1","Unexpected key exchange","Check that RustPass owns the desktop socket. Quit KeePassXC before restarting the lab."],
  invalid:["Offline · K2","Invalid desktop reply","The extension stopped this session. Check the desktop version and socket owner."],
  connecting:["Checking","Connecting to RustPass…","Checking the local desktop connection."],
  offline:["Offline","Waiting for RustPass","Check the native host and enable browser integration in RustPass. The extension will retry automatically."],
  locked:["Connected · Locked","Open or unlock a test vault","Request the RustPass window, then unlock in the desktop app. This panel updates automatically."],
  requested:["Connected · Locked","Continue in RustPass","If the window stays in the background, select RustPass in the Dock or taskbar."],
  rejected:["Rejected · P1","Vault rejected this pairing","The active vault did not accept the saved pairing. Check the vault file and whether the last save succeeded before pairing again."],
  unpaired:["Unpaired","Pair a disposable test vault","Approval adds a browser association to the active vault. Use synthetic data only. Choose Pair & fill in RustPass for search and matching logins. Pairing is saved in this Firefox profile."],
  approving:["Waiting","Confirm in RustPass","Check the active test vault before approving. You can cancel in the desktop app."],
  switched:["Vault changed","Different vault selected","Switch back or pair this test vault separately."],
  connected:["Connected","Test vault connected","Checking the active site…"]
};
const el = id => document.getElementById(id);
const view = browser.runtime.connect({name:"status"});
function showPairingId(id) {
  const line = el("pairing-id");
  line.hidden = !id;
  line.textContent = id ? "Pairing ID · " + id : "";
}
const notes = {
  reviewing:"Checking this account…",
  setup:"In RustPass, open Vault settings → Browsers. Enable “Save and update logins in Firefox” for this pairing, apply and save the test vault.",
  skipped:"No change suggested. The login may already match or need manual review.",
  saved:"Login added. Save the vault if auto-save is off.",
  updated:"Password updated. Save the vault if auto-save is off.",
  dismissed:"Nothing changed.",
  offerBusy:"Checking connection. Try again in a moment.",
  saveError:"Unable to review. Reopen the popup and check the test login.",
  limit:"The test vault exceeds the listing size limit.",
  disabled:"Search is off. Choose Pair & fill when pairing in RustPass.",
  unsupported:"Open a regular HTTPS site or the local test form, then reopen RustPass.",
  expired:"Page or connection changed. Reopen the popup.",
  confirm:"Filling… If RustPass asks, check the site before approving.",
  cancelled:"No login filled. Reopen the popup to try again.",
  noform:"No supported empty login field found. Reopen the popup after the next step loads.",
  busy:"Checking connection. Try again in a moment.",
  filled:"Login filled. Check the fields before signing in."
};
const preview=globalThis.rustPassCountdown();
let listing;
function closeEditor() {
  el("save-user").value = el("save-password").value = "";
  el("editor").hidden = true;
  el("new-login").hidden = false;
}
el("new-login").onclick = () => {
  el("editor").hidden = false;
  el("new-login").hidden = true;
  el("save-user").focus();
};
el("cancel-save").onclick = closeEditor;
el("review").onclick = event => {
  if (!event.isTrusted || !listing?.save) return;
  const login=el("save-user").value, password=el("save-password").value;
  if (!login.trim() || !password) return;
  view.postMessage({reviewLogin:"manual",login,password});
  settings(false);
};
el("save-demo").onclick = event => {
  if (!event.isTrusted || !listing?.save?.demo) return;
  view.postMessage({reviewLogin:"demo"});
  settings(false);
};
el("mute-save").onclick = event => {
  if (event.isTrusted && listing?.save?.muted) view.postMessage({savePreference:"resume"});
};
let offer, chosen;
function validTitle(){
  const title=el("entry-title").value.trim();
  return title && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(title);
}
el("entry-title").oninput=()=>{
  el("apply-offer").disabled=!chosen || !validTitle() || !el("folder-list").hidden;
};
function pickFolder(folder) {
  chosen=folder;
  el("folder-name").textContent=folder?.path || "Choose a group";
  el("folder-reason").textContent=offer.update?"This login stays in its current group.":folder?.reason||"";
  el("apply-offer").disabled=!folder || (!offer.update && !validTitle());
  el("folder-list").hidden=true;
  el("folder-button").setAttribute("aria-expanded","false");
}
function listFolders(){
  const terms=el("folder-search").value.toLowerCase().split(/[\s/]+/).filter(Boolean);
  const rows=el("folder-rows");
  rows.textContent="";
  const matches=offer.folders.filter(f=>terms.every(word=>f.path.toLowerCase().includes(word)));
  for(const folder of matches){
    const row=document.createElement("button");
    row.textContent=folder.path;
    row.onclick=()=>{pickFolder(folder);el("folder-button").focus()};
    rows.append(row);
  }
  if(!matches.length) rows.textContent="No matching groups";
}
el("folder-search").oninput=listFolders;
el("folder-button").onclick=()=>{
  if(!offer || offer.update) return;
  if(!el("folder-list").hidden) return pickFolder(chosen);
  el("folder-list").hidden=false;
  el("apply-offer").disabled=true;
  el("folder-button").setAttribute("aria-expanded","true");
  el("folder-search").value="";
  listFolders();
  el("folder-search").focus();
};
function renderOffer(data){
  clearSearch();
  offer=data;
  el("offer").hidden=false;
  el("offer-title").textContent=data.update?"Update password?":"Save this login?";
  el("offer-site").textContent=data.origin;
  el("offer-user").textContent=data.login;
  el("entry-label").hidden=data.update;
  el("entry-title").value=data.update?"":data.title.slice(0,128);
  el("folder-label").textContent=data.update?"Saved in":"Save in";
  el("folder-button").disabled=data.update;
  el("apply-offer").textContent=data.update?"Update password":"Save login";
  pickFolder(data.folders.find(f=>f.id===data.selected));
}
for(const [id,action] of [["apply-offer","apply"],["later","cancel"],["mute-offer","mute"]]){
  el(id).onclick=event=>{
    if(!event.isTrusted || !offer || (action==="apply" && !chosen)) return;
    if(action==="apply" && !offer.update && !validTitle()) return;
    view.postMessage({offerAction:action,folder:chosen?.id,
      ...(action==="apply" && !offer.update ? {title:el("entry-title").value.trim()} : {})});
  };
}
function clearSearch() {
  offer=chosen=undefined;
  el("entry-title").value="";
  el("offer").hidden=true;
  for(const id of ["offer-site","offer-user","folder-name","folder-reason","folder-rows"]) el(id).textContent="";
  closeEditor();
  el("save-tools").hidden = true;
  el("settings-site").textContent = "";
  preview.reset();
  listing = undefined;
  el("query").value = "";
  el("search").hidden = el("notice").hidden = true;
  el("results").textContent = "";
  el("site").textContent = "";
}
function renderMatches() {
  preview.reset();
  if (!listing) return;
  const query = el("query").value.trim().toLowerCase();
  const here = entry => entry.url === listing.origin;
  const rows = listing.entries.filter(entry => query
    ? [entry.title,entry.url].some(value=>value.toLowerCase().includes(query)) : here(entry) || entry.related);
  rows.sort((a,b)=>Number(here(b))-Number(here(a)));
  el("matches").textContent = rows.length
    ? (query ? "Vault results" : rows.some(e=>e.related) ? "This site and related logins" : "This site") + " · " + rows.length
    : query ? "No results" : "No matching accounts for this site.";
  const container = el("results");
  container.textContent = "";
  for (const entry of rows.slice(0,50)) {
    const row = document.createElement("button");
    row.type = "button";
    const name = document.createElement("strong");
    name.textContent = entry.title;
    const address = document.createElement("span");
    address.textContent = entry.url;
    const action = document.createElement("b");
    const fill = {otp:"Fill code",username:"Fill username",password:"Fill password"}[listing.field] || "Fill";
    if(listing.field==="otp" && here(entry) && entry.otpPeriod){
      preview.add(action,entry.otpPeriod);
      action.append(fill);
    } else action.textContent = here(entry) ? fill : entry.related ? "Review URL" : "Review";
    row.append(name,address,action);
    row.onclick = event => {
      if (event.isTrusted) view.postMessage({fill:entry.uuid});
    };
    container.append(row);
  }
  preview.start();
  if (rows.length>50) el("matches").textContent += " · First 50, refine search";
}
el("query").oninput = renderMatches;
view.onMessage.addListener(message => {
  if (message.event) {
    el("title").hidden = el("detail").hidden = true;
    if(message.event==="offer") return renderOffer(message);
    if(message.event==="offerBusy"){el("notice").hidden=false;el("notice").textContent=notes.offerBusy;return}
    if (message.event === "entries") {
      clearSearch();
      listing = message;
      el("save-tools").hidden = !message.save;
      el("save-demo").hidden = !message.save?.demo || message.save.muted;
      el("settings-site").textContent = message.origin;
      el("mute-save").hidden = !message.save?.muted;
      el("search").hidden = false;
      el("notice").hidden = true;
      el("site").textContent = listing.origin;
      renderMatches();
      if (!el("settings") || el("settings").hidden) el("query").focus();
    } else {
      if (message.event !== "busy") clearSearch();
      el("notice").hidden = false;
      el("notice").textContent = notes[message.event];
    }
    return;
  }
  const state = typeof message === "string" ? message : message.state;
  if (state !== "connected") clearSearch();
  el("title").hidden = el("detail").hidden = !!listing || !!offer || !el("notice").hidden;
  showPairingId(state === "connected" ? message.shortId : null);
  document.body.dataset.state = state;
  [el("badge").textContent,el("title").textContent,el("detail").textContent] = labels[state];
  if (message.sessionOnly) el("badge").textContent = "Connected · Session only";
  el("mark").setAttribute("d", state==="connected" ? "M8 12l3 3 5-6" : "M8 12h8");
  el("unlock").hidden = state !== "locked";
  el("unlock").disabled = false;
  el("pair").hidden = !["unpaired", "rejected", "switched"].includes(state);
  el("retry").hidden = !["offline","missing","host","desktop","timeout","handshake","invalid","storage"].includes(state);
});
view.onDisconnect.addListener(() => {
  clearSearch();
  el("title").hidden = el("detail").hidden = false;
  showPairingId(null);
  el("badge").textContent = "Offline";
  el("title").textContent = "Extension stopped";
  el("detail").textContent = "Reopen the popup to check the connection.";
  el("unlock").hidden = el("pair").hidden = el("retry").hidden = true;
});
el("unlock").onclick = event => {
  if (!event.isTrusted) return;
  el("unlock").disabled = true;
  view.postMessage("unlock");
};
el("pair").onclick = () => view.postMessage("pair");
el("retry").onclick = () => view.postMessage("retry");

function settings(open){
  closeEditor();
  el("settings").hidden=!open;
  el("home").hidden=open;
  el("settings-toggle").setAttribute("aria-expanded",String(open));
  if(open) el("back").focus();
  else if(listing) el("query").focus();
  else el("settings-toggle").focus();
}
if(browser.storage){
  let request=0;
  async function checkIcons(reinstall=false){
    const run=++request;
    const label=el("health");
    label.textContent="Checking this page…";
    try {
      const [tab]=await browser.tabs.query({active:true,currentWindow:true});
      if(reinstall) await browser.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},files:["countdown.js","inline.js"]});
      const info=await browser.tabs.sendMessage(tab.id,{checkIcons:true},{frameId:0});
      if(run!==request) return;
      label.textContent=info.mode==="hidden"?"Icons are hidden by preference.":
        !info.fields?"No eligible login fields on this page.":
        info.fields+" fields detected · "+info.visible+" icons visible";
    } catch {
      if(run===request) label.textContent="Inline access unavailable. Refresh the page and check site permissions.";
    }
  }
  el("settings-toggle").onclick=()=>{
    const open=el("settings").hidden;
    settings(open);
    if(open) checkIcons();
  };
  el("back").onclick=()=>settings(false);
  el("check").onclick=()=>checkIcons(true);
  browser.storage.local.get("position").then(r=>{el("position").value=r.position||"auto"});
  el("position").onchange=async e=>{
    await browser.storage.local.set({position:e.target.value});
    checkIcons();
  };
  el("forget").onclick=async e=>{
    if(!e.isTrusted) return;
    await browser.storage.local.remove("history");
    el("forget").textContent="Choices cleared";
  };
}
