"use strict";

const host = "org.rustpass.firefox_lab";
const views = new Set();
const pairingStore = createPairingStore(globalThis.indexedDB, crypto);
let unsaved = false;
let connection, pairing, timer, retry = 1000, state = "connecting";
let currentHash, rejectedHash;
function popupStatus() {
  return state === "connected" && pairing
    ? {state, shortId: pairing.id.slice(0, 8), ...(unsaved ? {sessionOnly:true} : {})}
    : state;
}
function update(next) {
  state = next;
  pruneFlows(next);
  if (next!=="connected" && typeof clearOffer==="function") clearOffer();
  if (next !== "connected") selections.clear();
  for (const view of views) {
    try { view.postMessage(view.name.startsWith("inline:") ? state : popupStatus()); } catch { views.delete(view); }
  }
}
function schedule(delay) {
  clearTimeout(timer);
  timer = setTimeout(() => poll(false), delay);
}
function drop(c, reason = "offline") {
  if (connection !== c) return;
  connection = undefined;
  currentHash = undefined;
  c?.channel.close();
  c?.reject?.(new Error("Disconnected"));
  c?.port.disconnect();
  update(reason);
  schedule(retry);
  retry = Math.min(30000, retry * 2);
}
function connect() {
  const port = browser.runtime.connectNative(host);
  const c = {port};
  c.channel = rustPassChannel(nacl, request => new Promise((resolve, reject) => {
    if (c !== connection || c.reject) return reject(new Error("Invalid session"));
    const deadline = setTimeout(() => drop(c, "timeout"), ["associate","get-logins"].includes(request.action) ? 90000 : 8000);
    function finish(fn, value) {
      clearTimeout(deadline);
      c.resolve = c.reject = undefined;
      fn(value);
    }
    c.resolve = value => finish(resolve, value);
    c.reject = err => finish(reject, err);
    port.postMessage(request);
  }));
  port.onDisconnect.addListener(() => {
    const missing = /no such native application|not found|not allowed/i.test(port.error?.message || "");
    drop(c, missing ? "missing" : "host");
  });
  port.onMessage.addListener(msg => {
    if (msg?.error === "RustPass is not running or browser integration is disabled") {
      drop(c, "desktop");
    } else if (c.resolve) c.resolve(msg);
    else drop(c, "invalid");
  });
  return c;
}

async function poll(pair, triggerUnlock = false) {
  if (connection?.busy) return;
  clearTimeout(timer);
  let c = connection;
  const requestedHash = currentHash;
  let stage = "host";
  try {
    const fresh = !c;
    if (fresh) connection = c = connect();
    c.busy = true;
    stage = "handshake";
    if (fresh) await c.channel.start();
    stage = "invalid";
    const result = await c.channel.call("get-databasehash", {triggerUnlock});
    if (c !== connection) return;
    if (result.error === "Database not opened" && result.errorCode === "1") {
      currentHash = undefined;
      update(triggerUnlock ? "requested" : "locked");
      return;
    }
    const hash = result.hash;
    if (result.success !== "true" || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("Invalid vault");
    currentHash = hash;
    // Do not read any pairing while locked. A changed vault cannot inherit
    // a previous vault's permissions or any of its search results.
    if (pairing?.hash !== hash) {
      if (pairing) update("switched");
      let restored;
      try { restored = await pairingStore.load(hash); }
      catch {
        if (c === connection) update("storage");
        return;
      }
      if (c !== connection) return;
      if (restored) {
        pairing = restored;
        unsaved = false;
      }
    }
    if (pair && requestedHash === hash && pairing?.hash !== hash) {
      update("approving");
      const key = btoa(String.fromCharCode(...nacl.randomBytes(32)));
      const r = await c.channel.call("associate", {key, rustPassBrowser:"firefox"});
      if (c !== connection) return;
      if (r.success !== "true" || r.hash !== hash || typeof r.id !== "string" || !/^[a-f0-9]{32}$/.test(r.id)) {
        update("unpaired");
        return;
      }
      rejectedHash = undefined;
      pairing = {hash, id:r.id, key};
      unsaved = true;
    }
    if (!pairing) update(rejectedHash === hash ? "rejected" : "unpaired");
    else if (pairing.hash !== hash) update("switched");
    else {
      const {id,key} = pairing;
      const r = await c.channel.call("test-associate", {id,key});
      if (c !== connection) return;
      // The active vault can change or close between these two requests.
      // Only an explicit negative reply for this vault and ID revokes the key.
      if (r.error === "Database not opened" && r.errorCode === "1") {
        currentHash = undefined;
        update("locked");
      } else if (r.error || r.errorCode || r.id !== id ||
                 typeof r.hash !== "string" || !/^[a-f0-9]{64}$/.test(r.hash) ||
                 !["true", "false"].includes(r.success)) {
        throw new Error("Association check interrupted");
      } else if (r.hash !== hash) {
        currentHash = undefined;
        update("switched");
      } else if (r.success === "false") {
        rejectedHash = hash;
        pairing = undefined;
        unsaved = false;
        update("rejected");
        try { await pairingStore.remove(hash); }
        catch { if (c === connection) update("storage"); }
      } else {
        if (unsaved) {
          try { await pairingStore.save(pairing); unsaved = false; }
          catch { /* Keep this session usable and retry after the next check. */ }
          if (c !== connection) return;
        }
        update("connected");
        for (const view of views) await listFor(view,c,pairing);
      }
    }
  } catch {
    drop(c, stage);
  } finally {
    if (c && c === connection) {
      c.busy = false;
      retry = 1000;
      schedule(5000);
    }
  }
}

// Only the packaged popup can request pairing. Never send keys or hashes to it.
browser.runtime.onConnect.addListener(view => {
  if (view.name.startsWith("inline:") && acceptInline(view)) return;
  if (view.sender?.id !== browser.runtime.id ||
      view.sender.url !== browser.runtime.getURL("popup.html") || view.name !== "status") {
    view.disconnect();
    return;
  }
  views.add(view);
  view.onDisconnect.addListener(() => { views.delete(view); selections.delete(view); });
  view.onMessage.addListener(cmd => {
    // Only a deliberate popup action may request desktop attention.
    // Never carry that intent over a reconnect or a scheduled status check.
    if (cmd?.offerAction) { void settleOffer(view,cmd); return; }
    if (cmd?.reviewLogin || cmd?.savePreference) { void requestSave(view,cmd); return; }
    if (cmd?.fill) { void fillSelection(view,cmd.fill); return; }
    if (cmd === "unlock" && state === "locked" && connection) {
      if (connection.busy) view.postMessage("locked");
      else poll(false, true);
    }
    if (cmd === "pair" && ["unpaired", "rejected", "switched"].includes(state)) poll(true);
    if (cmd === "retry" && !connection?.busy) {
      if (connection) drop(connection);
      update("connecting");
      poll(false);
    }
  });
  view.postMessage(popupStatus());
  poll(false);
});
poll(false);
