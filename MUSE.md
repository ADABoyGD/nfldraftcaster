# Muse handoff for DraftCaster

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


Read this file first when Muse works in `ADABoyGD/nfldraftcaster` for nfldraftcaster.com.

Repo rules live in `AGENTS.md`, `README.md`, and `docs/PRE_DRAFT_TRADES_ARCHITECTURE.md`. Those files stay the source of truth if anything here drifts. Rankings weights, snapshot paths, and refresh commands stay in `README.md` and `data/sources.json`.

The main `howboutwow.com` daily job lives in `MUSE.md` in `ADABoyGD/howboutwow-site`. DraftCaster is maintained only in this repo. How Bout Wow site work stays in `ADABoyGD/howboutwow-site`.

## Standing Rules & Active Routines (as of Dec. 27, 2026)

- Every DraftCaster news story, including briefs and columns in `news/news_hub_feed.json`, must include at least one verified player headshot or a real embedded tweet. `npm run check` enforces that rule.
- News headlines must be click-baity and create a curiosity gap. Tease the key name, move, or number instead of giving away the whole story. Headlines must stay accurate. The body and `og:description` deliver the payoff. Do not rewrite existing published headlines unless the change is trivial.
- Share news stories with `https://nfldraftcaster.com/news/<story-id>/`, not the hash URL. Example: `https://nfldraftcaster.com/news/2026-12-28-08/`. The share card is `/news/<story-id>/og.png`.
- The sitemap at `https://nfldraftcaster.com/sitemap.xml` includes every published story URL. The deploy build regenerates it from `news/news_hub_feed.json`. If you commit a feed locally, run `npm run generate:sitemap` and commit `sitemap.xml`. `npm run check` fails when a story URL is missing.
- Every public HTML page must keep the Vercel Web Analytics snippet that queues `window.va` and loads `/_vercel/insights/script.js`. Do not add a Content-Security-Policy or rewrite that blocks `/_vercel/insights/*`.
- Trade-value formulas stay private. Never publish valuation formulas, multipliers, weights, age curves, or dead-cap math in this repo. Keep the public 14-key `veterans.json` schema.
- No em dashes in public copy. No team or NFL logos. Grading label is Our Verdict only.
- After any status, note, prospect, or order edit, run `npm run recalc-rankings`, `npm run check`, `npm test`, and `npm run build`. Never put returning or transfer-portal players back into `draftPool()`.
- Canonical Round 1 draft order graphic for Muse and social: repo PNG `assets/2027-nfl-draft-order-round-1.png`, live URL `https://nfldraftcaster.com/assets/2027-nfl-draft-order-round-1.png`. After each game window order sync, run `npm run generate:draft-order-png` and commit the updated PNG and `.b64`. This file is the canonical 1-32 Round 1 graphic.

### Active bot routines

- Draftcaster bot: 3x daily news sweeps at 7 AM, 12 PM, and 6 PM CT. Twice-weekly Monday and Thursday PFF Premium plus SumerSports draft updates. Newbear CFB email watch at `1newbear@gmail.com`. Milestone trade-value PRs in 2027.
- Grok Bot: rankings freshness check every 2 days. Monthly Google Search Console plus Vercel Web Analytics harvest on the 3rd of each month, around 9 AM PT. Follow `docs/SEARCH_CONSOLE_HARVEST.md`. Save `data/search-console/harvest-YYYY-MM-DD.json` and `latest.json`, then run `npm run harvest-gsc`. Do not invent Search Console metrics.

## Recent Changes Shipped (Dec. 25 to Dec. 27, 2026)

Work below is from Grok Bot, @Draftcaster, and @howboutwow.com unless noted.

### Rankings and pool

- 4-tier source model: `consensus_rank` is the talent board. `expected_draft_slot` is mock-driven and separate. Rebuild both with `npm run recalc-rankings`.
- Pool expanded, then settled at 412 draftable of 430 tracked: 14 Day 3 QBs (#53), 30 fan favorites (#56), 78 PFF gap fills (#59), plus returning and transfer-portal exclusions. PR #58 then marked Sam Leavitt out with the other Dec 27 exclusions.
- College headshots on prospect cards (#17). 300 rewritten scouting cards in DraftCaster voice (#18). 2026 final-season PFF Premium analytics (#20). Estimated 40 times on prospect profiles (#21).
- Dec 27 Tankathon Week 16 order plus MDDB board and mock refresh (#58). Ranks and slots were rebuilt from those snapshots. Current `main` uses that order.

### Trades and gameplay

- 1,613-player veteran trade values, v2.3.1 (#41). Public chart values only. Formulas stay private.
- Pre-Draft Trades folded into Propose Trade and Trade Offers, with vetted realistic offers (#34, #38, #43, #46, #48, #52).
- Acquired veterans appear in Draft Haul and recap (#49).
- Live User ADP, private lobbies, and inline board Undo (#14).
- Partial recaps show remaining 2027 picks and Continue to Rd X (#39, #54).
- Setup shows 7 Latest Headlines (#25).

### UX, video, and site

- Mobile fullscreen Watch video fixes, building on Muse's player-card video embeds (#30, #31).
- Mobile draft-room Back returns to Available (#32).
- Sticky Draft button fix (#45).
- Standalone stays neutral in branding: no How Bout Wow header via ?from=howboutwow, referrer, or session. How Bout Wow portal clicks default to the Dallas Cowboys team while direct visitors default to No Team (Sim All) (Gavin, Dec 28, 2026).
- Feedback tab at `/feedback/`, FormSubmit to `gavindawson22@gmail.com` (#57).
- Vercel Web Analytics on all pages (#44).

### Cross-site (`howboutwow.com`)

These ships live in `ADABoyGD/howboutwow-site`. Do not edit a duplicate DraftCaster game there.

- DraftCaster has its own menu slot and homepage top tab, tagged `?from=howboutwow` (howboutwow-site #15, #16).
- Talent tab renamed `Dawson&Newbear` (howboutwow-site #17).
- Homepage portraits fixed to stay uncropped and moved into the top bar (howboutwow-site #18).

## Draft news byline rule (Gavin, Dec 28, 2026)

No byline on any draft news unless it was written by actual Newbear Lesniewski. Do not use Newbair, NewbAIr, or DraftCaster Staff as a byline or author. The Newbair name is being repurposed and must not be used as an author. HBW Staff and Howard Boutwow bylines on How Bout Wow Cowboys news are unchanged.
