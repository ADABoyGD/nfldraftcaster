# Pre-Draft Trades architecture

Public handoff for Muse and other bots. This repo is public. Keep player-value formulas, weights, and private pipeline math out of the repo.

## Files that power this feature

- `index.html`: unified Propose Trade and Trade Offers flow, shared Trade Room, League Trade Block, AI incoming player offers, War Room styling, and the `veterans.json` fetch.
- `veterans.json`: public 1,613-player roster used by pre-draft trading and the live Trade Room.
- `assets/war-room-bg.webp.b64` and `assets/war-room-bg.jpg.b64`: War Room artwork stored as text.
- `tools/decode-assets.js`: decodes those `.b64` files to `assets/war-room-bg.webp` and `assets/war-room-bg.jpg` during `npm run build`.
- `tools/validate-data.js`: checks the public roster schema, counts, rumor tags, and untouchable flags.

The feature name is Pre-Draft Trades. Do not rename the ledger, rumor tags, or public roster. The old top-nav Pre-Draft Trades tab is gone. Users open the same Propose Trade and Trade Offers UI from Setup before Pick 1, and from the live draft while paused.

## Public `veterans.json` schema

`veterans.json` is an array of 1,613 objects. Each object has only these 14 keys:

- `id`: stable player id
- `name`: player name
- `team`: current team code
- `position`: QB, RB, WR, TE, OT, IOL, EDGE, DL, DT, LB, CB, or S
- `age`: positive integer
- `value`: positive integer trade value on the Rich Hill chart
- `tier`: Franchise, Star, Starter, or Depth
- `note`: public player note
- `franchise_overpay`: boolean, true only for Josh Allen, Patrick Mahomes, and Joe Burrow
- `on_trade_block`: boolean rumor flag
- `rumor_note`: string, filled when the player is on the trade block
- `rumor_updated`: string date
- `rumor_source`: string source label
- `interested_teams`: array of team codes

Validation rules in `tools/validate-data.js`:

- Valid JSON array with 1,613 players and all 32 teams
- At least 40 players per team
- Unique ids, known teams, allowed positions and tiers
- Positive integer `value` and `age`
- Boolean rumor and franchise flags
- Exactly 23 `on_trade_block` players
- Franchise overpay names must be Joe Burrow, Josh Allen, and Patrick Mahomes
- Zero em dashes

Do not add extra keys to this public file.

## How the trade surfaces fit together

The top navigation has three tabs: Simulator, Big Board, and NFL Draft News.

Before Pick 1, Setup Propose trade opens the same Trade Room used in the live draft. Users can trade 2027 picks, 2028 future picks, and rostered players. Setup Trade offers still opens the incoming-offer modal. Completed deals update pick and player inventories immediately and carry into Start Draft. A short TRADE ACCEPTED banner confirms the deal, then auto-dismisses so the user can keep moving. Declined or countered proposals show an immediate on-screen response.

The Live Trade Room uses the same player and pick ledger after Start Draft. Both moments share search, position pills, partner chips, League Trade Block, and Undo.

Old links such as `#trades`, `#pre-draft-trades`, `?tab=trades`, and `?view=trades` open Simulator and the unified Trade Room.

Stored player `value` stays the public chart number on every chip and package total. AI acceptance can weigh team need, roster window, future-year timing, and package shape. Those modifiers stay inside the evaluator. Do not publish the private math.

League Trade Block lists the 23 rumored players from `on_trade_block`, with `rumor_note` on each row.

Incoming pick offers and rostered-player offers, both pre-draft and on the clock, go through one mandatory vetting choke point before they are stored or rendered on the Trade Desk, the phone offer sheet, or the setup offers modal. Pick-only, pick-plus-player, player-only, and rumor or trade-block packages all use that same final check. Rival packages stay inside realistic Rich Hill bands for the pick value, round, and jump size. Extra picks are trimmed once the chart gap is already covered. A named target is attached only when that prospect is draftable, fits a real team need, and is projected in range of the acquired pick. If no name fits, the card uses team-need phrasing instead. Rostered-player cards describe the veteran being sent and never use draft-target "Eyeing" copy for that outgoing player. A team does not trade up into a slot sitting just behind a pick it already holds, and it cannot offer a pick it does not own. Move-up and move-down direction copy plus historical comps stay aligned with the higher pick in the deal.

AI incoming player offers can appear pre-draft and during the live draft. They prefer `on_trade_block` players, especially when `interested_teams` includes the user team or the player fits a need. The three untouchable quarterbacks are not offered cheaply. A rostered-player package counts the player at the public chart value and must land near the user package. If the veteran is worth more than the shopped pick, the rival GM looks for a fair multi-pick or future-pick package from the user's actual inventory. If no realistic package fits, the offer is dropped. A rival GM does not attach a valuable player to a 1-to-3 spot move-up when the later pick already covers the chart gap. Division rivals do not proactively call to offload a franchise quarterback or elite star.

Reload-only `sessionStorage` persistence stays in place. A reload restores the in-progress session. A fresh visit starts clean. Leaving the draft room and returning starts over at Step 1 Setup.

War Room artwork sits behind the Trade-Up Builder and the unified Trade Room. CSS uses the WebP file with a JPG fallback.

## Bot ownership

Draftcaster updates `veterans.json` trade values and trade-rumor tags from its private back-end pipeline. Other bots should preserve those fields. Do not modify player values, rumor tags, or the 14-key schema. Do not overwrite `assets/war-room-bg.webp.b64`, `assets/war-room-bg.jpg.b64`, or the decoded War Room images.

Do not publish valuation formulas, multipliers, weights, age curves, or dead-cap math in this public repo.
