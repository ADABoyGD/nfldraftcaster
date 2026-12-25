# DraftCaster standalone rules
Canonical repo ADABoyGD/nfldraftcaster main for nfldraftcaster.com only. How Bout Wow remains ADABoyGD/howboutwow-site. Tankathon draft order. No em dashes in public copy. No team/NFL logos. Our Verdict only. Mobile no clipping, Restart visible.

## Rankings and data refresh
Read `README.md` section **Rankings, Data Refresh & Bot Operating Rules** and `data/sources.json` before editing prospects, statuses, notes, or picks.

- Primary ranking signal: NFL Mock Draft Database consensus plus damped multi-board and mock averages.
- Tankathon is order only. Do not use the Tankathon big board for ranks.
- NFL Draft Buzz and PFF are background notes, never ranking weights.
- After any status, note, prospect, or order edit, run `npm run recalc-rankings`, `npm run check`, `npm test`, and `npm run build`.
- Never put returning or transfer-portal players back into `draftPool()`.
- Update `board_meta` and source dates honestly. Do not hardcode stale Week 15 pick numbers.
