"use strict";
// The local training fixture is the only page with a known success signal.
// A page script cannot start a review by dispatching a synthetic click.
(()=>{
  if (window!==top || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/(index\.html)?$/.test(location.href)) return;
  window.addEventListener("click",async event=>{
    if (!event.isTrusted || event.target!==document.getElementById("success") ||
        document.visibilityState!=="visible") return;
    const form=event.target.form;
    if (form?.dataset.rustpassLab!=="success") return;
    const marker=crypto.randomUUID();
    globalThis.__rpDemoClick=marker;
    const status=document.getElementById("result");
    try {
      const response=await browser.runtime.sendMessage({orbitReview:marker});
      if (status && form.dataset.rustpassLab==="success" && globalThis.__rpDemoClick===marker) {
        status.textContent=({
          opened:"Test sign-in successful.",
          badge:"Open the marked RustPass icon to review your login.",
          skipped:"No change suggested. The login is unchanged or has no unique form match.",
          muted:"Login suggestions are off for this site.",
          setup:"Enable Save and update logins in Firefox under Vault settings → Browsers.",
        })[response] || "Open RustPass to check your test vault connection.";
      }
    } catch { if (status) status.textContent="Check the RustPass connection and try again."; }
  });
})();
