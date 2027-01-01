"use strict";
// Stand-in for a successful sign-in. This fixture never submits or stores a login.
const form=document.querySelector("form");
const result=document.getElementById("result");
const reset=()=>{
  delete form.dataset.rustpassLab;
  result.textContent="";
};
const user=document.getElementById("orbit-email");
const pass=document.getElementById("orbit-password");
form.addEventListener("input",event=>{
  if (event.target===user || event.target===pass) reset();
});
form.addEventListener("reset",reset);
form.addEventListener("submit",event=>event.preventDefault());
document.getElementById("success").onclick=()=>{
  reset();
  if (!user.value || !user.validity.valid) {
    result.textContent="Enter a valid test email, such as admin2@example.com.";
    return;
  }
  if (!pass.value) {
    result.textContent="Enter a made-up password for this test.";
    return;
  }
  form.dataset.rustpassLab="success";
  result.textContent="Test sign-in successful. Open RustPass in the toolbar and choose “Review login from test form”.";
};
