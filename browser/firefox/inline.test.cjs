const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const load=file=>fs.readFileSync(__dirname+"/addon/"+file+".js","utf8");
const origin="https://console.example";
const tab={id:1,url:origin+"/login",status:"complete"};
const pair={id:"id",hash:"vault",key:"secret"};
const a={title:"Alpha",url:origin,uuid:crypto.randomUUID()};
const b={title:"Beta",url:origin,uuid:crypto.randomUUID()};
function harness(){
  const data={},messages=[];
  const view={sender:{tab,url:tab.url,frameId:0,id:"ext"},name:"inline:"+crypto.randomUUID(),postMessage:m=>messages.push(m)};
  const connection={channel:{call:async()=>({success:"true",hash:pair.hash,entries:[
    a,b,{...a,url:origin+":9443",uuid:crypto.randomUUID(),related:true},
    {...b,url:"https://other.example",uuid:crypto.randomUUID()}]})}};
  const browser={runtime:{id:"ext"},menus:{create(){},onClicked:{addListener(){}}},
    tabs:{query:async()=>[tab]},storage:{local:{get:async()=>data,set:async o=>Object.assign(data,o)}},
    scripting:{executeScript:async()=>[{frameId:0,result:{kind:"login",shape:"login-form"}}]}};
  const env=vm.createContext({URL,crypto,TextEncoder,browser,connection,views:new Set([view]),rustPassForm(){}});
  vm.runInContext(load("search")+"\n"+load("inline-background"),env);
  return {data,messages,view,env,list:()=>env.listFor(view,connection,pair)};
}
test("inline results exclude other hosts and ports even when related",async()=>{
  const h=harness();
  await h.list();
  assert.equal(h.messages[0].entries.length,2);
  assert.ok(h.messages[0].entries.every(e=>e.url===origin));
  assert.doesNotMatch(JSON.stringify(h.messages),/secret|login-form/);
});
test("wrong tab and subframe cannot request inline results",async()=>{
  const h=harness();
  h.view.sender.tab={...tab,id:2};
  await h.list();
  assert.equal(h.messages[0].event,"expired");
  h.view.sender.frameId=1;
  assert.equal(h.env.acceptInline(h.view),false);
});
test("ranking and manual hints are scoped to the pairing, site, path and form",async()=>{
  const {env,data}=harness();
  const hints=await env.hintsFor(pair,tab,"login-form");
  await env.rememberFill({hints,manual:"username"},b);
  const restored=await env.hintsFor(pair,tab,"login-form");
  assert.equal(restored.rows[0].role,"username");
  const entries=[a,b];
  await env.rankMatches(entries,restored);
  assert.equal(entries[0],b);
  assert.equal((await env.hintsFor({...pair,id:"new"},tab,"login-form")).rows.length,0);
  assert.equal((await env.hintsFor(pair,{url:origin+":8443"},"login-form")).rows.length,0);
  assert.notEqual((await env.hintsFor(pair,tab,"other")).form,hints.form);
  assert.notEqual((await env.hintsFor(pair,{url:origin+"/other"},"login-form")).path,hints.path);
  for(const s of [a.uuid,b.uuid,origin,"login-form","Beta","secret"])
    assert.ok(!JSON.stringify(data).includes(s));
});
function selected(type,role){
  class Input {
    constructor(){Object.assign(this,{autocomplete:"",type,value:"",isConnected:true})}
    checkVisibility(){return true}
    getBoundingClientRect(){return {width:152,height:24}}
    matches(){return false}
    closest(){return null}
    dispatchEvent(){}
  }
  const window={},input=new Input();
  const target={input,role,name:"inline",href:tab.url};
  const env=vm.createContext({window,top:window,URL,Event,HTMLInputElement:Input,__rpTarget:target,
    location:{href:tab.url,origin},addEventListener(){},document:{visibilityState:"visible",querySelectorAll:()=>[input]}});
  vm.runInContext(load("form"),env);
  return {input,bind:learned=>env.rustPassForm(origin,"t",null,"inline",learned),
    fill:()=>env.rustPassForm(origin,"t",{password:"test",login:"user",otp:"123456"})};
}
test("manual password requires a password input and rejects a changed field",()=>{
  assert.equal(selected("text","password").bind(),false);
  const h=selected("password","password");
  assert.equal(h.bind().kind,"password");
  h.input.type="text";
  assert.equal(h.fill(),false);
  assert.equal(h.input.value,"");
});
test("formless console binds a single field and revalidates remembered roles",()=>{
  const h=selected("text");
  assert.equal(h.bind().kind,"none");
  assert.equal(h.bind("username").kind,"username");
  assert.equal(h.fill(),true);
  assert.equal(h.input.value,"user");
  assert.equal(h.fill(),false);
  const otp=selected("text","otp");
  assert.equal(otp.bind().kind,"otp");
  otp.input.isConnected=false;
  assert.equal(otp.fill(),false);
});

test("an element behind a field does not displace its badge, a foreground control does",()=>{
  const src=load("inline");
  const field={value:"",placeholder:"",getBoundingClientRect:()=>({top:80,right:400,left:100,width:300,height:42})};
  const badge={style:{}};
  const layer={contains:()=>false};
  let control=false;
  const env=vm.createContext({measure:{measureText:s=>({width:s.length*9})},
    getComputedStyle:()=>({fontSize:"16px",paddingLeft:"12px"}),
    host:{},innerWidth:800,innerHeight:600,mode:"auto",
    document:{elementsFromPoint:x=>control && x>360?[layer,field]:[field,layer]}});
  vm.runInContext(src.slice(src.indexOf("function position("),src.indexOf("function refresh(")),env);
  env.position(field,badge);
  assert.equal(badge.hidden,false);
  assert.equal(badge.style.left,"364px");
  for(const [type,value] of [["email","test@example.com"],["password","example"],["text","012345"]]){
    Object.assign(field,{type,value});
    env.position(field,badge);
    assert.equal(badge.style.left,"364px");
  }
  control=true;
  env.position(field,badge);
  assert.equal(badge.style.left,"326px");
  control=false;
  field.value="x".repeat(40);
  env.position(field,badge);
  assert.equal(badge.style.left,"406px");
});

function consolePair(picker){
  class Input {
    constructor(type,label){
      Object.assign(this,{type,labels:[{textContent:label}],value:"",autocomplete:"off",
        isConnected:true,parentElement:group});
    }
    closest(){return null}
    matches(){return false}
    hasAttribute(){return false}
    getAttribute(){return null}
    checkVisibility(){return true}
    getBoundingClientRect(){return {width:152,height:24}}
    dispatchEvent(){}
  }
  const group={closest(){return null}};
  const user=new Input("text","Username"),pass=new Input("password","Password");
  const fields=[user,pass],window={};
  const env=vm.createContext({window,top:window,URL,Event,HTMLInputElement:Input,
    __rpTarget:{name:"inline",href:tab.url,input:fields[picker]},location:{origin,href:tab.url},
    addEventListener(){},document:{visibilityState:"visible",querySelectorAll:()=>fields}});
  vm.runInContext(load("form"),env);
  return {user,pass,fields,bind:()=>env.rustPassForm(origin,"token",null,picker==null?null:"inline"),
    fill:()=>env.rustPassForm(origin,"token",{login:"fake",password:"example"})};
}
test("labelled console pair binds from either icon and toolbar without prior training",()=>{
  for(const picker of [0,1,null]){
    const h=consolePair(picker);
    const result=h.bind();
    assert.equal(result.kind||result,"login");
    assert.equal(h.fill(),true);
    assert.deepEqual([h.user.value,h.pass.value],["fake","example"]);
  }
});
test("console pair rejects ambiguous or changed controls before writing either value",()=>{
  for(const change of [
    h=>h.fields.push(h.user),
    h=>h.pass.parentElement={},
    h=>h.user.labels[0].textContent="API token",
    h=>h.pass.autocomplete="new-password",
    h=>h.user.autocomplete="one-time-code",
    h=>h.pass.hasAttribute=k=>k==="form",
    h=>h.fields.reverse()
  ]){
    const h=consolePair(0);
    assert.equal(h.bind().kind,"login");
    change(h);
    assert.equal(h.fill(),false);
    assert.equal(h.user.value+h.pass.value,"");
  }
});

test("OTP ring follows the supplied period, expires once and clears on edit",()=>{
  const src=load("inline");
  const input={value:"012345",isConnected:true};
  const props={};
  const button={style:{setProperty(k,v){props[k]=v}},classList:{add(){},remove(){}},setAttribute(){}};
  let now=100000, next;
  const events={};
  const env=vm.createContext({mode:"auto",allowed:()=>true,Date:{now:()=>now},
    badges:new Map([[input,button]]),schedule(){},addEventListener(k,fn){events[k]=fn},
    setTimeout(fn){next=fn},clearTimeout(){}});
  vm.runInContext(src.slice(src.indexOf("const timers="),src.indexOf("let measure;")),env);
  env.__rpOtpTimer(input,{period:60000,expires:130000});
  assert.equal(props["--left"],"50%");
  now=127000;
  next();
  assert.equal(props["--ink"],"#ffbb60");
  now=131000;
  const last=next;
  next=null;
  last();
  assert.equal(props["--left"],"0%");
  assert.equal(next,null);
  assert.equal(button.title,"RustPass · Code expired");
  events.input({target:input});
  assert.equal(button.title,"RustPass");
});

test("OTP preview rolls over per account without rebuilding the selection",()=>{
  let now=44000,tick;
  const node=()=>({style:{},setAttribute(){},append(child){this.child=child}});
  const ctx=vm.createContext({document:{createElement:node},Date:{now:()=>now},
    setTimeout(fn){tick=fn},clearTimeout(){tick=null}});
  vm.runInContext(load("countdown"),ctx);
  const clock=ctx.rustPassCountdown();
  const a=node(),b=node(),c=node();
  clock.add(a,45);
  clock.add(b,30);
  clock.add(c,undefined);
  clock.start();
  const ring=a.child;
  assert.equal(ring.child.textContent,"1s");
  assert.equal(ring.child.style.color,"#ffbb60");
  assert.equal(b.child.child.textContent,"16s");
  assert.equal(c.child,undefined);
  now=45000;
  tick();
  assert.equal(a.child,ring);
  assert.equal(ring.child.textContent,"45s");
  assert.equal(ring.child.style.color,"#36f3d2");
  assert.equal(b.child.child.textContent,"15s");
  clock.reset();
  assert.equal(tick,null);
});

test("only OTP selections request a period and never preview a code",async()=>{
  for(const kind of ["otp","login"]){
    const h=harness();
    h.env.browser.scripting.executeScript=async()=>[{frameId:0,result:{kind,shape:"form"}}];
    h.env.connection.channel.call=async(action,request)=>{
      assert.equal(action,"get-database-entries");
      assert.equal(request.includeOtpPeriod,kind==="otp"?true:undefined);
      return {success:"true",hash:pair.hash,entries:[{...a,otpPeriod:45,otp:"private-code"}]};
    };
    await h.list();
    const row=h.messages[0].entries[0];
    assert.equal(row.otpPeriod,kind==="otp"?45:undefined);
    assert.equal(row.otp,undefined);
  }
});

test("a recent selection outranks history only for the next step in this tab",()=>{
  const {env}=harness();
  let now=0;
  env.Date={now:()=>now};
  const first=(field,tabId=1,site=origin,identity=pair)=>{
    const rows=[a,b];
    env.prioritizeStep(tabId,site,identity,field,rows);
    return rows[0];
  };
  const start=()=>env.noteStep(1,origin,pair,"username",b);
  start();
  assert.equal(first("username"),a);
  assert.equal(first("password",2),a);
  assert.equal(first("password"),b);
  env.noteStep(1,origin,pair,"password",b);
  assert.equal(first("otp"),b);
  env.noteStep(1,origin,pair,"otp",b);
  assert.equal(first("otp"),a);
  start();
  assert.equal(first("password",1,origin+":9443"),a);
  assert.equal(first("password"),a);
  start();
  assert.equal(first("otp",1,origin,{...pair,id:"different"}),a);
  start();
  assert.equal(first("otp",1,origin,{...pair,hash:"different"}),a);
  start();
  env.pruneFlows("locked");
  assert.equal(first("password"),a);
  start();
  now=120001;
  assert.equal(first("password"),a);
});
