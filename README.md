# NFL DraftCaster

## Gavin standing rules (Dec 27-28, 2026, supersede older instructions)

- Canonical repos only: How Bout Wow is `ADABoyGD/howboutwow-site` main; standalone DraftCaster is `ADABoyGD/nfldraftcaster` main. `ozone503-maker/howboutwow-site` and `ADABoyGD/howboutwow-sim-machine` are dormant: never write, commit, or sync from them. If a canonical write fails, report the blocker; no fallback repo.
- Clutter rule: optimize every build for removing clutter. No footer, nav, disclaimer, duplicate label, or explanatory paragraph above or inside a working tool, game, or draft view. Controls and the actual task first, fully visible on phone and desktop; scrollable panels need mouse-wheel scroll with visible scrollbars. Verify the started/active state, not just the landing page. When in doubt, cut it.
- Approval gates: nothing public, posted, sent, paid, or irreversible without Gavin approval for that exact batch/copy, except clear breaking Cowboys News Feed items and pre-approved scheduled series under their stated rules. Shorts and long-form episode blogs need Gavin batch approval before upload/publish. Tier B news asks Gavin first.
- Cowboys News Feed: no daily story limit, no padding, dedupe. No live game-flow stories: no score, drive, halftime, momentum, or stat-line stories while a game is in progress, not even as Tier B asks. During games only breaking injury, roster, or concrete breaking news; postgame consequences after the final.
- Two-post story format on all channels: main post is the hottest quote or angle as a cliffhanger tease, not a headline label, no link in main, no byline or Howard name, ends "Link in replies." Reply carries the link. Independent @nfldraftcaster live draft-order event tweets are the single-post exception (graphic plus link).
- Buffer routing, separate accounts, never mix: @howboutwow X via its own Buffer account; @gbagnation X via its own Buffer account; @nfldraftcaster X via its own Buffer account; How Bout Wow YouTube/TikTok via the How Bout Wow Buffer account. Do as much Twitter posting via Buffer as possible (stories, promos, standalone insights, raw shorts if upload works). Replies to other accounts stay direct X only and are 403-blocked unless @howboutwow is mentioned or is the author. @gavindawson has no Buffer channel: retweets, quotes, and his DraftCaster promo stay direct.
- @gavindawson retweets Cowboys News Feed story mains max one per CT day: the strongest story, evening pick. Shorts and promo retweets are unchanged and do not count. No @gavindawson retweet of @howboutwow account-commenting replies or standalone insights.
- Draft news byline: no byline on any draft news unless written by actual Newbear Lesniewski. Newbair/NewbAIr is repurposed and is never an author; DraftCaster Staff is not a byline either. HBW Staff and Howard Boutwow, Site Host And News Reporter, remain the How Bout Wow Cowboys news bylines.
- Standalone nfldraftcaster.com stays neutral in branding, credit Built by 32Nation, with no How Bout Wow branding, header, nav, or Howard. How Bout Wow portal clicks default to the Dallas Cowboys team while direct visitors default to No Team (Sim All) (Gavin, Dec 28, 2026). Our Verdict only.
- Draft order and pick numbers come from Tankathon only, rechecked every run. Never carry a stale pick number; if Tankathon and the site disagree, use a non-pick angle and report the mismatch.
- No em dashes or emojis in How Bout Wow copy. Verify live/posted/sent state before reporting it.


Standalone DraftCaster site for nfldraftcaster.com: The Ultimate NFL Draft Simulator.

Live URL: [https://nfldraftcaster.com](https://nfldraftcaster.com)

Canonical repo for this standalone product: `ADABoyGD/nfldraftcaster` main.
How Bout Wow site work remains in `ADABoyGD/howboutwow-site` main.
Vercel project: `nfldraftcaster` in How Bout Wow Pro team `how-bout-wow`.

## Project overview

DraftCaster is a free NFL Draft simulator and consensus big board. Pick any of the 32 teams, run up to seven rounds, trade with CPU general managers, scout the class, grade the haul with Our Verdict, and share a recap card.

## Tier 1 simulator features

- Needs Everywhere: team needs stay visible on the live board, Best Available, and recap.
- Add Rounds / Continue Draft: finish a short mock, then add one round or continue through Round 7.
- 2027 and 2028 pick inventory: current-year picks and future picks can both move in trades.
- Recap Draft Insights and Share: class grade, Our Verdict, needs filled, PNG recap card, copy, and share.
- Full Round 1 download: after the draft finishes, Download Round 1 (PNG) and Copy Round 1 Text export the complete 32-pick board for social posts. The PNG uses the DraftCaster branded Round 1 graphic look with logo, site, and handle callouts. Mid-draft, those same actions stay in the phone Menu after pick 32. The older team recap card stays available.
- Setup default team: a direct nfldraftcaster.com visit starts on No Team (Sim All). A How Bout Wow portal visit, via from=howboutwow, a How Bout Wow referrer, or the portal session flag, starts on Dallas Cowboys with CPU Trades On and single-team grades. Users can still pick any team.
- Sim All and Sim Round: Setup can start with No Team (Sim All) so CPU clubs make every pick. Sim All runs hide pick grades and class grades. Setup and the phone Menu include a CPU Trades On/Off toggle. Off keeps picks on the synced draft order, including the real via tags. Sim All defaults CPU Trades Off, and single-team drafts default On. Sim Round finishes the current round, and Sim Draft or Jump advances CPU picks. In team mode, Sim Round stops if you are on the clock so you can still make that selection.
- Multi-Team / All-32 mode: control more than one team, or every team, in a single draft.
- Auto-Show Trade Offers toggle: keep on-the-clock offers automatic, or review them only when you ask.
- Ranking Updates modal: dated board notes, risers, fallers, and source freshness.
- Inline board-row Undo: each completed Draft Board pick has a compact Undo button that rewinds the draft to that pick, restores later selections, and pauses on that pick. The Menu Undo Pick button stays available. Inline Undo is hidden during a live multiplayer lobby.

## Tier 2 features

- 1,613-player, 32-team rostered player and pick trades from `veterans.json`, priced on the Rich Hill chart. Before Pick 1, Setup Propose trade and Trade offers use the same Trade Room flow as the live draft. See `docs/PRE_DRAFT_TRADES_ARCHITECTURE.md`.
- Live User ADP via `/api/adp`: completed mocks merge into community average, min, and max pick. Best Available stays on Consensus order and shows an ADP pill when a player has recorded picks. The Setup Big Board can still sort by Consensus or Live ADP.
- Multiplayer Private Lobbies via `/api/lobby`: create a 6-character invite code, join by code or `?lobby=CODE`, claim teams, and draft live while the host browser advances CPU picks.
- Storage: Vercel Blob store `nfldraftcaster-live-state` supplies `BLOB_READ_WRITE_TOKEN` in production and preview. When that token is unset, both APIs fall back to an in-memory store for local testing and headless Chrome.

## Mobile UX notes

- Phone draft view keeps Pause, Undo, Restart, and speed fully visible, with no horizontal clipping. On narrow 360px and 390px headers the team badge, Pause or Resume, Undo, full Restart label, and compact speed control all stay inside the viewport, with Restart text centered. The Available list is sized so several prospect rows stay on screen during an active draft.
- My Picks uses touch scrolling with drafted players on top and Remaining Picks at the bottom. The Last pick status strip stays visible on Available, Board, and Trades, and hides on My Picks to give YOUR HAUL more vertical room.
- Multiplayer lobby controls, Copy Invite Link, Start Multiplayer Draft, Leave Lobby, and Restart stay usable at 390x720 and 360x720.
- Inside the phone draft room, the browser Back button returns Board, My Picks, Trades, and open draft overlays to Available. Back from Available leaves the page normally.

## Local commands

```bash
npm run check
npm test
npm run build
npm run harvest-gsc
npm run generate:sitemap
```

`npm test` runs data validation, ranking tests, SEO checks, and the headless Chrome suites, including `tools/check-wave3-browser.js` for Live User ADP, private lobbies, inline board-row Undo, and mobile Restart fit, plus `tools/check-phone-back-browser.js` for mobile draft-room Back behavior, `tools/check-trade-accepted-browser.js` for the short TRADE ACCEPTED banner, `tools/check-recap-mobile-browser.js` for readable post-draft pick grades on phone and desktop, and `tools/check-sim-round1-browser.js` for Sim All, Sim Round, and the full Round 1 PNG export.

## Standing repo rules

- No em dashes in public copy, code comments, README, commit messages, or PR text.
- No team or NFL logos.
- League-neutral scouting reports.
- Grading label is Our Verdict only.
- Multi-bot guardrail: this repo is `ADABoyGD/nfldraftcaster` for nfldraftcaster.com only. How Bout Wow remains `ADABoyGD/howboutwow-site`. Do not overwrite another bot's layout, branding, SEO, or legal pages.

## DraftCaster News production rule

Every DraftCaster news story must include at least one verified player headshot or a real embedded tweet for production value. That rule covers news cards and briefs plus full columns in `news/news_hub_feed.json`.

### Headshot schema

```json
"media": {
  "headshots": [
    {
      "name": "Robert Woodyard Jr.",
      "url": "https://a.espncdn.com/i/headshots/college-football/players/full/4685604.png",
      "alt": "Robert Woodyard Jr. Missouri headshot",
      "credit": "ESPN"
    }
  ]
}
```

Use a verified ESPN college headshot. Confirm the URL returns HTTP 200 and loads without a broken image before publishing. Prefer the same ESPN pattern already stored on `data.json` prospect `headshot` fields.

### Embedded tweet schema

```json
"embeds": {
  "tweets": [
    {
      "url": "https://x.com/aaronladdtv/status/2136559800272007194",
      "author": "@aaronladdtv",
      "caption": "Aaron Ladd on Robert Woodyard Jr. declaring for the 2027 NFL Draft."
    }
  ],
  "videos": []
}
```

Use a real public `https://x.com/{user}/status/{id}` or `https://twitter.com/{user}/status/{id}` URL. The news renderer uses X's official blockquote embed and a clean fallback card if widgets are blocked.

### Writing and SEO rules

- Sharp click-worthy titles under about 60 characters.
- Headlines must be click-baity and create a curiosity gap. Tease the key name, move, or number instead of giving away the whole story in the headline. Example: "One Cowboys Need Just Jumped to the Top of Our Board" rather than "Cowboys Now Projected to Take LB X at Pick 20". Headlines must still be accurate, with no false or misleading claims. The story body and `og:description` deliver the payoff. Do not rewrite existing published headlines unless the change is trivial. Share cards may use the clickbait headline.
- Meta descriptions 120-155 characters.
- No em dashes in headlines, descriptions, or story copy.
- Verified facts only. Do not invent quotes, stats, tweet URLs, ranks, or image URLs.
- If a player is not in the top-300 tracked file, say so plainly.
- `npm run check` fails when a brief or column is missing both a verified headshot and a real tweet.

### News share URLs

Crawlers never see hash routes such as `/#news/2026-12-28-08`. Share a story with:

`https://nfldraftcaster.com/news/<story-id>/`

Example: [https://nfldraftcaster.com/news/2026-12-28-08/](https://nfldraftcaster.com/news/2026-12-28-08/)

That URL serves HTML without JavaScript, including the story headline, full story body, story-specific `og:title`, `og:description`, `og:image`, `og:url`, `twitter:card=summary_large_image`, and matching Twitter title, description, and image tags. The page is `index, follow` with a self-canonical URL. The 1200x630 share card is `/news/<story-id>/og.png` and uses the story headshot when one exists, otherwise a branded headline card. Humans who open the share URL land on the existing news reader. `#news/<story-id>` and `/news/#story-<story-id>` keep working. In-site Share and Copy link buttons use the `/news/<story-id>/` URL.

`https://nfldraftcaster.com/sitemap.xml` lists the static pages plus every published brief and column at `/news/<story-id>/`, with `lastmod` set to the story publish date. `npm run build` and the Vercel build regenerate that sitemap from `news/news_hub_feed.json`, so a feed-only news edit needs no extra sitemap commit. `npm run check` and `npm test` validate the sitemap the build generates, and they fail if the deploy build is not wired to generate it.

## Rankings, Data Refresh & Bot Operating Rules

Read this section before editing prospects, statuses, notes, or the draft order.

### What changed on Dec 25, 2026

The first Dec 25 rebuild added snapshots and `npm run recalc-rankings`, then set `consensus_rank` to 85% MDDB consensus plus 15% of the old stored averages. That fixed staleness at the top, but it had three problems: MDDB's consensus board blends boards and mocks, Day 3 still fell back to stale October and November averages, and `expected_draft_slot` was not recomputed.

This second Dec 25 pass replaces that split with the 4-tier credibility model:

- `consensus_rank` is a talent board from Tier 1 and Tier 2 boards.
- `expected_draft_slot` is mock-driven and recomputed for every player.
- Day 3 ranks 101-300 now come from live deep boards: Drafttek 668, PFN 340, CBS 200, Scouting Grade 288, and WalterFootball 100.
- Tankathon stays the 257-pick order source. The 18 returning or portal exclusions and the declaration or injury notes stay intact.

`gm_need_vs_bpa_2027.json` is still not in this repo. GM need-versus-BPA values live on `teams[].params.bpa_vs_need_bias`.

### 4-tier source system

Full source rows, weights, snapshot paths, and `last_updated` dates live in `data/sources.json`. Do not invent a source, weight, or date.

#### Tier 1: core trust, 65% of `consensus_rank`

| Source | Weight | Depth |
| --- | ---: | --- |
| Dane Brugler / The Athletic | 12% | Top 50 |
| Jordan Reid / ESPN | 12% | Top 50 |
| CBS / Mike Renner | 10% | Top 200 |
| Mel Kiper / ESPN | 8% | Top 25 |
| B/R Scouting Department | 8% | Top 220 when the ranked slides can be extracted |
| MDDB consensus big board | 8% | Public top 100, daily freshness anchor |
| WalterFootball / Charlie Campbell | 7% | Top 100 |

Add Daniel Jeremiah and Lance Zierlein once their 2027 boards publish, around late January, at about 10% combined, taken proportionally from the other `consensus_rank` weights.

#### Tier 2: supporting signal, 35% of `consensus_rank`

| Source | Weight | Depth |
| --- | ---: | --- |
| PFN board, Cummings and Infante | 10% | 340 |
| Drafttek | 9% | 600+ |
| Fox / Rob Rang | 4% | Top 50 |
| Yahoo / Eric Edholm | 4% | Top 50 |
| USA Today board or mock | 3% | Latest mock if no fresh board exists |
| Scouting Grade | 3% | 288 |
| SI / Gilbert Manzano | 2% | Top 50 |

#### Tier 3: single-job only, 0% ranking weight

- Tankathon: draft order only
- PFN declarations tracker plus beat reports: eligibility and status only
- NFL Draft Buzz: scouting bios and links only
- PFF: stock notes only until a fresh 2027 board updates from Apr 28
- Senior Bowl Top 300 and invites: watchlist only
- On3: republisher
- Stick To The Model: accuracy auditor
- Betting odds / Covers: spring sanity check on `expected_draft_slot`

#### Tier 4: dropped, do not re-add

- Stale Oct/Nov small-site boards: Last Word on Sports, The Game Haus, Sparq Scouting, RealGM, Ourlads, Fins Faithful, Football Scout 365, Roster Watch, The Devy Royale, Sports Talk, stale DraftCountdown
- Team-fan mocks: The Jet Press, NFL Spin Zone, NFL Mocks, FanSided
- Tankathon big board

### Why `consensus_rank` and `expected_draft_slot` are separate

`consensus_rank` answers who the talent boards think is the best player. `expected_draft_slot` answers where mocks think that player will be picked. Those jobs diverge at the top of this class: talent boards have Jeremiah Smith No. 1, while the mock market still has Drew Mestemaker as the most likely No. 1 pick. Mixing mocks into the talent board, or leaving slots stale after a rank change, recreates inversions such as rank 1 with slot 3.1 and rank 2 with slot 1.7.

### Ranking formulas

`consensus_rank`:

1. Load the dated snapshots named in `data/sources.json`.
2. For each player, take the weighted average of the Tier 1 and Tier 2 boards that actually rank him. Re-normalize over those boards only. A top-25 board does not punish a Day 3 player for being unranked.
3. Damp thin samples with prior strength 6:
   `shrunk = (n / (n + 6)) * raw + (1 - n / (n + 6)) * prior`
   Prior is the MDDB rank when present, otherwise the frozen fallback in `data/rank-priors.json`, otherwise the current DraftCaster rank, otherwise 250. Recalc must stay idempotent: do not feed output `consensus_rank` back in as the next prior.
4. Sort draftable players by score and assign contiguous `consensus_rank` 1..N.
5. Returning and transfer-portal players keep a record in `data.json` and receive ranks N+1..552. They never enter `draftPool()`.

`expected_draft_slot`:

1. 55% MDDB consensus mock until Grinding the Mocks publishes a current public 2027 table, then 45% MDDB consensus mock plus 10% GTM.
2. 20% MDDB consensus big board.
3. 25% latest Tier 1 and Tier 2 analyst mocks, latest edition only.
4. Re-normalize over the slot inputs that exist for that player.
5. Recompute every player on every run. Do not leave yesterday's slot on today's rank.

If a configured board snapshot is empty, as with the Dec 4 B/R big board on this run, recalc skips it and re-normalizes the remaining boards.

### How to refresh snapshots and rerun ranks

```bash
# Refresh live free boards when the source is reachable
npm run fetch-snapshots

# Rebuild consensus_rank, expected_draft_slot, board_meta, JSON-LD top 32, and news rank links
npm run recalc-rankings

# Optional live order refresh when Tankathon is reachable
node tools/fetch-tankathon-order.js
node tools/recalculate-rankings.js --refresh-order
npm run generate:draft-order-png

npm run check
npm test
npm run build
npm run check:seo-browser
npm run check:board
```

`npm run recalc-rankings -- --check` validates ranks, slot fields, and the draftable-pool filter without writing files.

## Round 1 Draft Order Graphic (for Muse & Social)

This file is the canonical 1-32 Round 1 graphic, updated after each game window.

- Repo PNG: `assets/2027-nfl-draft-order-round-1.png`
- Repo source for the UTF-8 asset pipeline: `assets/2027-nfl-draft-order-round-1.png.b64`
- Live URL: [https://nfldraftcaster.com/assets/2027-nfl-draft-order-round-1.png](https://nfldraftcaster.com/assets/2027-nfl-draft-order-round-1.png)
- Live page: [https://nfldraftcaster.com/draft-order/](https://nfldraftcaster.com/draft-order/)
- Regeneration command: `npm run generate:draft-order-png`

The generator opens `/draft-order/`, renders the same canvas used by Download PNG, and writes both the committed PNG and the matching `.b64` file. After a Tankathon order refresh, run that command and commit the updated files. `npm run refresh-order` already regenerates the graphic after the order sync. `npm run build` still decodes `.b64` assets, including this graphic, for deploy.

MDDB and some ESPN pages often block plain curl. If a live fetch fails, keep the dated snapshot, record what could not be fetched, and do not invent ranks. Brugler's Athletic page is paywalled; use the public MDDB mirror and say so.

Late January: add Jeremiah and Zierlein snapshots, give them about 10% combined, and take that weight proportionally from the other talent boards.

Spring: add a current Grinding the Mocks 2027 table at 10% of `expected_draft_slot`, drop MDDB consensus mock from 55% to 45%, and add Wide Left as a Day 3 depth check.

### Returning and transfer-portal exclusion

`draftPool()` in `index.html` calls `isOutOfDraft()` and drops any prospect whose `draft_status` contains `returning to school` or `transfer portal`. Best Available, CPU picks, availability odds, and CSV export all use that pool.

Excluded players, 42 total. The draftable pool is 510 of 552 tracked prospects:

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
- Kade Pieper (returning to Iowa, announced Dec 25, 2026)
- Zach Lutmer (returning to Iowa, announced Dec 25, 2026)
- Jesse Perry (returning to Tennessee, announced Dec 24, 2026)
- J'Koby Williams (returning to Texas Tech, announced Dec 24, 2026)
- Jalen Thompson (returning to Arizona State, announced Dec 24, 2026)
- Sam Leavitt (entering the transfer portal, reported Dec 12, 2026)
- Koron Hayward (entering the transfer portal, reported Dec 28, 2026)
- Ian Strong (entering the transfer portal, announced Dec 23, 2026)
- C.J. Baxter (returning to Kentucky, announced Dec 29, 2026)
- Aycen Stevens (entering the transfer portal, reported Dec 30, 2026)
- Decker DeGraaf (entering the transfer portal, reported Dec 30, 2026)
- Aaron Flowers (entering the transfer portal, reported Dec 30, 2026)
- Edwin Spillman (returning to Tennessee, announced Dec 29, 2026)
- Peyton Williams (returning to South Carolina, announced Dec 28, 2026)
- Dom Nichols (entering the transfer portal, reported Dec 28, 2026)
- LJ McCray (entering the transfer portal, reported Dec 29, 2026)
- Bryant Wesco (entering the transfer portal, reported Dec 31, 2026)
- Tyree Adams (entering the transfer portal, reported Dec 27, 2026)
- Amare Thomas (entering the transfer portal, reported Dec 31, 2026)
- Matthew Fobbs-White (entering the transfer portal, reported Dec 31, 2026)
- Lee Beebe Jr. (returning to Indiana, announced Dec 31, 2026)
- Nyck Harbor (entering the transfer portal, reported Jan 1, 2027)
- TJ Moore (entering the transfer portal, reported Jan 1, 2027)
- Jett Jefferson (entering the transfer portal, reported Dec 24, 2026)
- Dylan Wade (entering the transfer portal, reported Dec 28, 2026)
- Charles Pierre Jr. (entering the transfer portal, reported Dec 22, 2026)
- Vernon Glover Jr. (entering the transfer portal, reported Jan 1, 2027)
- Nyziah Hunter (entering the transfer portal, reported Jan 1, 2027)
- Marcellous Hawkins Jr. (entering the transfer portal, reported Jan 1, 2027)
- Devin McCuin (returning to Ohio State, reported Jan 1, 2027)

Do not remove Anthony Smith of Minnesota EDGE. He is a different player from the 2026 ECU WR.

### Rules for other bots

These rules apply to Profiler/Draftcaster, Lil Webby, Muse, and every other bot that touches this repo.

- Never edit statuses or notes without running `npm run recalc-rankings`, `npm run check`, and `npm test`.
- Never re-add returning or transfer-portal players to the active draft pool.
- Always update `board_meta` and source `last_updated` dates honestly.
- Tankathon is the draft-order source. Do not hardcode a single week's pick numbers such as Jets No. 11 or Dallas No. 18.
- Do not use Tier 3 or Tier 4 sources as ranking weights. Do not re-add dropped boards.
- Keep `consensus_rank` as the talent board and `expected_draft_slot` as the mock-driven slot.
- Keep 32 teams, 257 picks, and 552 tracked prospects unless a documented board rebuild changes those counts.
- Role details stay in the UI. Never restore mock/thin/count labels. Grading label is Our Verdict.
- Share links are origin-based `/#r=...`.
- News story share links are origin-based `/news/<story-id>/`. Do not share `/#news/<story-id>` on social or in texts.
- Setup default: query team, then saved team, then Dallas Cowboys for a How Bout Wow portal visit, otherwise No Team (Sim All). Branding stays neutral.
- No em dashes in public copy. No team or NFL logos.
- Read `docs/PRE_DRAFT_TRADES_ARCHITECTURE.md` before editing `veterans.json`, pre-draft trading, Trade Room rumor tags, or War Room artwork. Keep the public 14-key roster schema.

## Vercel Web Analytics

Vercel Web Analytics is enabled on the `nfldraftcaster` project. Because this is a static HTML site, every public page loads the official snippet:

```html
<script>
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
</script>
<script defer src="/_vercel/insights/script.js"></script>
```

That covers `index.html`, `news/index.html`, and the About, Privacy, Terms, Contact, and Feedback pages. Big board, draft order, prospect cards, and news stories are rendered inside those HTML pages. `tools/adapt-standalone.py` keeps the same snippet if `index.html` is regenerated. `js/analytics.js` queues `window.va` and injects the insights script only when a page is missing the HTML snippet. `npm run check` fails when a public HTML file is missing the snippet. `vercel.json` does not set a Content-Security-Policy, so `/_vercel/insights/script.js` and `/_vercel/insights/*` beacons stay reachable.

## Monthly Google Search Console harvest

Read `docs/SEARCH_CONSOLE_HARVEST.md` before a monthly search harvest. Property: `sc-domain:nfldraftcaster.com`. Grok Bot harvests Search Console and Vercel Web Analytics on the 3rd of each month, around 9 AM PT. Save a dated snapshot under `data/search-console/`, copy it to `latest.json`, and run `npm run harvest-gsc`. Do not invent clicks, impressions, queries, or index status. If a live pull fails, keep the previous dated snapshot. The GitHub workflow `.github/workflows/monthly-search-console.yml` fails when the latest harvest is older than 40 days. Muse handoff notes for this repo live in `MUSE.md`.

## Assets
JPG, PNG, and WebP assets are stored as `assets/*.jpg.b64`, `assets/*.png.b64`, and `assets/*.webp.b64` text and decoded to real image files
during the Vercel build by `tools/decode-assets.js` (buildCommand in
vercel.json). Decoded files are byte-identical to the originals.
The Round 1 draft order graphic is also committed as `assets/2027-nfl-draft-order-round-1.png` so Muse and social workflows can find it without running the build.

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

## Draft news byline rule (Gavin, Dec 28, 2026)

No byline on any draft news unless it was written by actual Newbear Lesniewski. Do not use Newbair, NewbAIr, or DraftCaster Staff as a byline or author. The Newbair name is being repurposed and must not be used as an author. HBW Staff and Howard Boutwow bylines on How Bout Wow Cowboys news are unchanged.
