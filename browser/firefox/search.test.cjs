const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const rustPassForm = require("./addon/form.js");
const uuid = "2f795d56-9348-453f-9d08-c53f8865c3d2";
const origin = "http://127.0.0.1:8787";

function lab(change) {
  const pair = {id:"test",key:"private-test-key",hash:"test-hash"};
  const tab = {id:1,status:"complete",url:origin+"/"};
  const messages=[], calls=[], fills=[];
  const view={postMessage:m=>messages.push(m)};
  const event=()=>({addListener(fn){this.fire=fn},removeListener(){this.fire=null}});
  const tabs={query:async()=>[tab],onUpdated:event(),onActivated:event()};
  const c={channel:{async call(action,args){
    calls.push(action);
    assert.equal(args.keys[0].key,pair.key);
    assert.equal(args.submitUrl,origin);
    const ok={hash:pair.hash,success:"true"};
    if (action==="get-database-entries") return {...ok,entries:[
      {uuid,title:"Orbit",url:origin,login:"hidden",password:"hidden"}
    ]};
    assert.equal(args.url,"keepassxc://by-uuid/"+uuid);
    const result={...ok,entries:[{uuid,login:"hidden",password:"hidden"}]};
    change?.(tabs,tab,result);
    return result;
  }}};
  const browser={tabs,scripting:{executeScript:async({args,target})=>{
    if (args[2]) fills.push({target,credentials:args[2]});
    return [{result:args[2]?true:"login",frameId:0,documentId:"original"}];
  }}};
  const context=vm.createContext({browser,rustPassForm,crypto,URL,connection:c,pairing:pair,
    views:new Set([view]),state:"connected",timer:1,clearTimeout,schedule(){}});
  vm.runInContext(fs.readFileSync(__dirname+"/addon/search.js","utf8"),context);
  return {calls,fills,messages,list:()=>context.listFor(view,c,pair),fill:()=>context.fillSelection(view,uuid)};
}

test("list strips extra fields, click fills once and never sends secrets to the popup",async()=>{
  const h=lab();
  await h.list();
  assert.equal(h.fills.length,0);
  await h.fill();
  await h.fill();
  assert.deepEqual(h.calls,["get-database-entries","get-logins"]);
  assert.equal(h.fills.length,1);
  assert.equal(h.fills[0].target.documentIds[0],"original");
  assert.doesNotMatch(JSON.stringify(h.messages),/hidden|private-test-key|test-hash/);
});
for (const [name,change] of Object.entries({
  navigation:tabs=>tabs.onUpdated.fire(1,{status:"loading"}),
  switch:tabs=>tabs.onActivated.fire({tabId:2}),
  url:(_,tab)=>tab.url+="/next",
  denied:(_,tab,r)=>r.success="false",
  vault:(_,tab,r)=>r.hash="other",
  wrongEntry:(_,tab,r)=>r.entries[0].uuid="other"
})) test(name+" prevents fill",async()=>{
  const h=lab(change);
  await h.list();
  await h.fill();
  assert.equal(h.fills.length,0);
  assert.doesNotMatch(JSON.stringify(h.messages),/hidden/);
});

test("isolated form rejects stale documents, conflicting fields and cross-site actions",()=>{
  class Input {
    constructor(type){Object.assign(this,{type,value:"",autocomplete:""})}
    checkVisibility(){return true}
    getBoundingClientRect(){return {width:100,height:30}}
    closest(){return null}
    hasAttribute(){return false}
    dispatchEvent(){}
  }
  const user=new Input("email"), pass=new Input("password");
  user.form=pass.form={elements:[user,pass],action:origin};
  const window={};
  const env=vm.createContext({window,top:window,URL,Event,HTMLInputElement:Input,
    document:{visibilityState:"visible",querySelectorAll:()=>[user,pass]},
    addEventListener(){},location:{origin,href:origin+"/"}});
  const run=vm.runInContext("("+rustPassForm.toString()+")",env);
  const creds={login:"test",password:"synthetic"};
  run(origin,"token",null);
  assert.equal(run(origin,"different",creds),false);
  pass.form.action="https://other.example";
  run(origin,"token",null);
  assert.equal(run(origin,"token",creds),false);
  pass.form.action=origin;
  pass.value="existing";
  run(origin,"token",null);
  assert.equal(run(origin,"token",creds),false);
  pass.value="";
  run(origin,"token",null);
  assert.equal(run(origin,"token",creds),true);
  assert.equal(user.value,creds.login);
  assert.equal(pass.value,creds.password);
  assert.equal(run(origin,"token",creds),false);
});

test("encrypted search supports large result sets with the lab channel",async()=>{
  const nacl=require("./addon/nacl-fast.js");
  const rustPassChannel=require("./addon/channel.js");
  const keys=nacl.box.keyPair();
  let shared;
  const channel=rustPassChannel(nacl,async req=>{
    if(req.action==="change-public-keys"){
      shared=nacl.box.before(Buffer.from(req.publicKey,"base64"),keys.secretKey);
      return {...req,success:"true",publicKey:Buffer.from(keys.publicKey).toString("base64")};
    }
    const nonce=Buffer.from(req.nonce,"base64");
    const raw=Buffer.from(req.message,"base64");
    const plain=nacl.box.open.after(raw.subarray(24),nonce,shared);
    assert.equal(JSON.parse(Buffer.from(plain)).action,"get-database-entries");
    for(let i=0;i<nonce.length;i++) if(++nonce[i] & 255) break;
    const reply={action:req.action,nonce:nonce.toString("base64"),
      entries:Array(1700).fill({title:"Orbit test",url:origin,uuid})};
    const boxed=nacl.box.after(Buffer.from(JSON.stringify(reply)),nonce,shared);
    return {action:req.action,nonce:reply.nonce,message:Buffer.concat([nonce,boxed]).toString("base64")};
  });
  await channel.start();
  const list=await channel.call("get-database-entries",{submitUrl:origin});
  assert.equal(list.entries.length,1700);
  channel.close();
});

test("popup starts with site matches and offers review for another site",()=>{
  const elements={};
  let receive;
  function node(){return {children:[],append(...children){this.children.push(...children)},
    set textContent(text){this.text=text;this.children=[]},get textContent(){return this.text},
    value:"",focus(){},setAttribute(){}}}
  const ctx={document:{body:{dataset:{}},createElement:node,getElementById:id=>elements[id]??=node()},
    browser:{runtime:{connect:()=>({onMessage:{addListener:f=>receive=f},
      onDisconnect:{addListener(){}}})}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/addon/countdown.js","utf8")+"\n"+fs.readFileSync(__dirname+"/addon/popup.js","utf8"),{...ctx,clearTimeout});
  receive({state:"connected",shortId:"abc12345"});
  receive({event:"entries",origin,entries:[{title:"Orbit",url:origin,uuid},
      {title:"Lab ESXi",url:"https://other.example",uuid:"other"}]});
  assert.equal(elements.results.children.length,1);
  assert.equal(elements.results.children[0].children[2].text,"Fill");
  receive({event:"entries",origin,field:"otp",entries:[
    {title:"Lab ESXi",url:"https://other.example",uuid:"other"},
    {title:"Orbit auth",url:"https://auth.example.org",related:true,uuid:"related"},
    {title:"Orbit",url:origin,uuid}
  ]});
  assert.equal(elements.results.children.length,2);
  assert.equal(elements.results.children[0].children[2].text,"Fill code");
  assert.equal(elements.results.children[1].children[2].text,"Review URL");
  elements.query.value="esxi";
  elements.query.oninput();
  assert.equal(elements.results.children.length,1);
  assert.equal(elements.results.children[0].children[2].text,"Review");
  receive("locked");
  assert.equal(elements.results.children.length,0);
  assert.equal(elements.query.value,"");
});

test("separate login steps fill only the bound username, password or OTP input",()=>{
  class Input {
    constructor(type, autocomplete){Object.assign(this,{type,autocomplete,value:""})}
    checkVisibility(){return true}
    getBoundingClientRect(){return {width:90,height:30}}
    closest(){return null}
    hasAttribute(){return false}
    dispatchEvent(){}
  }
  const window={};
  const form={action:origin,elements:[]};
  const env=vm.createContext({window,top:window,URL,Event,HTMLInputElement:Input,
    document:{visibilityState:"visible",querySelectorAll:()=>form.elements},
    addEventListener(){},location:{origin,href:origin+"/login"}});
  const run=vm.runInContext("("+rustPassForm.toString()+")",env);
  for(const [kind,type,autocomplete,values,expected] of [
    ["username","email","username",{login:"test@example.com"},"test@example.com"],
    ["password","password","current-password",{password:"synthetic"},"synthetic"],
    ["otp","text","one-time-code",{otp:"012345"},"012345"]]){
    const field=new Input(type,autocomplete);
    if(kind==="otp"){
      // Firefox presents the HTML token but returns an empty IDL property.
      field.autocomplete="";
      field.getAttribute=name=>name==="autocomplete"?"one-time-code":null;
    }
    field.form=form;
    form.elements=[field];
    assert.equal(run(origin,"token",null),kind);
    assert.equal(run(origin,"token",values),true);
    assert.equal(field.value,expected);
    field.value="";
    run(origin,"token",null);
    const replacement=new Input(type,autocomplete);
    replacement.form=form;
    form.elements=[replacement];
    assert.equal(run(origin,"token",values),false);
    assert.equal(replacement.value,"");
  }
});
