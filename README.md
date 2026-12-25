# NFL DraftCaster

Standalone DraftCaster site for nfldraftcaster.com: The Ultimate NFL Draft Simulator.

Canonical repo for this standalone product: `ADABoyGD/nfldraftcaster` main.
How Bout Wow site work remains in `ADABoyGD/howboutwow-site` main.
Vercel project: `nfldraftcaster` in How Bout Wow Pro team `how-bout-wow`.

## Rankings, Data Refresh & Bot Operating Rules

Read this section before editing prospects, statuses, notes, or the draft order.

### What changed on Dec 25, 2026

Commit `897cb47` on Dec 24 updated status notes for 27 players and left `consensus_rank` and `avg_big_board` stale. The Dec 25 rebuild:

- Added `data/sources.json`, dated snapshots, and `tools/recalculate-rankings.js`.
- Recalculated `consensus_rank` from the live NFL Mock Draft Database consensus plus damped board and mock averages.
- Refreshed all 257 picks from live Tankathon after Week 16 Thursday. 137 pick owners changed, including 8 first-round slots.
- Marked 12 returning or transfer-portal players out of the draftable pool. They stay in `data.json` for history and scouting.
- Standardized vague declaration strings, marked Sebastian Cheeks, David Olano, and Tyler White declared, and added Isaac Brown's Dec 19 ACL surgery note.
- Replaced brittle Week 15 pick checks in `tools/validate-data.js` with structural Tankathon snapshot checks.

`gm_need_vs_bpa_2027.json` is still not in this repo. GM need-versus-BPA values live on `teams[].params.bpa_vs_need_bias`.

### Source tiers

| Tier | Source | Role |
| --- | --- | --- |
| Primary | NFL Mock Draft Database consensus, updated daily | Market anchor for `consensus_rank` |
| Primary | Stored multi-board and mock averages on each prospect | Secondary signal after damping |
| Order only | Tankathon full 7-round order | Pick order and ownership only |
| Declarations | PFN declarations tracker plus verified beat reports | Status and eligibility only |
| Nerfed | Tankathon big board | Background only. Lags about 6 days, about 173 deep, omits Arch Manning |
| Background | NFL Draft Buzz | Bios and links only. Never a ranking weight |
| Background | PFF | Stock notes only unless a full PFF rebuild is explicit |
| Damped | Thin Day 3 samples of 1 or 2 boards | Shrink toward the consensus prior |

Full source rows, weights, exclude reasons, and `last_updated` dates live in `data/sources.json`.

### Ranking and Day 3 damping formula

1. Look up the MDDB consensus rank from `data/snapshots/mddb-consensus-2026-12-25.json`.
2. Damp thin samples with prior strength 6:
   `shrunk = (n / (n + 6)) * raw + (1 - n / (n + 6)) * prior`
   Prior is the MDDB rank when present, otherwise the previous DraftCaster rank, otherwise 250.
3. Local average = `0.65 * damped avg_big_board + 0.35 * damped avg_mock`.
4. If an MDDB rank exists: `score = 0.85 * MDDB rank + 0.15 * local average`.
   Otherwise `score = local average`.
5. Sort draftable players by score and assign contiguous `consensus_rank` 1..N.
6. Returning and transfer-portal players keep a record in `data.json` and receive ranks N+1..308. They never enter `draftPool()`.

Jesse Perry is the worked example: raw `avg_big_board` 82.5 from 2 of 23 boards cannot keep him near pick 82. The Dec 25 MDDB player page ranks him 140, and damping holds him on Day 3.

### Returning and transfer-portal exclusion

`draftPool()` in `index.html` calls `isOutOfDraft()` and drops any prospect whose `draft_status` contains `returning to school` or `transfer portal`. Best Available, CPU picks, availability odds, and CSV export all use that pool.

Dec 25 excluded players:

- Quincy Rhodes Jr. (returning per his Dec 15 post / Dec 25 tracker)
- Mario Craver
- Omarion Miller
- Bryce Hawthorne
- DJ Vonnahme
- Jayden Jackson
- Wendell Gregory
- Alex McLaughlin
- DJ Hicks
- Ansel Din-Mbuh
- C.J. Fite
- Corey Myrick

Do not remove Anthony Smith of Minnesota EDGE. He is a different player from the 2026 ECU WR.

### Commands every bot must run

When updating prospects, statuses, notes, or draft order:

```bash
# Optional live order refresh when Tankathon is reachable
node tools/fetch-tankathon-order.js

# Rebuild consensus_rank, board_meta, JSON-LD top 32, and news rank links
npm run recalc-rankings

# If the order snapshot changed
node tools/recalculate-rankings.js --refresh-order

npm run check
npm test
npm run build
npm run check:seo-browser
npm run check:board
```

`npm run recalc-rankings -- --check` validates ranks and the draftable-pool filter without writing files.

MDDB often blocks plain curl with Cloudflare. If a live consensus fetch fails, keep the dated snapshot, record what could not be fetched, and do not invent ranks.

### Rules for other bots

These rules apply to Profiler/Draftcaster, Lil Webby, Muse, and every other bot that touches this repo.

- Never edit statuses or notes without running `npm run recalc-rankings`, `npm run check`, and `npm test`.
- Never re-add returning or transfer-portal players to the active draft pool.
- Always update `board_meta` and source `last_updated` dates honestly.
- Tankathon is the draft-order source. Do not hardcode a single week's pick numbers such as Jets No. 11 or Dallas No. 18.
- Do not use Tankathon's big board, NFL Draft Buzz, or PFF as ranking weights.
- Keep 32 teams, 257 picks, and 308 tracked prospects unless a documented board rebuild changes those counts.
- Role details stay in the UI. Never restore mock/thin/count labels. Grading label is Our Verdict.
- Share links are origin-based `/#r=...`.
- Neutral all-32 default: query team, saved team, How Bout Wow referrer Dallas, otherwise No. 1 pick team.
- No em dashes in public copy. No team or NFL logos.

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
