"use strict";
const labels = {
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
  unpaired:["Unpaired","Pair a disposable test vault","Approval adds a browser association to the active vault. Use an empty test vault only. Pairing lasts for this browser session."],
  approving:["Waiting","Confirm in RustPass","Check the active test vault before approving. You can cancel in the desktop app."],
  switched:["Vault changed","Different vault selected","Switch back to your paired test vault."],
  connected:["Connected","Test vault connected","The desktop app accepted the pairing. This build checks connection status only and cannot read logins."]
};
const el = id => document.getElementById(id);
const view = browser.runtime.connect({name:"status"});
function showPairingId(id) {
  const line = el("pairing-id");
  line.hidden = !id;
  line.textContent = id ? "Pairing ID · " + id : "";
}
view.onMessage.addListener(message => {
  const state = typeof message === "string" ? message : message.state;
  showPairingId(state === "connected" ? message.shortId : null);
  document.body.dataset.state = state;
  [el("badge").textContent,el("title").textContent,el("detail").textContent] = labels[state];
  el("mark").setAttribute("d", state==="connected" ? "M8 12l3 3 5-6" : "M8 12h8");
  el("unlock").hidden = state !== "locked";
  el("unlock").disabled = false;
  el("pair").hidden = !["unpaired", "rejected"].includes(state);
  el("retry").hidden = ["approving","connecting"].includes(state);
});
view.onDisconnect.addListener(() => {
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
