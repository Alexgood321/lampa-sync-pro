# Favorites auto-sync implementation gates — 2026-12-08

Live acceptance: HDRezka 1.7.16 manual test saw 36 first-page favorites, 2 collections, more pages; 529 resume rows (not full journal); CUB dump 472 at revision 129862600. Explicitly selected Фонари, TMDB 95350, group book; one POST and fresh server readback confirmed 472→473. User confirmed the item appeared in NUM favorites. This is proof for a single manual book write, not broad writes, history, source completeness or automatic mapping. Some inspected candidates were ID conflicts, partial search or no exact match; do not auto-approve these. No new import of existing favorites.

## Implemented stage
`universal-favorites-scan-v1.cjs` collects explicitly selected collections, validates account/session before and after each request, exact category counts, raw parser cardinality, per-page membership, duplicate detection and request bounds, repeats the entire scan and compares membership sets. It returns a complete observation only if both passes agree. No partial-scan deletions or fake history. A matching double scan is not an atomic snapshot; provider/account identity and stable film IDs must be verified by the adapter. Raw URL alone is not a trusted identity. An empty category is accepted only with exact count=0 and valid authenticated source evidence.

## Source-account blocker
Existing Netlify `/v1/status` proves access weakly, not stable authenticated account identity. `/v1/proxy` reads and writes whole encrypted cookie jar; concurrent requests/login/logout can race. A client bridge token or stored login label is NOT source account proof. Do not silently enable a worker on them. Stage a server-side session generation and guarded source read, or verify provider account identifier from authenticated HTML. On unverifiable/change of identity, quarantine/pause; never treat it as newly added library. Existing bridge transport and playback remain unchanged.

## Implementation boundary
Scanner, durable membership/event ingest and delivery executor are isolated modules until real authenticated source scan evidence and mapping acceptance. Baseline only: preserve current CUB library. Automatic writes only for verified mapping, new membership, target scope and enabled route; no target clear/delete. Manual resolution for ambiguities. A source scan cannot establish all events between polls. 
