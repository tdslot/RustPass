const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const nacl = require("./addon/nacl-fast.js");
const flush = () => new Promise(resolve=>setImmediate(resolve));

function harness() {
  let time, callback, onView, onCommand, disconnect, saved, port;
  const counts = {start:0, pair:0, verify:0};
  const h = {hash:"a".repeat(64), states:[], commands:[], requests:[], counts};
  const event = fn=>({addListener:fn});
  const runtime = {
    id:"test", getURL:x=>x, onConnect:event(fn=>onView=fn),
    connectNative:()=>port={onMessage:event(()=>{}),onDisconnect:event(fn=>disconnect=fn),disconnect(){}}
  };
  const rustPassChannel = ()=>({
    async start(){counts.start++},
    close(){},
    async call(action,args){
      h.commands.push(action);
      if (action === "get-databasehash") h.requests.push(args.triggerUnlock);
      if(h.fail) throw new Error("Proxy unavailable");
      if(!h.hash)return {error:"Database not opened",errorCode:"1"};
      const ok={success:"true",hash:h.hash};
      if(action==="get-databasehash")return ok;
      if(action==="associate"){
        counts.pair++;
        assert.equal(args.rustPassBrowser,"firefox");
        saved=args.key;
        return {...ok,id:"1".repeat(32)};
      }
      assert.equal(action,"test-associate");
      counts.verify++;
      if(h.verifyReply) return h.verifyReply({...ok,id:args.id});
      return {...ok,id:args.id,success:String(saved===args.key && !h.revoked)};
    }
  });
  vm.runInNewContext(fs.readFileSync(__dirname+"/addon/background.js","utf8"),{
    nacl,btoa,browser:{runtime},rustPassChannel,clearTimeout(){},selections:new Map(),listFor:async()=>{},
    setTimeout(fn,ms){callback=fn;time=ms}
  });
  h.open=(url="popup.html")=>onView({name:"status",sender:{id:"test",url},disconnect(){h.denied=true},
    onDisconnect:event(()=>{}),onMessage:event(fn=>onCommand=fn),postMessage:s=>h.states.push(s)});
  h.tick=async()=>{callback();await flush()};
  h.command=async cmd=>{onCommand(cmd);await flush()};
  h.disconnect=()=>disconnect();
  h.delay=()=>time;
  h.state=()=>h.states.at(-1)?.state ?? h.states.at(-1);
  return h;
}
test("desktop restart, backoff, lock, switch and revocation",async()=>{
  const h=harness();
  h.open();await flush();
  assert.equal(h.state(),"unpaired");
  await h.command("pair");
  assert.equal(h.state(),"connected");
  h.fail=true;
  await h.tick();
  assert.equal(h.state(),"invalid");
  assert.equal(h.delay(),1000);
  await h.tick();
  assert.equal(h.delay(),2000);
  h.fail=false;
  await h.tick();
  assert.equal(h.state(),"connected");
  assert.equal(h.counts.start,3);
  assert.equal(h.counts.verify,2);
  h.hash=null;
  await h.tick();
  assert.equal(h.state(),"locked");
  h.hash="b".repeat(64);
  await h.tick();
  assert.equal(h.state(),"switched");
  assert.equal(h.counts.verify,2);
  h.hash="a".repeat(64);
  h.revoked=true;
  await h.tick();
  assert.equal(h.state(),"rejected");
  await h.tick();
  assert.equal(h.state(),"rejected");
  assert.equal(h.counts.pair,1);
});
test("popup sender restriction, no implicit pairing, disconnect recovery",async()=>{
  const h=harness();
  h.open("unexpected.html");await flush();
  assert(h.denied);
  h.open();await flush();
  h.disconnect();
  assert.equal(h.state(),"host");
  await h.tick();
  assert.equal(h.state(),"unpaired");
  assert(h.commands.every(a=>a==="get-databasehash"));
});

test("native timeout and disconnect during approval discard late replies",async()=>{
  let onView, command, timeout, disconnected, deliver, attempts=0;
  const states=[];
  const event = fn=>({addListener:fn});
  const runtime={
    id:"test",getURL:x=>x,onConnect:event(fn=>onView=fn),
    connectNative:()=>({
      onDisconnect:event(fn=>disconnected=fn),
      onMessage:event(fn=>deliver=fn),
      disconnect(){},
      postMessage({action}){
        if(action==="get-databasehash" && ++attempts>1)
          queueMicrotask(()=>deliver({hash:"a".repeat(64),success:"true"}));
      }
    })
  };
  const wait=[];
  const rustPassChannel=(_,exchange)=>({async start(){},close(){},call:action=>exchange({action})});
  vm.runInNewContext(fs.readFileSync(__dirname+"/addon/background.js","utf8"),{
    nacl,btoa,browser:{runtime},rustPassChannel,clearTimeout(){},selections:new Map(),listFor:async()=>{},
    setTimeout(fn,ms){if(ms===8000||ms===90000)timeout=fn;else wait.push(fn)}
  });
  onView({name:"status",sender:{id:"test",url:"popup.html"},onDisconnect:event(()=>{}),
    onMessage:event(fn=>command=fn),postMessage:s=>states.push(s)});
  await flush();
  timeout();await flush();
  assert.equal(states.at(-1),"timeout");
  wait.pop()();await flush();
  assert.equal(states.at(-1),"unpaired");
  command("pair");await flush();
  assert.equal(states.at(-1),"approving");
  const old=deliver;
  disconnected();await flush();
  wait.pop()();await flush();
  old({id:"1".repeat(32),success:"true",hash:"a".repeat(64)});
  await flush();
  assert.equal(states.at(-1),"unpaired");
  assert(!states.some(s => s === "connected" || s.state === "connected"));
});

for (const [name, reply, expected] of [
  ["lock", () => ({error:"Database not opened", errorCode:"1"}), "locked"],
  ["shutdown", () => ({error:"RustPass browser server stopped", errorCode:"1"}), "invalid"],
  ["cancel", () => ({error:"RustPass cancelled the request", errorCode:"7"}), "invalid"],
  ["vault switch", r => ({...r,hash:"b".repeat(64),success:"false"}), "switched"],
  ["wrong id", r => ({...r,id:"2".repeat(32),success:"false"}), "invalid"],
  ["missing status", r => ({id:r.id,hash:r.hash}), "invalid"]
]) {
  test(name + " between vault check and association check preserves session", async () => {
    const h = harness();
    h.open();
    await flush();
    await h.command("pair");
    assert.equal(h.state(),"connected");
    h.verifyReply = reply;
    await h.tick();
    assert.equal(h.state(),expected);
    h.disconnect();
    h.hash = null;
    await h.tick();
    assert.equal(h.state(),"locked");
    h.verifyReply = undefined;
    h.hash = "a".repeat(64);
    await h.tick();
    assert.equal(h.state(),"connected");
    assert.equal(h.counts.pair,1);
  });
}

test("desktop attention is opt-in, only while locked, and never replayed",async()=>{
  const h=harness();
  h.open(); await flush();
  await h.command("unlock");
  assert.equal(h.requests.includes(true),false);
  await h.command("pair");
  h.hash=null;
  await h.tick();
  h.open(); await flush();
  assert.equal(h.state(),"locked");
  assert.equal(h.requests.includes(true),false);
  await h.command("unlock");
  assert.equal(h.state(),"requested");
  assert.equal(h.requests.at(-1),true);
  await h.command("unlock");
  h.disconnect();
  await h.tick();
  assert.equal(h.state(),"locked");
  h.hash="a".repeat(64);
  await h.tick();
  assert.equal(h.state(),"connected");
  assert.equal(h.requests.filter(Boolean).length,1);
  assert.equal(h.counts.pair,1);
});

test("only verified connections expose a short display ID to the popup",async()=>{
  const h=harness();
  h.open(); await flush();
  await h.command("pair");
  const status = h.states.at(-1);
  assert.deepEqual({...status},{state:"connected",shortId:"11111111"});
  h.open();
  assert.deepEqual({...h.states.at(-1)},{...status});
  await flush();
  h.hash=null;
  await h.tick();
  assert.equal(h.states.at(-1),"locked");
  let receive, disconnect;
  const elements={};
  vm.runInNewContext(fs.readFileSync(__dirname+"/addon/popup.js","utf8"), {
    browser:{runtime:{connect:()=>({
      onMessage:{addListener:fn=>receive=fn},onDisconnect:{addListener:fn=>disconnect=fn}
    })}},
    document:{body:{dataset:{}},getElementById:id=>elements[id]??={setAttribute(){}}}
  });
  receive(status);
  assert.equal(elements["pairing-id"].textContent,"Pairing ID · 11111111");
  for (const state of ["locked","switched","rejected","offline"]) {
    receive(state);
    assert.equal(elements["pairing-id"].hidden,true);
    assert.equal(elements["pairing-id"].textContent,"");
    receive(status);
  }
  disconnect();
  assert.equal(elements["pairing-id"].hidden,true);
});
