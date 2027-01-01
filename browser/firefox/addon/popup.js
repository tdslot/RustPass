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
  reviewing:"Check the account and destination group in RustPass.",
  received:"Sent to RustPass. Check the desktop window. Unchanged or ambiguous logins are skipped.",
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
  closeEditor();
};
el("save-demo").onclick = event => {
  if (event.isTrusted && listing?.save?.demo) view.postMessage({reviewLogin:"demo"});
};
el("mute-save").onclick = event => {
  if (event.isTrusted && listing?.save) view.postMessage({savePreference:listing.save.muted?"resume":"mute"});
};
function clearSearch() {
  closeEditor();
  el("save-tools").hidden = true;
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
    : query ? "No results" : "No matches here. Search by title or host.";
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
    if (message.event === "entries") {
      closeEditor();
      listing = message;
      el("save-tools").hidden = !message.save;
      el("save-demo").hidden = !message.save?.demo || message.save.muted;
      el("mute-save").textContent = message.save?.muted ? "Resume suggestions for this site" : "Never suggest for this site";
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
  el("title").hidden = el("detail").hidden = !!listing || !el("notice").hidden;
  showPairingId(state === "connected" ? message.shortId : null);
  document.body.dataset.state = state;
  [el("badge").textContent,el("title").textContent,el("detail").textContent] = labels[state];
  if (message.sessionOnly) el("badge").textContent = "Connected · Session only";
  el("mark").setAttribute("d", state==="connected" ? "M8 12l3 3 5-6" : "M8 12h8");
  el("unlock").hidden = state !== "locked";
  el("unlock").disabled = false;
  el("pair").hidden = !["unpaired", "rejected", "switched"].includes(state);
  el("retry").hidden = ["approving","connecting"].includes(state);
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
  function settings(open){
    if(open) closeEditor();
    el("settings").hidden=!open;
    el("home").hidden=open;
    el("settings-toggle").setAttribute("aria-expanded",String(open));
    if(open){checkIcons();el("back").focus()}
    else el("settings-toggle").focus();
  }
  el("settings-toggle").onclick=()=>settings(el("settings").hidden);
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
