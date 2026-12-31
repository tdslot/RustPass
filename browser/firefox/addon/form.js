"use strict";

// Isolated top frame only. Bind the exact controls before asking for credentials.
function rustPassForm(origin, token, credentials) {
  if (window !== top || location.origin !== origin || document.visibilityState !== "visible") return false;
  const marker = "__rustPassDocument";
  function visible(field) {
    return !field.disabled && !field.readOnly && !field.closest("[inert], [hidden]") &&
      field.checkVisibility({opacityProperty:true, visibilityProperty:true}) &&
      field.getBoundingClientRect().width > 4 && field.getBoundingClientRect().height > 4;
  }
  function inspect() {
    const inputs = [...document.querySelectorAll("input")].filter(visible);
    const has = (field,kind) => field.autocomplete.split(/\s+/).includes(kind);
    const passwords = inputs.filter(f => f.type==="password" && !has(f,"one-time-code"));
    const codes = inputs.filter(f => has(f,"one-time-code") && ["number","text","tel","password"].includes(f.type));
    if (passwords.length>1 || codes.length>1 || passwords.some(f=>has(f,"new-password"))) return;
    const explicit = inputs.filter(f=>["email","text","tel"].includes(f.type) && has(f,"username"));
    const form = (passwords[0] || codes[0] || explicit[0])?.form;
    if (!form || new URL(form.action || location.href).origin !== origin ||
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
  const current=inspect();
  if (!credentials) {
    if (!globalThis[marker]) addEventListener("pagehide",()=>{delete globalThis[marker];},{once:true});
    globalThis[marker]={token,href:location.href,current};
    return current?.kind || "none";
  }
  const binding=globalThis[marker];
  delete globalThis[marker];
  if (binding?.token!==token || binding.href!==location.href || !current ||
      binding.current?.kind!==current.kind ||
      current.fields.some((f,i)=>f!==binding.current.fields[i])) return false;
  const values = current.kind==="login" ? [credentials.login,credentials.password] :
    [current.kind==="username" ? credentials.login : credentials[current.kind]];
  if (values.some((value,i)=>typeof value!=="string" || !value ||
      (current.fields[i].value && current.fields[i].value!==value))) return false;
  current.fields.forEach((f,i)=>{f.value=values[i];});
  for (const field of current.fields) {
    field.dispatchEvent(new Event("input",{bubbles:true}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }
  return true;
}
if (typeof module !== "undefined") module.exports = rustPassForm;
