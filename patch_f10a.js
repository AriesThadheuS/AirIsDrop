'use strict';
var fs = require('fs');
var pbh = fs.readFileSync('public/js/payment-buttons-handler.js', 'utf8');
// The existing code already builds returnUrl with backticks — replace the loginUrl line
var parts = pbh.split('/login.html?redirect=');
if (parts.length === 2) {
  // Find the end of that backtick expression
  var afterParts = parts[1].split("}';\n");
  if (afterParts.length >= 2) {
    var replacement = "F10 FIX: direct signup redirect\n        const signupUrl = '/signup.html?plan=' + encodeURIComponent(planId);\n        const loginUrl = signupUrl;\n        // was: '/login.html?redirect=" + afterParts[0] + "}'";
    pbh = parts[0] + replacement + "\n" + afterParts.slice(1).join("}';\n");
    fs.writeFileSync('public/js/payment-buttons-handler.js', pbh, 'utf8');
    console.log('F10a: redirect to signup applied');
  } else {
    console.log('F10a SKIP: tail not found');
  }
} else {
  console.log('F10a SKIP: login redirect not found');
}