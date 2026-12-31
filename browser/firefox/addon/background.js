"use strict";

const host = "org.rustpass.firefox_lab";
const views = new Set();
let connection, pairing, timer, retry = 1000, state = "connecting";
let currentHash;
function update(next) {
  state = next;
  for (const view of views) {
    try { view.postMessage(next); } catch { views.delete(view); }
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
    const deadline = setTimeout(() => drop(c, "timeout"), request.action === "associate" ? 90000 : 8000);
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

async function poll(pair) {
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
    const result = await c.channel.call("get-databasehash", {triggerUnlock:false});
    if (result.error === "Database not opened" && result.errorCode === "1") {
      currentHash = undefined;
      update("locked");
      return;
    }
    const hash = result.hash;
    if (result.success !== "true" || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("Invalid vault");
    currentHash = hash;
    if (pair && requestedHash === hash && !pairing) {
      update("approving");
      const key = btoa(String.fromCharCode(...nacl.randomBytes(32)));
      const r = await c.channel.call("associate", {key});
      if (r.success !== "true" || r.hash !== hash || !/^[a-f0-9]{32}$/.test(r.id)) {
        update("unpaired");
        return;
      }
      pairing = {hash, id:r.id, key};
    }
    if (!pairing) update("unpaired");
    else if (pairing.hash !== hash) update("switched");
    else {
      const {id,key} = pairing;
      const r = await c.channel.call("test-associate", {id,key});
      if (r.hash !== hash || r.id !== id || r.success !== "true") {
        pairing = undefined;
        update("unpaired");
      } else update("connected");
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
  if (view.sender?.id !== browser.runtime.id ||
      view.sender.url !== browser.runtime.getURL("popup.html") || view.name !== "status") {
    view.disconnect();
    return;
  }
  views.add(view);
  view.onDisconnect.addListener(() => views.delete(view));
  view.onMessage.addListener(cmd => {
    if (cmd === "pair" && state === "unpaired") poll(true);
    if (cmd === "retry" && !connection?.busy) {
      if (connection) drop(connection);
      update("connecting");
      poll(false);
    }
  });
  view.postMessage(state);
  poll(false);
});
poll(false);
