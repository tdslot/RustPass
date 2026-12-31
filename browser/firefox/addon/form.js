"use strict";

// This function runs in Firefox's isolated world, only in the selected top frame.
function rustPassForm(origin, token, credentials) {
  if (window !== top || location.origin !== origin || document.visibilityState !== "visible") return false;
  const marker = "__rustPassDocument";
  if (!credentials) {
    if (!globalThis[marker]) addEventListener("pagehide", () => { delete globalThis[marker]; }, {once:true});
    globalThis[marker] = {token, href:location.href};
    return true;
  }
  const binding = globalThis[marker];
  delete globalThis[marker];
  if (binding?.token !== token || binding.href !== location.href) return false;

  function visible(field) {
    return !field.disabled && !field.readOnly && !field.closest("[inert], [hidden]") &&
      field.checkVisibility({opacityProperty:true, visibilityProperty:true}) &&
      field.getBoundingClientRect().width > 4 && field.getBoundingClientRect().height > 4;
  }
  const passwords = [...document.querySelectorAll('input[type="password" i]')].filter(visible);
  if (passwords.length !== 1 || passwords[0].autocomplete.includes("new-password")) return false;
  const password = passwords[0], form = password.form;
  if (!form || new URL(form.action || location.href).origin !== origin ||
      [...form.elements].some(field => field.hasAttribute("formaction")) || password.value) return false;
  const users = [...form.elements].filter(field => field instanceof HTMLInputElement &&
    ["text","email","tel"].includes(field.type) && visible(field));
  if (users.length !== 1 || (users[0].value && users[0].value !== credentials.login)) return false;
  const user = users[0];
  // Both assignments happen before notifying the page. Never click or submit.
  user.value = credentials.login;
  password.value = credentials.password;
  for (const field of [user,password]) {
    field.dispatchEvent(new Event("input",{bubbles:true}));
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }
  return true;
}
if (typeof module !== "undefined") module.exports = rustPassForm;
