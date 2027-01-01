"use strict";

// Isolated top frame only. Bind the exact controls before asking for credentials.
function rustPassForm(origin, token, credentials, picker, learned, timing) {
  if (window !== top || location.origin !== origin || document.visibilityState !== "visible") return false;
  const marker = "__rustPassDocument";
  function visible(field) {
    return !field.disabled && !field.readOnly && !field.closest("[inert], [hidden]") &&
      field.checkVisibility({opacityProperty:true, visibilityProperty:true}) &&
      field.getBoundingClientRect().width > 4 && field.getBoundingClientRect().height > 4;
  }
  // Firefox can expose an empty property for a declared one-time-code.
  const autocomplete=f=>(f.getAttribute?.("autocomplete") ?? f.autocomplete ?? "").toLowerCase();
  function inspect() {
    const inputs = [...document.querySelectorAll("input")].filter(visible);
    const has = (field,kind) => autocomplete(field).split(/\s+/).includes(kind);
    const passwords = inputs.filter(f => f.type==="password" && !has(f,"one-time-code"));
    const codes = inputs.filter(f => has(f,"one-time-code") && ["number","text","tel","password"].includes(f.type));
    if (passwords.length>1 || codes.length>1 || passwords.some(f=>has(f,"new-password"))) return;
    const explicit = inputs.filter(f=>["email","text","tel"].includes(f.type) && has(f,"username"));
    const form = (passwords[0] || codes[0] || explicit[0])?.form;
    if (!form) {
      // Legacy consoles sometimes use two labelled controls without a form.
      // Only bind a single unambiguous pair in the same local container.
      const editable=inputs.filter(f=>!["button","submit","reset","image","checkbox","radio"].includes(f.type));
      const [user,password]=editable;
      if (editable.length!==2 || !password || password!==passwords[0] || codes.length ||
          !["text","email"].includes(user.type) || password.value ||
          editable.some(f=>f.form || f.hasAttribute("form") || f.hasAttribute("formaction") ||
            f.matches(":disabled") || has(f,"new-password"))) return;
      const group=f=>f.closest("label")?.parentElement || f.parentElement;
      const container=group(user);
      if (!container || container!==group(password) || container===document.body ||
          container===document.documentElement || container.closest("form")) return;
      const named=(f,pattern)=>[f.name,f.id,f.getAttribute("aria-label"),
        ...Array.from(f.labels||[],label=>label.textContent)]
        .some(s=>s && pattern.test(s.trim()));
      if (!has(user,"username") && !named(user,/^(user[ _-]?(name|id)?|login|account|e-?mail)\s*:?$/i)) return;
      if (!has(password,"current-password") && !named(password,/^(password|passwd|pwd)\s*:?$/i)) return;
      return {kind:"login",fields:[user,password],container};
    }
    if (new URL(form.action || location.href).origin !== origin ||
        [...form.elements].some(f=>f.hasAttribute("formaction"))) return;
    const users = inputs.filter(f=>f.form===form && ["email","text","tel"].includes(f.type) &&
      !has(f,"one-time-code"));
    if (users.length>1) return;
    const user=users[0], password=passwords[0], code=codes[0];
    if (password) {
      if (password.value) return;
      if (user) return {kind:"login",fields:[user,password]};
      if (has(password,"current-password")) return {kind:"password",fields:[password]};
    } else if (code && !code.value) {
      return {kind:"otp",fields:[code]};
    } else if (!code && explicit.length===1 && user===explicit[0] && !user.value) {
      return {kind:"username",fields:[user]};
    }
  }
  const previous=globalThis[marker];
  if (credentials) {
    picker=previous?.picker;
    learned=previous?.learned;
  }
  const target=picker && globalThis.__rpTarget;
  const input=target?.input;
  const role=target?.role || learned;
  let shape;
  let current;
  if (picker) {
    if (target?.name!==picker || target.href!==location.href || !(input instanceof HTMLInputElement) ||
        !input.isConnected || !visible(input) || input.matches(":disabled")) return false;
    const form=input.form;
    if (form && (new URL(form.action||location.href).origin!==origin ||
        [...form.elements].some(f=>f.hasAttribute("formaction")))) return false;
    const fields=[...(form?.elements||document.querySelectorAll("input"))]
      .filter(f=>f instanceof HTMLInputElement && visible(f));
    const tags=autocomplete(input).split(/\s+/);
    if (tags.includes("new-password") || fields.some(f=>autocomplete(f).split(/\s+/).includes("new-password")))
      return false;
    shape=JSON.stringify([form?.id,form?.name,fields.indexOf(input),
      fields.slice(0,50).map(f=>[f.type,f.id,f.name,autocomplete(f)].map(v=>v?.slice(0,80)))]);
    if (role) {
      const allowed={username:["text","email","tel"],password:["password"],otp:["number","text","tel","password"]};
      if (!Object.hasOwn(allowed,role) || !allowed[role].includes(input.type) || input.value ||
          (tags.includes("one-time-code") && role!=="otp") ||
          (tags.includes("current-password") && role!=="password")) return false;
      current={kind:role,fields:[input]};
    } else {
      current=inspect();
      if (!current?.fields.includes(input)) current=undefined;
    }
  } else current=inspect();
  if (!credentials) {
    if (!globalThis[marker]) addEventListener("pagehide",()=>{delete globalThis[marker];},{once:true});
    globalThis[marker]={token,href:location.href,current,picker,learned,shape};
    if (picker) return {kind:current?.kind||"none",shape,role};
    return current?.kind || "none";
  }
  const binding=globalThis[marker];
  delete globalThis[marker];
  if (binding?.token!==token || binding.href!==location.href || binding.shape!==shape || !current ||
      binding.current?.kind!==current.kind || binding.current.container!==current.container ||
      current.fields.some((f,i)=>f!==binding.current.fields[i])) return false;
  const values = current.kind==="login" ? [credentials.login,credentials.password] :
    [current.kind==="username" ? credentials.login : credentials[current.kind]];
  if (values.some((value,i)=>typeof value!=="string" || !value ||
      (current.fields[i].value && current.fields[i].value!==value))) return false;
  if (current.kind==="otp" && timing && timing.expires<=Date.now()) return false;
  current.fields.forEach((f,i)=>{f.value=values[i];});
  for (const field of current.fields) {
    field.dispatchEvent(new Event("input",{bubbles:true}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }
  if (current.kind==="otp" && timing && current.fields[0].value===values[0])
    globalThis.__rpOtpTimer?.(current.fields[0],timing);
  return true;
}
if (typeof module !== "undefined") module.exports = rustPassForm;
