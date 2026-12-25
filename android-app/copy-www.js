// Copies the web app (repo root) into www/ for the Android build
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(__dirname, 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out);
const files = ['index.html', 'app.js', 'parser.js', 'store.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'xlsx.mini.min.js', 'barcode-ponyfill.js', 'zxing_reader.wasm', 'qrcode.js', 'desk.html'];
for (const f of files) fs.copyFileSync(path.join(root, f), path.join(out, f));
console.log('copied', files.length, 'files to www/');
