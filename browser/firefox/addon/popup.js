"use strict";
const labels = {
  connecting:["Checking","Connecting to RustPass…","Checking the local desktop connection."],
  offline:["Offline","Waiting for RustPass","Check the native host and enable browser integration in RustPass. The extension will retry automatically."],
  locked:["Connected · Locked","Open or unlock a test vault","Use the RustPass desktop app. This panel updates automatically."],
  unpaired:["Unpaired","Pair a disposable test vault","Approval adds a browser association to the active vault. Use an empty test vault only. Pairing lasts for this browser session."],
  approving:["Waiting","Confirm in RustPass","Check the active test vault before approving. You can cancel in the desktop app."],
  switched:["Vault changed","Different vault selected","Switch back to your paired test vault."],
  connected:["Connected","Test vault connected","The desktop app accepted the pairing. This build checks connection status only and cannot read logins."]
};
const el = id => document.getElementById(id);
const view = browser.runtime.connect({name:"status"});
view.onMessage.addListener(state => {
  document.body.dataset.state = state;
  [el("badge").textContent,el("title").textContent,el("detail").textContent] = labels[state];
  el("mark").setAttribute("d", state==="connected" ? "M8 12l3 3 5-6" : "M8 12h8");
  el("pair").hidden = state !== "unpaired";
  el("retry").hidden = ["approving","connecting"].includes(state);
});
view.onDisconnect.addListener(() => {
  el("badge").textContent = "Offline";
  el("title").textContent = "Extension stopped";
  el("detail").textContent = "Reopen the popup to check the connection.";
  el("pair").hidden = el("retry").hidden = true;
});
el("pair").onclick = () => view.postMessage("pair");
el("retry").onclick = () => view.postMessage("retry");
