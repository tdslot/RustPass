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
    return [{frameId:0,documentId:"doc",result:args[1]?{login:"demo",password:"sample",siteName:"Orbit",shape:["post","email","password"]}:{siteName:"Orbit"}}];
  }}};
  const h=vm.createContext({connection,browser,URL,setTimeout:()=>42,state:"connected",views:new Set([view]),
    selections:new Map([[view,session]]),pairing:{hash:"vault",id:"lab",key:"test"},
    currentTab:async()=>tab,notify:(v,event,data)=>messages.push({event,data}),
    hintKey:async kind=>kind==="form-v1"?"a".repeat(64):"site",timer:1,clearTimeout,schedule(){}});
  vm.runInContext(source,h);
  return {calls,messages,preferences,reads,session,h,view,
    prepare:()=>h.saveOptions(session,h.pairing)};
}

test("manifest loads the save handler before the popup port listener",()=>{
  const scripts=require("./addon/manifest.json").background.scripts;
  assert(scripts.includes("save.js") && scripts.indexOf("save.js")<scripts.indexOf("background.js"));
  for(const file of scripts) new vm.Script(fs.readFileSync(path.join(root,file),"utf8"));
});

test("opening the toolbar never reads form values or starts a review",async()=>{
  const l=lab();
  await l.prepare();
  assert.deepEqual(l.reads,[]);
  assert.deepEqual(l.calls,[]);
  assert.doesNotMatch(fs.readFileSync(path.join(root,"background.js"),"utf8"),/reviewLogin/);
});

test("mute and resume only persist the scoped preference",async()=>{
  const l=reviewLab();
  await l.start();
  l.show();
  await l.h.settleOffer(l.view,{offerAction:"mute"});
  assert.deepEqual(l.preferences,{"muteSave:site":true});
  l.h.selections.set(l.view,l.session);
  await l.prepare();
  await l.h.resumeSuggestions(l.view);
  assert.deepEqual(l.preferences,{});
});

test("navigation, lock and non-lab sites cannot start login review",async()=>{
  for(const change of [
    l=>l.h.currentTab=async()=>({id:1,url:"https://other.example"}),
    l=>l.h.state="locked",
    l=>l.sender.url=l.sender.tab.url="https://example.org/path"
  ]){
    const l=reviewLab();
    change(l);
    await l.start();
    assert.equal(l.calls.length,0);
    assert.deepEqual(l.reads,[]);
  }
});

test("lab review includes a fingerprint but the toolbar receives no secrets",async()=>{
  const l=reviewLab();
  await l.start();
  assert(l.show());
  assert.equal(l.calls[0].action,"rustpass-plan-login");
  assert.equal(l.calls[0].data.submitUrl,l.session.origin);
  assert.equal(l.calls[0].data.fingerprint,"a".repeat(64));
  assert(!JSON.stringify(l.messages).includes("sample"));
});

test("fixture requires successful, visible top-level demo fields before reading",()=>{
  class Input {
    constructor(type,autocomplete){
      this.id=type==="email"?"orbit-email":type==="password"?"orbit-password":"";
      this.type=type;
      this.autocomplete=autocomplete;
      this.checkVisibility=()=>true;
    }
    get value(){reads++;return "sample"}
  }
  let reads=0;
  const href="http://127.0.0.1:8787/";
  const user=new Input("email","username"), pass=new Input("password","current-password");
  const form={action:href,method:"post",elements:[new Input("hidden","off"),pass,{type:"button"},user]};
  const top={};
  const ctx=vm.createContext({browser:{},window:top,top,location:{href},HTMLInputElement:Input,
    document:{visibilityState:"visible",querySelector:()=>null}});
  vm.runInContext(source,ctx);
  function click(){
    ctx.__rpDemoClick="bound";
    return ctx.testLogin(href,"bound");
  }
  assert.equal(click(),false);
  ctx.document.querySelector=selector=>selector.startsWith("meta")?{content:"Orbit"}:form;
  assert.equal(ctx.testLogin(href,"stale"),false);
  form.elements.push(user);
  assert.equal(click(),false);
  form.elements.pop();
  pass.autocomplete="one-time-code";
  assert.equal(click(),false);
  assert.equal(reads,0);
  pass.autocomplete="current-password";
  const first=click();
  assert.equal(first.login,"sample");
  assert.equal(first.siteName,"Orbit");
  assert.equal(reads,2);
  assert.equal(ctx.testLogin(href,"bound"),false);
  assert(!JSON.stringify(first.shape).includes("sample"));
  form.elements.unshift({type:"button"});
  assert.deepEqual(click().shape,first.shape);
  user.name="different";
  assert.notDeepEqual(click().shape,first.shape);
  ctx.window={};
  assert.equal(click(),false);
});

test("Orbit sign-in ignores injected controls and invalidates success on edits",()=>{
  const user={id:"orbit-email",type:"email",value:"admin2@example.com",validity:{valid:true}};
  const pass={id:"orbit-password",type:"password",value:"sample"};
  const handlers={};
  const form={elements:[user,{type:"button",value:""},{type:"hidden",value:""},pass],
    dataset:{},addEventListener:(name,f)=>handlers[name]=f};
  const nodes={success:{},result:{},[user.id]:user,[pass.id]:pass};
  const document={querySelector:()=>form,getElementById:id=>nodes[id]};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"demo/result.js"),"utf8"),{document});
  nodes.success.onclick();
  assert.equal(form.dataset.rustpassLab,"success",nodes.result.textContent);
  handlers.input({target:pass});
  assert.equal(form.dataset.rustpassLab,undefined);
  pass.value="";
  nodes.success.onclick();
  assert.equal(form.dataset.rustpassLab,undefined);
  assert.match(nodes.result.textContent,/password/i);
});

function reviewLab(mode="save") {
  const l=lab(), {h,session}=l;
  const actions=[],badges=[];
  h.browser.runtime={id:"extension"};
  h.browser.browserAction={
    async openPopup(){actions.push("popup");if(mode==="blocked") throw Error("blocked")},
    async setBadgeText({text}){badges.push(text)}
  };
  h.connection.channel.call=async(action,data)=>{
    l.calls.push({action,data});
    if(action==="rustpass-apply-login") return {hash:"vault",applied:true};
    if(action==="rustpass-cancel-login") return {hash:"vault",cancelled:true};
    if(mode==="same") return {hash:"vault",skipped:true};
    if(mode==="setup") return {errorCode:"8"};
    return {hash:"vault",ticket:"one-use",selected:"work",update:mode==="update",
      folders:[{id:"work",path:"Work / Apps"},{id:"personal",path:"Personal / Apps"}]};
  };
  const sender={id:"extension",frameId:0,tab:session.tab,url:session.tab.url,documentId:"doc"};
  const start=()=>h.orbitReview({orbitReview:"a".repeat(36)},sender);
  const show=()=>h.showOffer(l.view,session.tab,h.pairing);
  return {...l,actions,badges,sender,start,show};
}

test("Orbit success opens the toolbar automatically and only a confirmation commits",async()=>{
  const l=reviewLab();
  assert.equal(await l.start(),"opened");
  assert.deepEqual(l.actions,["popup"]);
  assert.equal(l.calls.length,1);
  assert(l.show());
  const {event,data}=l.messages.at(-1);
  assert.equal(event,"offer");
  assert.equal(data.update,false);
  assert.equal(data.selected,"work");
  assert.equal(data.login,"demo");
  assert(!JSON.stringify(data).includes("sample"));
  assert.equal(data.title,"Orbit");
  const cmd={offerAction:"apply",folder:"personal",title:"Orbit · Work"};
  await l.h.settleOffer(l.view,cmd);
  assert.equal(l.messages.at(-1).event,"saved");
  await l.h.settleOffer(l.view,cmd);
  assert.equal(l.calls.length,2);
  assert.equal(l.calls[1].action,"rustpass-apply-login");
  assert.equal(l.calls[1].data.folder,"personal");
  assert.equal(l.calls[1].data.title,"Orbit · Work");
  assert.equal(l.calls[1].data.password,undefined);
});

test("identical, muted and subframe events do not open the popup",async()=>{
  const same=reviewLab("same");
  assert.equal(await same.start(),"skipped");
  assert.deepEqual(same.actions,[]);
  const l=reviewLab();
  l.sender.frameId=2;
  await l.start();
  l.sender.frameId=0;
  l.preferences["muteSave:site"]=true;
  assert.equal(await l.start(),"muted");
  assert.equal(l.reads.length,0);
  assert.equal(l.calls.length,0);
});

test("denied auto-open keeps the same offer behind the badge, cancel never writes",async()=>{
  const l=reviewLab("blocked");
  assert.equal(await l.start(),"badge");
  assert.deepEqual(l.badges,["!"]);
  assert(l.show());
  await l.h.settleOffer(l.view,{offerAction:"cancel"});
  assert.equal(l.calls.at(-1).action,"rustpass-cancel-login");
  assert.deepEqual(l.badges,["!",""]);
});

test("toolbar shows the recommended path and keeps password updates in their group",async()=>{
  const elements={};
  const node=()=>({children:[],append(child){this.children.push(child)},focus(){},setAttribute(){}});
  let receive;
  const ctx={document:{body:{dataset:{}},createElement:node,getElementById:id=>elements[id]??=node()},
    browser:{runtime:{connect:()=>({onMessage:{addListener:fn=>receive=fn},onDisconnect:{addListener(){}}})}},clearTimeout};
  vm.runInNewContext(["countdown.js","popup.js"].map(f=>fs.readFileSync(path.join(root,f),"utf8")).join("\n"),ctx);
  for(const mode of ["save","update"]){
    const l=reviewLab(mode);
    await l.start();
    assert(l.show());
    receive({event:"offer",...l.messages.at(-1).data});
    assert.equal(elements["folder-name"].textContent,"Work / Apps");
    assert.equal(elements["entry-label"].hidden,mode==="update");
    assert.equal(elements["entry-title"].value,mode==="save"?"Orbit":"");
    assert.equal(elements["folder-button"].disabled,mode==="update");
    assert.equal(elements["apply-offer"].textContent,mode==="save"?"Save login":"Update password");
    if(mode==="save"){
      elements["entry-title"].value="  ";
      elements["entry-title"].oninput();
      assert.equal(elements["apply-offer"].disabled,true);
      elements["entry-title"].value="Orbit · Work";
      elements["entry-title"].oninput();
      assert.equal(elements["apply-offer"].disabled,false);
      elements["folder-button"].onclick();
      elements["folder-search"].value="personal apps";
      elements["folder-search"].oninput();
      elements["folder-rows"].children.at(-1).onclick();
      assert.equal(elements["folder-name"].textContent,"Personal / Apps");
    }
    receive("locked");
    assert.equal(elements.offer.hidden,true);
    assert.equal(elements["offer-user"].textContent,"");
  }
});

test("toolbar has no manual save controls and only exposes resume on muted sites",()=>{
  const html=fs.readFileSync(path.join(root,"popup.html"),"utf8");
  const search=html.split('<section id="search"')[1].split("</section>")[0];
  assert.doesNotMatch(search,/<button/);
  assert.doesNotMatch(html,/new-login|save-demo|save-password|save-user|Enter login manually/);
  assert.match(html.split('<section id="offer"')[1].split("</section>")[0],/id="mute-offer"/);
  const elements={},sent=[];
  let receive;
  const node=()=>({hidden:true,focus(){},setAttribute(){},value:""});
  const ctx={document:{body:{dataset:{}},getElementById:id=>elements[id]??=node()},
    browser:{runtime:{connect:()=>({postMessage:msg=>sent.push(msg),onMessage:{addListener:fn=>receive=fn},
      onDisconnect:{addListener(){}}})}},clearTimeout};
  vm.runInNewContext(["countdown.js","popup.js"].map(f=>fs.readFileSync(path.join(root,f),"utf8")).join("\n"),ctx);
  receive({state:"connected",shortId:"test"});
  const entries={event:"entries",origin:"https://example.org",entries:[],save:{muted:false}};
  receive(entries);
  assert.equal(elements.retry.hidden,true);
  assert.equal(elements["mute-save"].hidden,true);
  assert.equal(elements["save-tools"].hidden,true);
  assert.equal(elements["settings-site"].textContent,entries.origin);
  receive({...entries,save:{muted:true}});
  assert.equal(elements["mute-save"].hidden,false);
  elements["mute-save"].onclick({isTrusted:true});
  assert.equal(sent[0].savePreference,"resume");
  assert.equal(elements["save-tools"].hidden,false);
  receive("offline");
  assert.equal(elements.retry.hidden,false);
  assert.equal(elements["settings-site"].textContent,"");
});
