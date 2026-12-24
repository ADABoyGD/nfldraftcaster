// Decode base64-encoded JPG assets at build time.
// The GitHub connector snapshot push is UTF-8 only, so binary assets are
// stored in the repo as .jpg.b64 text and materialized here during the
// Vercel build. Output JPGs are byte-identical to the originals.
const fs = require('fs');
const path = require('path');

const assetsDir = path.join(__dirname, '..', 'assets');
let count = 0;
for (const name of fs.readdirSync(assetsDir)) {
  if (!name.endsWith('.jpg.b64')) continue;
  const b64 = fs.readFileSync(path.join(assetsDir, name), 'utf8').replace(/\s+/g, '');
  const out = path.join(assetsDir, name.slice(0, -4));
  fs.writeFileSync(out, Buffer.from(b64, 'base64'));
  count++;
  console.log('decoded', path.basename(out));
}
if (count === 0) {
  console.error('No .jpg.b64 assets found');
  process.exit(1);
}
console.log(`Decoded ${count} asset(s).`);
