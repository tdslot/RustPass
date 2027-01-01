"use strict";
// Stand-in for a successful sign-in. This fixture never submits or stores a login.
const form=document.querySelector("form");
const result=document.getElementById("result");
const reset=()=>{
  delete form.dataset.rustpassLab;
  result.textContent="";
};
form.addEventListener("input",reset);
form.addEventListener("reset",reset);
form.addEventListener("submit",event=>event.preventDefault());
document.getElementById("success").onclick=()=>{
  reset();
  const [user,pass]=form.elements;
  if (!user.value || !user.validity.valid || !pass.value) {
    result.textContent="Enter a test email and password first.";
    return;
  }
  form.dataset.rustpassLab="success";
  result.textContent="Open RustPass in the toolbar to review this test login.";
};
