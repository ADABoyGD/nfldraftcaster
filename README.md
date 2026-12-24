# NFL DraftCaster

Standalone DraftCaster site for nfldraftcaster.com: The Ultimate NFL Draft Simulator.

Canonical repo for this standalone product: `ADABoyGD/nfldraftcaster` main.
How Bout Wow site work remains in `ADABoyGD/howboutwow-site` main.
Vercel project: `nfldraftcaster` in How Bout Wow Pro team `how-bout-wow`.

## Data rules
- Draft order/pick copy source: Tankathon.
- Validate 32 teams, 257 picks, 308 prospects, Dallas No. 18 via Green Bay and Jets No. 11 via Dallas until Tankathon changes.
- Role details in UI; never restore mock/thin/count labels. Grading label is Our Verdict.
- Share links are origin-based `/#r=...`.
- Neutral all-32 default: query team, saved team, How Bout Wow referrer Dallas, otherwise No. 1 pick team.

Run `node tools/validate-data.js` and `node tools/check-seo.js` before deploy. After `npm run build`, `node tools/check-seo-browser.js` checks desktop and mobile pages in headless Chrome.

## Assets
JPG assets are stored as `assets/*.jpg.b64` text and decoded to real JPGs
during the Vercel build by `tools/decode-assets.js` (buildCommand in
vercel.json). Decoded files are byte-identical to the originals.
