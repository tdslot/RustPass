const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const root=path.join(__dirname,"addon");
const source=fs.readFileSync(path.join(root,"save.js"),"utf8");

function lab() {
  const calls=[], messages=[], preferences={}, reads=[];
  const tab={id:1,url:"http://127.0.0.1:8787/"};
  const session={tab,origin:new URL(tab.url).origin,documentId:"doc",entries:[]};
  const view={name:"status"};
  const connection={channel:{async call(action,data){
    calls.push({action,data});
    return {received:true,hash:"vault"};
  }}};
  const browser={storage:{local:{
    async set(obj){Object.assign(preferences,obj)},
    async remove(key){delete preferences[key]},
    async get(){return preferences}
  }},scripting:{async executeScript({args,target}){
    assert.equal(target.documentIds[0],"doc");
    reads.push(args[1]);
    return [{frameId:0,documentId:"doc",result:args[1]?{login:"demo",password:"sample"}:true}];
  }}};
  const h=vm.createContext({connection,browser,state:"connected",views:new Set([view]),
    selections:new Map([[view,session]]),pairing:{hash:"vault",id:"lab",key:"test"},
    currentTab:async()=>tab,notify:(v,event,data)=>messages.push({event,data}),
    hintKey:async()=>"site",timer:1,clearTimeout,schedule(){}});
  vm.runInContext(source,h);
  return {calls,messages,preferences,reads,session,h,view,
    prepare:()=>h.saveOptions(session,h.pairing),send:cmd=>h.requestSave(view,cmd)};
}

test("manifest loads the save handler before the popup port listener",()=>{
  const scripts=require("./addon/manifest.json").background.scripts;
  assert(scripts.includes("save.js") && scripts.indexOf("save.js")<scripts.indexOf("background.js"));
  for(const file of scripts) new vm.Script(fs.readFileSync(path.join(root,file),"utf8"));
});

test("lab probe is metadata only, review is one-shot and origin bound",async()=>{
  const l=lab();
  assert.equal((await l.prepare()).demo,true);
  assert.deepEqual(l.reads,[false]);
  await l.send({reviewLogin:"demo",submitUrl:"https://other.example"});
  await l.send({reviewLogin:"demo"});
  assert.deepEqual(l.reads,[false,true]);
  assert.equal(l.calls.length,1);
  assert.equal(l.calls[0].action,"rustpass-review-login");
  assert.equal(l.calls[0].data.submitUrl,l.session.origin);
  assert.equal(l.calls[0].data.password,"sample");
  assert(!JSON.stringify(l.messages).includes("sample"));
});

test("mute and resume only persist the scoped preference",async()=>{
  const l=lab();
  await l.prepare();
  await l.send({savePreference:"mute"});
  await l.send({reviewLogin:"demo"});
  assert.deepEqual(l.preferences,{"muteSave:site":true});
  assert.equal(l.calls.length,0);
  await l.send({savePreference:"resume"});
  assert.deepEqual(l.preferences,{});
  await l.send({reviewLogin:"demo"});
  assert.equal(l.calls.length,1);
});

test("navigation, lock, inline senders and invalid fields cannot write",async()=>{
  for(const change of [
    l=>l.h.currentTab=async()=>({id:1,url:"https://other.example"}),
    l=>l.h.state="locked",l=>l.session.inline=true,l=>l.h.views.clear()
  ]){
    const l=lab();
    await l.prepare();
    change(l);
    await l.send({reviewLogin:"demo"});
    assert.equal(l.calls.length,0);
    assert.deepEqual(l.reads,[false]);
  }
  const l=lab();
  await l.prepare();
  await l.send({reviewLogin:"manual",login:"",password:"sample"});
  assert.equal(l.calls.length,0);
});

test("ordinary HTTPS pages never get a form probe and manual mode uses the active origin",async()=>{
  const l=lab();
  l.session.tab.url="https://example.org/path";
  l.session.origin="https://example.org";
  await l.prepare();
  await l.send({reviewLogin:"demo"});
  await l.send({reviewLogin:"manual",login:"demo",password:"sample"});
  assert.equal(l.calls.length,1);
  assert.equal(l.calls[0].data.submitUrl,l.session.origin);
  assert.deepEqual(l.reads,[]);
});

test("fixture requires successful, visible top-level demo fields before reading",()=>{
  class Input {
    constructor(type,autocomplete){
      this.type=type;
      this.autocomplete=autocomplete;
      this.checkVisibility=()=>true;
    }
    get value(){reads++;return "sample"}
  }
  let reads=0;
  const href="http://127.0.0.1:8787/";
  const user=new Input("email","username"), pass=new Input("password","current-password");
  const form={action:href,method:"post",elements:[user,pass]};
  const top={};
  const ctx=vm.createContext({window:top,top,location:{href},HTMLInputElement:Input,
    document:{visibilityState:"visible",querySelector:()=>null}});
  vm.runInContext(source,ctx);
  assert.equal(ctx.testLogin(href,true),false);
  ctx.document.querySelector=()=>form;
  assert.equal(ctx.testLogin(href,false),true);
  assert.equal(reads,0);
  pass.autocomplete="one-time-code";
  assert.equal(ctx.testLogin(href,true),false);
  pass.autocomplete="current-password";
  assert.equal(ctx.testLogin(href,true).login,"sample");
  assert.equal(reads,2);
  ctx.window={};
  assert.equal(ctx.testLogin(href,true),false);
});
