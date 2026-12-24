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

Run `node tools/validate-data.js` before deploy.

## Assets
JPG assets are stored as `assets/*.jpg.b64` text and decoded to real JPGs
during the Vercel build by `tools/decode-assets.js` (buildCommand in
vercel.json). Decoded files are byte-identical to the originals.

## Gavin clutter rule, read before every build

Gavin is pissed off about constant clutter cleanup he has to remind every bot about. Optimize every build for removing clutter, not adding more of it.

- Mobile draft view: draft controls first. No footer, site nav, disclaimer, promo, explanation, or other non-draft clutter above the simulator once a draft starts.
- Footer belongs at the bottom only. In the full-screen phone draft layout, hide the site footer entirely; the bottom draft tabs are the navigation there.
- Pause and Restart must be fully visible on a phone, never clipped, squeezed off-screen, or pushed past the edge.
- Before calling mobile work done, verify the actual started-draft phone layout, not just the landing/setup screen. Check for anything sitting above the draft controls that does not help run the draft, and remove it.
- When in doubt, cut it. A clean draft screen beats another box, banner, paragraph, or link row.

## Branding
Gavin supplied new DraftCaster art Dec 24, 2026. Canonical variants:
`assets/draftcaster-brand.jpg` full art, `assets/draftcaster-logo.jpg`
header/recap logo, `assets/draftcaster-og.jpg` social card,
`assets/draftcaster-icon.jpg` favicon. Recap/share cards must carry the
logo prominently plus NFLDRAFTCASTER.COM and the war room tagline.
