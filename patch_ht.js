var fs = require('fs');
var src = fs.readFileSync('public/js/hand_tracking.js', 'utf8');
var cnt = 0;
// Replace all localStorage.getItem('airisdrop_token') with sessionStorage-first fallback
var oldTok = "localStorage.getItem('airisdrop_token')";
var newTok  = "(sessionStorage.getItem('airisdrop_token') || localStorage.getItem('airisdrop_token'))";
while (src.indexOf(oldTok) >= 0) {
  src = src.replace(oldTok, newTok);
  cnt++;
}
fs.writeFileSync('public/js/hand_tracking.js', src, 'utf8');
console.log('hand_tracking.js: ' + cnt + ' localStorage reads updated');