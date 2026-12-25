// Copies the web app (repo root) into www/ for the Android build
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(__dirname, 'www');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out);
const files = ['index.html', 'app.js', 'parser.js', 'store.js', 'manifest.webmanifest', 'logo.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
  'fonts/atkinson-next-400.woff2', 'fonts/atkinson-next-700.woff2', 'fonts/atkinson-mono-400.woff2', 'fonts/atkinson-mono-700.woff2', 'fonts/OFL.txt',
  'vendor/input-switch-polyfill.js', 'vendor/input-switch-polyfill.css', 'vendor/input-switch-polyfill.LICENSE', 'vendor/focusgroup-polyfill.mjs',
  'xlsx.mini.min.js', 'barcode-ponyfill.js', 'zxing_reader.wasm', 'qrcode.js', 'desk.html'];
for (const f of files) { fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true }); fs.copyFileSync(path.join(root, f), path.join(out, f)); }
console.log('copied', files.length, 'files to www/');
