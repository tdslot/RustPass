"use strict";
(()=>{
  if (window!==top || globalThis.__rpInstalled ||
      !(location.protocol==="https:" || (location.protocol==="http:" &&
        ["localhost","127.0.0.1","[::1]"].includes(location.hostname)))) return;
  const host=document.createElement("div");
  host.style.cssText="all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important";
  const root=host.attachShadow({mode:"closed"});
  const css=`
    *{box-sizing:border-box;font:14px system-ui;color:#effff9}
    [hidden]{display:none!important}
    button,input{border-radius:8px;border:none;padding:9px;background:#083d34;color:#26f3ce}
    button{cursor:pointer;font-weight:600}
    button:focus-visible,input:focus{outline:2px solid #19f2ce;outline-offset:-2px}
    .badge,.menu{pointer-events:auto;position:fixed;box-shadow:0 3px 16px #00181355}
    .badge{width:30px;height:30px;padding:5px;display:grid;place-items:center}
    .badge.timed{border-radius:50%;background:conic-gradient(var(--ink) var(--left),#275349 0)}
    .badge.timed svg{background:#06352e;border-radius:50%;width:25px;height:25px;padding:4px;position:absolute;inset:2.5px}
    .menu{z-index:1}
    .menu{width:min(390px,calc(100vw - 20px));background:#011b18;border:1px solid #387266;
      border-radius:14px;overflow:auto;overscroll-behavior:contain;box-shadow:0 14px 40px #0006}
    header,footer{display:flex;align-items:center;justify-content:space-between;background:#062823;padding:10px 14px}
    header{font-weight:700;font-size:17px}
    footer,small,.hint{color:#b5d5cd;font-size:12px;overflow-wrap:anywhere}
    main{padding:12px}input{width:100%;background:#062823;color:white;border:1px solid #39766a}
    .hint{margin:10px 2px}.list{max-height:185px;overflow:auto}
    .list button{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:none}
    .list button[aria-selected=true],button:hover{background:#0a493f}
    strong{font-weight:650;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    b{display:grid;place-items:center;background:#12554a;color:#88ffea;width:30px;height:30px;border-radius:8px}
    @media(prefers-reduced-motion:no-preference){.badge{animation:appear .14s ease-out}@keyframes appear{from{opacity:0}}}
  `;
  try {
    const sheet=new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets=[sheet];
  } catch {
    const style=document.createElement("style");
    style.textContent=css;
    root.append(style);
  }
  function node(tag,parent,text,cls){
    const el=document.createElement(tag);
    if(cls) el.className=cls;
    el.textContent=text;
    parent.append(el);
    return el;
  }
  const panel=node("div",root,"","menu");
  panel.hidden=true;
  const header=node("header",panel,"RustPass");
  const status=node("small",header,"");
  const main=node("main",panel,"");
  const query=node("input",main,"");
  query.placeholder="Search this site";
  query.setAttribute("aria-label",query.placeholder);
  query.autocomplete="off";
  query.spellcheck=false;
  const hint=node("div",main,"","hint");
  hint.setAttribute("aria-live","polite");
  const list=node("div",main,"","list");
  list.setAttribute("role","listbox");
  const unlock=node("button",main,"Unlock in RustPass");
  node("footer",panel,"↑ ↓ Navigate      ·      Enter Fill      ·      Esc Close");
  let port,input,entries=[],field,index,mode="auto",raf;
  const badges=new Map();
  // Firefox can expose an empty property for a declared one-time-code.
  const autocomplete=f=>(f.getAttribute?.("autocomplete") ?? f.autocomplete ?? "").toLowerCase();
  const allowed=f=>f instanceof HTMLInputElement && !f.disabled && !f.readOnly &&
    /^(text|tel|email|number|password)$/.test(f.type) && !autocomplete(f).includes("new-password") &&
    f.getClientRects().length>0 &&
    (f.checkVisibility?f.checkVisibility({opacityProperty:true,visibilityProperty:true}):
      getComputedStyle(f).visibility==="visible");
  function placePanel(){
    if(panel.hidden) return;
    if(!input?.isConnected || !allowed(input) || globalThis.__rpTarget?.href!==location.href) return close();
    const r=input.getBoundingClientRect();
    if(r.bottom<0 || r.top>innerHeight) return close();
    const below=innerHeight-r.bottom-16, above=r.top-16;
    const up=below<305 && above>below;
    panel.style.maxHeight=Math.max(0,up?above:below)+"px";
    panel.style.left=Math.max(10,Math.min(r.left,innerWidth-panel.offsetWidth-10))+"px";
    panel.style.top=(up?r.top-7-panel.offsetHeight:r.bottom+7)+"px";
  }
  // Only timing metadata is kept. Editing, clearing or replacing an input
  // ends its countdown. Never start a new cycle for an expired code.
  const timers=new Map();
  function stopTimer(f){
    const timer=timers.get(f);
    if(!timer) return;
    clearTimeout(timer.id);
    timers.delete(f);
    const button=badges.get(f);
    if(button){
      button.classList.remove("timed");
      button.title="RustPass";
      button.setAttribute("aria-label","Choose a RustPass login");
    }
    schedule();
  }
  globalThis.__rpOtpTimer=(f,{expires,period})=>{
    stopTimer(f);
    if(!f.value || mode==="hidden" || !(period>0)) return;
    const timer={};
    timers.set(f,timer);
    function tick(){
      if(!f.isConnected || !f.value || !allowed(f) || mode==="hidden") return stopTimer(f);
      const left=Math.max(0,expires-Date.now());
      const button=badges.get(f);
      if(button){
        button.classList.add("timed");
        button.style.setProperty("--left",Math.min(100,left/period*100)+"%");
        button.style.setProperty("--ink",left<=5000?"#ffbb60":"#19f2ce");
        button.title=left ? "RustPass · Code expires in "+Math.ceil(left/1000)+" s" : "RustPass · Code expired";
        button.setAttribute("aria-label",button.title);
      }
      if(left || !button) timer.id=setTimeout(tick,Math.min(left||500,250));
    }
    schedule();
    tick();
  };
  addEventListener("input",e=>stopTimer(e.target),true);
  addEventListener("reset",e=>setTimeout(()=>{
    for(const f of timers.keys()) if(f.form===e.target && !f.value) stopTimer(f);
    schedule();
  },0),true);
  addEventListener("pagehide",()=>{for(const f of timers.keys()) stopTimer(f)});
  let measure;
  function position(f,button){
    const r=f.getBoundingClientRect();
    const y=Math.round(r.top+(r.height-30)/2);
    const free=(x,y)=>x>=2 && y>=2 && x+32<=innerWidth && y+32<=innerHeight &&
      [2,15,28].every(a=>[3,15,27].every(b=>{
        // Layers behind the input cannot obscure it. Ignore our own shadow
        // host when rechecking the same position after a layout change.
        const hit=document.elementsFromPoint(x+a,y+b).find(el=>el!==host);
        return hit===f || hit?.contains(f) || hit===document.body || hit===document.documentElement;
      }));
    let point;
    if(mode!=="outside" && r.height>=36){
      // Measure rendered text locally. Never draw or measure a password.
      const style=getComputedStyle(f);
      const px=value=>parseFloat(value)||0;
      const left=r.left+px(style.paddingLeft)+px(style.borderLeftWidth);
      const right=r.right-px(style.paddingRight)-px(style.borderRightWidth);
      const masked=f.type==="password" && f.value.length>0;
      const text=masked?"":f.value||f.placeholder;
      const length=masked?f.value.length:text.length;
      measure??=document.createElement("canvas").getContext("2d");
      measure.font=style.font || style.fontSize+" "+style.fontFamily;
      const width=(masked ? length*Math.max(measure.measureText("•").width,px(style.fontSize)*0.7)
        : measure.measureText(text).width)+length*Math.max(0,px(style.letterSpacing))+Math.abs(px(style.textIndent));
      const rtl=style.direction==="rtl";
      const align=style.textAlign;
      const end=align==="right" || align===(rtl?"start":"end");
      const start=align==="center"?(left+right-width)/2:end?right-width:left;
      for(const gap of [6,44,82]){
        const x=Math.round(r.right-gap-30);
        if(x-r.left<72) break;
        if((!length || x>=start+width+8 || x+38<=start) && free(x,y)){point=[x,y];break;}
      }
    }
    if(!point && mode!=="inside")
      point=[[r.right+6,y],[r.left-36,y],[r.right-30,r.top-34]]
        .find(([x,y])=>free(x,y));

    button.hidden=!point;
    if(point){
      button.style.left=point[0]+"px";
      button.style.top=point[1]+"px";
    }
  }
  function refresh(){
    raf=0;
    const all=[...document.querySelectorAll("input")].filter(allowed);
    const passwordForms=new Set(all.filter(f=>f.type==="password").map(f=>f.form));
    const candidates=all.filter(f=> mode!=="hidden" &&
      (timers.has(f) || f.type==="password" || /username|one-time-code/.test(autocomplete(f)) ||
       (["text","email","tel"].includes(f.type) && passwordForms.has(f.form))));
    for(const [f,button] of badges) if(!candidates.includes(f)){
      stopTimer(f);button.remove(); badges.delete(f); observer.unobserve(f);
    }
    if((candidates.length || port) && !host.isConnected) document.documentElement.append(host);
    for(const f of candidates){
      if(!badges.has(f)){
        const button=node("button",root,"","badge");
        const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
        svg.setAttribute("viewBox","0 0 24 24");
        svg.setAttribute("width","20");
        svg.setAttribute("height","20");
        const path=document.createElementNS(svg.namespaceURI,"path");
        path.setAttribute("d","M6 13a7 7 0 1 1 12 0l3 9H3ZM10 11a3 3 0 1 1 4 0l1 6H9Z");
        path.setAttribute("fill-rule","evenodd");
        path.setAttribute("fill","#5bf3d4");
        svg.append(path);
        button.append(svg);
        button.title="RustPass";
        button.setAttribute("aria-label","Choose a RustPass login");
        button.onclick=e=>{if(e.isTrusted) port && input===f?close():open(f)};
        badges.set(f,button);observer.observe(f);
      }
      position(f,badges.get(f));
    }
    placePanel();
  }
  function schedule(){if(!raf) raf=requestAnimationFrame(refresh)}
  const observer=new ResizeObserver(schedule);
  new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true,
    attributes:true,attributeFilter:["hidden","disabled","readonly","class","style","type","autocomplete"]});
  for(const event of ["scroll","resize","focusin","input","pageshow"]) addEventListener(event,schedule,true);
  const preview=globalThis.rustPassCountdown();
  function clear(){
    preview.reset();
    entries=[]; list.replaceChildren(); query.value="";
    query.hidden=unlock.hidden=true;
  }
  function close(){
    const previous=port;
    port=undefined;
    delete globalThis.__rpTarget;
    previous?.disconnect();
    clear(); panel.hidden=true;
  }
  function select(i){
    index=i;
    [...list.children].forEach((row,n)=>row.setAttribute("aria-selected",String(i===n)));
    const row=list.children[i];
    if(row) row.scrollIntoView({block:"nearest"});
  }
  function render(){
    preview.reset();
    list.replaceChildren();
    const rows=entries.filter(e=>e.title.toLowerCase().includes(query.value.toLowerCase().trim()));
    hint.textContent=location.origin+" · "+(rows.length?rows.length+(rows.length===1?" match":" matches"):"No matching accounts");
    for(const entry of rows.slice(0,50)){
      const row=node("button",list,"");
      row.setAttribute("role","option");
      node("b",row,entry.title.slice(0,1).toUpperCase());
      node("strong",row,entry.title || "Untitled");
      if(field==="otp") preview.add(row,entry.otpPeriod);
      node("span",row,({otp:"Fill code",username:"Fill username",password:"Fill password"})[field]||"Fill");
      row.onmouseenter=()=>select([...list.children].indexOf(row));
      row.onclick=e=>{if(e.isTrusted) choose(entry.uuid)};
      row.dataset.uuid=entry.uuid;
    }
    preview.start();
    placePanel();select(0);
  }
  function choose(fill){
    if(fill && port && globalThis.__rpTarget?.href===location.href && panel.isConnected && !panel.hidden && document.hasFocus() &&
        entries.some(e=>e.uuid===fill))
      port.postMessage({fill});
  }
  function receive(msg){
    if(globalThis.__rpTarget?.href!==location.href) return close();
    if(msg.event==="entries"){
      entries=msg.entries;
      field=msg.field;
      query.hidden=false;
      render();
      query.focus({preventScroll:true});
    } else if(msg.event==="filled"){close();schedule()}
    else if(msg.event==="busy"){hint.textContent="Checking connection. Try again."}
    else if(msg.event){
      clear();
      hint.textContent=({noform:"Right-click the field and choose a RustPass field type.",
        confirm:"Filling… Check RustPass if approval is required.",disabled:"Search is disabled for this pairing.",
        cancelled:"Request declined.",expired:"Page changed. Reopen RustPass."})[msg.event] || "Open the RustPass toolbar for details.";
    } else if(msg==="connected"){status.textContent="● Connected";status.style.color="#5bf3d4"}
    else {
      clear();
      status.style.color="#ffc063";
      status.textContent=msg==="locked"?"Locked":"Waiting";
      unlock.hidden=msg!=="locked";
      hint.textContent=msg==="locked"?"Vault locked":msg==="requested"?"Continue in RustPass":"Check the RustPass toolbar.";
    }
    placePanel();
  }
  function open(f,role){
    close();
    if(!allowed(f) || document.hidden) return;
    input=f;
    if(!host.isConnected) document.documentElement.append(host);
    const name="inline:"+crypto.randomUUID();
    globalThis.__rpTarget={name,input,role,href:location.href};
    panel.hidden=false;
    status.textContent="Checking";
    hint.textContent=location.origin;
    placePanel();
    const current=port=browser.runtime.connect({name});
    current.onMessage.addListener(msg=>{if(current===port) receive(msg)});
    current.onDisconnect.addListener(()=>{if(current===port){port=undefined;close()}});
  }
  query.oninput=render;
  unlock.onclick=e=>{if(e.isTrusted) port?.postMessage("unlock")};
  root.addEventListener("keydown",e=>{
    if(!e.isTrusted || !port) return;
    e.stopPropagation();
    const n=list.children.length;
    if(e.key==="Escape"){close();input.focus();return}
    if(!n || e.target!==query || e.isComposing) return;
    if(e.key==="Enter"){e.preventDefault();choose(list.children[index]?.dataset.uuid)}
    if(["ArrowUp","ArrowDown"].includes(e.key)){
      e.preventDefault();select((index+n+(e.key==="ArrowUp"?-1:1))%n);
    }
  });
  addEventListener("pointerdown",e=>{if(port && e.target!==host) close()},true);
  addEventListener("pagehide",close);
  addEventListener("hashchange",close);
  addEventListener("popstate",close);
  addEventListener("keydown",e=>{if(port && e.isTrusted && e.key==="Escape") close()},true);
  document.addEventListener("visibilitychange",()=>{if(document.hidden) close()});
  browser.runtime.onMessage.addListener(msg=>{
    if(msg?.checkIcons){
      refresh();
      const visible=[...badges.values()].filter(button=>{
        const r=button.getBoundingClientRect();
        return !button.hidden && r.width>=24 && document.elementFromPoint(r.x+15,r.y+15)===host;
      }).length;
      return Promise.resolve({mode,fields:badges.size,visible});
    }
    if(msg?.target!=null && ["username","password","otp"].includes(msg.role))
      open(browser.menus.getTargetElement(msg.target),msg.role);
  });
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area==="local" && changes.position){mode=changes.position.newValue;schedule()}
  });
  globalThis.__rpInstalled=true;
  browser.storage.local.get("position").then(r=>{mode=r.position||"auto"}).catch(()=>{}).finally(schedule);
})();
