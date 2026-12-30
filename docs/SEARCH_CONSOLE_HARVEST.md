# Monthly Google Search Console harvest

Harvest Search Console data for `sc-domain:nfldraftcaster.com` once a month. Keep the dated snapshot. Do not invent clicks, impressions, queries, ranks, or index status.

## Cadence

- Run on the 3rd of each month, around 9 AM PT, and any time a rankings or news refresh needs a fresh search baseline.
- Finalized Search Console days lag 2 to 3 days. Use `dataState: all` when the current month is still open, and record `firstIncompleteDate` when Google returns it.
- After saving a snapshot, run `npm run harvest-gsc`.

## Property and pages

- Property: `sc-domain:nfldraftcaster.com`
- Sitemap: `https://nfldraftcaster.com/sitemap.xml`
- Inspect every sitemap URL. The sitemap lists the static pages and every published `/news/<story-id>/` story. Read the live sitemap instead of a frozen page list.

## Required pulls

1. Confirm the property is visible and permission is owner or full.
2. List sitemaps and read `https://nfldraftcaster.com/sitemap.xml`.
3. Query the previous calendar month with no dimensions for totals.
4. Query the trailing 28 finalized days, plus the current month to date when useful.
5. Break the same window down by `query`, `page`, `device`, `country`, and `date`.
6. Inspect each sitemap URL.

If a live pull fails, keep the previous dated snapshot and record what could not be fetched.

## Files

- `data/search-console/harvest-YYYY-MM-DD.json` dated snapshot
- `data/search-console/latest.json` copy of the newest snapshot
- `tools/harvest-search-console.js` schema and freshness check
- `.github/workflows/monthly-search-console.yml` monthly reminder that fails when the latest harvest is older than 40 days

## Snapshot fields

Each snapshot stores `property`, `harvested_at`, `period`, `totals`, `queries`, `pages`, `devices`, `countries`, `daily`, `sitemap`, `inspections`, and `notes`. Empty arrays are valid when Google returns no rows.

## Commands

```bash
npm run harvest-gsc
npm run check
```
