"use strict";

// One clock per picker. Only public timing metadata is needed before selection.
globalThis.rustPassCountdown = function () {
  const rings=[];
  let timer;
  function tick(){
    const now=Date.now();
    for(const {ring,label,period} of rings){
      const left=period-now%period;
      const seconds=Math.ceil(left/1000);
      const color=left<=5000?"#ffbb60":"#36f3d2";
      ring.style.background="conic-gradient("+color+" "+(100*left/period)+"%,#29564d 0)";
      label.style.color=color;
      const text=seconds+"s";
      if(label.textContent!==text){
        label.textContent=text;
        ring.title="Code changes in "+seconds+" s";
        ring.setAttribute("aria-label",ring.title);
      }
    }
    timer=setTimeout(tick,250);
  }
  function add(parent,seconds){
    if(!Number.isSafeInteger(seconds) || seconds<=0 || !Number.isSafeInteger(seconds*1000)) return;
    const ring=document.createElement("span");
    const label=document.createElement("span");
    const size=Math.max(32,16+String(seconds).length*8);
    ring.style.cssText="display:grid;flex:none;place-items:center;border-radius:50%;width:"+size+"px;height:"+size+"px";
    label.style.cssText="display:grid;place-items:center;width:calc(100% - 5px);height:calc(100% - 5px);border-radius:50%;background:#062823;font:650 11px system-ui;font-variant-numeric:tabular-nums";
    ring.append(label);
    parent.append(ring);
    rings.push({ring,label,period:seconds*1000});
  }
  function reset(){
    clearTimeout(timer);
    rings.length=0;
  }
  return {add,reset,start(){if(rings.length) tick()}};
};
