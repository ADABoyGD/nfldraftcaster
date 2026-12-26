# Pre-Draft Trades architecture

Public handoff for Muse and other bots. This repo is public. Keep player-value formulas, weights, and private pipeline math out of the repo.

## Files that power this feature

- `index.html`: Pre-Draft Trades tab and workspace, shared Trade Room, League Trade Block, AI incoming player offers, War Room styling, and the `veterans.json` fetch.
- `veterans.json`: public 1,613-player roster used by Pre-Draft Trades and the live Trade Room.
- `assets/war-room-bg.webp.b64` and `assets/war-room-bg.jpg.b64`: War Room artwork stored as text.
- `tools/decode-assets.js`: decodes those `.b64` files to `assets/war-room-bg.webp` and `assets/war-room-bg.jpg` during `npm run build`.
- `tools/validate-data.js`: checks the public roster schema, counts, rumor tags, and untouchable flags.

The feature name is Pre-Draft Trades. Do not rename it.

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
- Exactly 22 `on_trade_block` players
- Franchise overpay names must be Joe Burrow, Josh Allen, and Patrick Mahomes
- Zero em dashes

Do not add extra keys to this public file.

## How the trade surfaces fit together

Pre-Draft Trades is the top-nav workspace before Pick 1. Users can trade 2027 picks, 2028 future picks, and rostered players, then start the draft with those deals applied.

The Live Trade Room uses the same player and pick ledger after Start Draft. Both surfaces share search, position pills, partner chips, and Undo.

Stored player `value` stays the public chart number on every chip and package total. AI acceptance can weigh team need, roster window, future-year timing, and package shape. Those modifiers stay inside the evaluator. Do not publish the private math.

League Trade Block lists the 22 rumored players from `on_trade_block`, with `rumor_note` on each row.

AI incoming player offers can appear during the live draft. They prefer `on_trade_block` players, especially when `interested_teams` includes the user team or the player fits a need. The three untouchable quarterbacks are not offered cheaply.

Reload-only `sessionStorage` persistence stays in place. A reload restores the in-progress session. A fresh visit starts clean.

War Room artwork sits behind Pre-Draft Trades, the Trade-Up Builder, and the live Trade Room. CSS uses the WebP file with a JPG fallback.

## Bot ownership

Draftcaster updates `veterans.json` trade values and trade-rumor tags from its private back-end pipeline. Other bots should preserve those fields. Do not modify player values, rumor tags, or the 14-key schema. Do not overwrite `assets/war-room-bg.webp.b64`, `assets/war-room-bg.jpg.b64`, or the decoded War Room images.

Do not publish valuation formulas, multipliers, weights, age curves, or dead-cap math in this public repo.
