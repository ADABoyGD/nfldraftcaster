# DraftCaster standalone rules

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


Our Mission: Be an incredible source for NFL Draft and college football news, leverage that news to power the livest draft simulator in the sport, and build better, more intuitive tools than the competition.

Muse and other bots: start with `MUSE.md` for the Dec. 27, 2026 handoff. This file, `README.md`, and `docs/PRE_DRAFT_TRADES_ARCHITECTURE.md` stay the source of truth for repo rules. The main `howboutwow.com` daily job lives in `MUSE.md` in `ADABoyGD/howboutwow-site`.

Canonical repo ADABoyGD/nfldraftcaster main for nfldraftcaster.com only. How Bout Wow remains ADABoyGD/howboutwow-site. Tankathon draft order. No em dashes in public copy. No team/NFL logos. Our Verdict only. Mobile no clipping, Restart visible.

## DraftCaster News production rule
Every DraftCaster news story, including briefs and columns in `news/news_hub_feed.json`, must include at least one verified player headshot or a real embedded tweet for production value.

- Headshot field: `media.headshots[{name, url, alt, credit}]`. Use a verified ESPN college headshot URL of the form `https://a.espncdn.com/i/headshots/college-football/players/full/{espn_id}.png`. Confirm the image returns HTTP 200 before publishing.
- Tweet field: `embeds.tweets[{url, author, caption}]`. Use a real public `https://x.com/{user}/status/{id}` URL. Keep the fallback card so the story still reads if widgets are blocked.
- Writing and SEO: sharp click-worthy titles under about 60 characters, meta descriptions 120-155 characters, no em dashes, verified facts only. Do not invent quotes, stats, tweet URLs, ranks, or image URLs.
- Headlines must be click-baity and create a curiosity gap. Tease the key name, move, or number instead of giving away the whole story in the headline. Example: "One Cowboys Need Just Jumped to the Top of Our Board" rather than "Cowboys Now Projected to Take LB X at Pick 20". Headlines must still be accurate, with no false or misleading claims. The story body and `og:description` deliver the payoff. Do not rewrite existing published headlines unless the change is trivial. Share cards may use the clickbait headline.
- Share URL pattern: `https://nfldraftcaster.com/news/<story-id>/`. That HTML is crawler-visible and includes the full story body plus story-specific `og:title`, `og:description`, `og:image`, `og:url`, and Twitter card tags. The OG image is `/news/<story-id>/og.png`. Keep `#news/<story-id>` and `/news/#story-<story-id>` working. In-site Share and Copy link buttons must use the `/news/<story-id>/` URL.
- Sitemap: `https://nfldraftcaster.com/sitemap.xml` must list every published story at its `/news/<story-id>/` canonical URL. The Vercel build regenerates the sitemap from `news/news_hub_feed.json`, so a feed-only news edit needs no extra sitemap commit. `npm run check` validates the generated sitemap and fails if the deploy build is not wired to generate it.
- `npm run check` fails if a brief or column is missing both a verified headshot and a real tweet.

## Rankings and data refresh
Read `README.md` section **Rankings, Data Refresh & Bot Operating Rules** and `data/sources.json` before editing prospects, statuses, notes, or picks.

- `consensus_rank` is the 4-tier talent board. Tier 1 is 65%: Brugler 12, Reid 12, CBS/Renner 10, Kiper 8, B/R 8, MDDB consensus 8, WalterFootball 7. Tier 2 is 35%: PFN 10, Drafttek 9, Fox/Rang 4, Yahoo/Edholm 4, USA Today 3, Scouting Grade 3, SI/Manzano 2.
- `expected_draft_slot` is mock-driven and separate: MDDB consensus mock 55% until a current Grinding the Mocks 2027 table exists, then 45% plus 10% GTM; MDDB consensus board 20%; latest Tier 1 and Tier 2 analyst mocks 25%.
- Tier 3 is single-job only: Tankathon order, PFN declarations, NFL Draft Buzz bios, PFF stock notes, Senior Bowl watchlist, On3 republisher, Stick To The Model auditor, betting odds sanity check.
- Tier 4 is dropped. Do not re-add stale Oct/Nov small-site boards, team-fan mocks, or the Tankathon big board.
- Add Jeremiah and Zierlein in late January at about 10% combined, taken proportionally. Add GTM and Wide Left in spring.
- After any status, note, prospect, or order edit, run `npm run recalc-rankings`, `npm run check`, `npm test`, and `npm run build`.
- Recalc is idempotent: damping uses MDDB rank, else the frozen fallback in `data/rank-priors.json`, else the current rank, else 250. Do not refresh those anchors from output `consensus_rank`.
- Never put returning or transfer-portal players back into `draftPool()`.
- Update `board_meta` and source dates honestly. Do not hardcode stale Week 15 pick numbers.
- Refresh snapshots with `npm run fetch-snapshots`. If a live fetch fails, keep the dated snapshot and do not invent ranks.

## Vercel Web Analytics
Every public HTML page must include the official static snippet that queues `window.va` and loads `/_vercel/insights/script.js`. Keep that snippet in HTML generators such as `tools/adapt-standalone.py`. Do not add a Content-Security-Policy or rewrite that blocks `/_vercel/insights/*`.

## Monthly Google Search Console harvest
Harvest `sc-domain:nfldraftcaster.com` on the 3rd of each month, around 9 AM PT. Follow `docs/SEARCH_CONSOLE_HARVEST.md`. Save `data/search-console/harvest-YYYY-MM-DD.json` and `latest.json`, then run `npm run harvest-gsc`. Do not invent Search Console metrics.

## Pre-Draft Trades
Read `docs/PRE_DRAFT_TRADES_ARCHITECTURE.md` before editing `veterans.json`, pre-draft trading, the Trade Room, rumor tags, or `assets/war-room-bg.*`. Keep the public 14-key roster schema. Do not publish valuation formulas in this repo.

## Round 1 Draft Order Graphic (for Muse & Social)
This file is the canonical 1-32 Round 1 graphic, updated after each game window.

- Repo PNG: `assets/2027-nfl-draft-order-round-1.png`
- Repo source for the UTF-8 asset pipeline: `assets/2027-nfl-draft-order-round-1.png.b64`
- Live URL: `https://nfldraftcaster.com/assets/2027-nfl-draft-order-round-1.png`
- Live page: `https://nfldraftcaster.com/draft-order/`
- Regeneration command: `npm run generate:draft-order-png`

After a Tankathon order refresh, run `npm run generate:draft-order-png` and commit the updated PNG and `.b64`. `npm run refresh-order` already regenerates the graphic after the order sync. The generator renders the same `/draft-order/` canvas used by Download PNG.

## Draft news byline rule (Gavin, Dec 28, 2026)

No byline on any draft news unless it was written by actual Newbear Lesniewski. Do not use Newbair, NewbAIr, or DraftCaster Staff as a byline or author. The Newbair name is being repurposed and must not be used as an author. HBW Staff and Howard Boutwow bylines on How Bout Wow Cowboys news are unchanged.
