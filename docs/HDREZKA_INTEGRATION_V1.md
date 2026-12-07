# HDRezka integration v1 — implementation gates (2026-12-07)

## Baseline and rollback

All four repositories have a verified branch `backup/pre-hdrezka-integration-20261207`:
- lampa-sync-pro: 8f7ab40c37517f929feb1ed46aadeee14041c566 (runtime 0.1.23; published runtime commit 8eaa7c2589064a04e503e17b9069c4ef8ccfc69d; smoke 45182803860 passed).
- lampa-hdrezka: 1800dbb2b45b191062bb8565550af287028a77fa (1.7.8, CI 47811806909 passed).
- lampa-plugins: 19e1cfbf8bf798a7ba3ca36d607a3b35f9a21e44 (NUM 2.0.11, published runtime 4c88c9ee3c44b0a36fc3bcdc85d935d9a9a0e690).
- store: d4e0e34fc3fed605958b437a5c83657906567c7f.
- Netlify production baseline: 6b169a4651683f1e03387a77, 2026-12-07.
- Live Supabase read-only audit confirmed all six LSP tables have RLS, existing writer recognizes hdrezka and checks provider recipe, revision and session, 55 torrent source-progress rows and no HDRezka source-progress rows at audit time. This is NOT a data backup. Before any pilot write, verify a protected recoverable snapshot (including schema, event ledger, source progress, watch state, pointers and heads). No private history, credentials or dumps in GitHub.

## Phase A: isolated contract (this branch)

`adapters/hdrezka-v1.cjs` is an executable pure validator; it is not included in the live browser plugin. It accepts a strict metadata-only envelope and returns a sanitized event body. Only confirmed canonical TMDB identities and independently established canonical season/episode numbers are eligible. Provider IDs remain separate. The validator checks formats, NOT the truth of the identity mapping. A resolver with evidence and explicit ambiguity handling is a separate gate. Unknown fields, untracked external timecodes and inferred completion are rejected. The coordinator adds session/account/device/revision/event identifiers, not the provider. No writes or reads to production services.

## Phase B: read-only wiring and compatibility

Use version/capability negotiation independent of load order. Correlate a one-shot launch context to the actual player's create/start/external event in memory, not title or last torrent; no stream URL in persistent diagnostics. Expire stale contexts on cancellation, logout, account switch, close, hot reload. Distinguish external handoff from evidence of playback. No CUB write in SHADOW. Do not duplicate player listeners; Sync Pro owns integrated capture. Preserve legacy HDRezka and all other source paths. Verify actual device event traces with no production writes.

## Phase C: data safety and pilot gates

- Validate full schema and total batch bytes before sending; prove invalid HDRezka cannot block existing queued events. Preserve event IDs, account ownership, sequence ordering and original base revisions; quarantine only identified deterministic failures, never discard on network failure. Test account switch and durable queue persistence. Do not globally rewrite existing torrent/lampac logic.
- Validate live writer semantics for conflicting sessions and manual resets using synthetic isolated data, rollback test, no production user history. Cover a late event after reset, older device, offline restart, duplicate submission, external launch with zero position, rewind, missing or different translation and ambiguous identity. Monitor the 2500-row snapshot limit before pilot. No schema change without demonstrated need.
- Ship compatible read path before creating HDRezka resume pointers. Verify old/new mixed clients, disabled adapter and missing provider. Fallback to last eligible existing source without rewriting pointers; no automatic playback. Preserve non-HDRezka source selection. Avoid importing legacy progress based on names or timestamp guesses.
- Enable pilot only after explicit gate, on a named test device/account. Supabase alone is authoritative for integrated sessions; do not silently fail over on outage, queue confirmed events durably. Netlify retains original history and serves legacy sessions. No automatic dual-write; no legacy async response overwrites cloud selection. Mode changes take effect at session boundaries, with drain/disable and rollback tested.
- CUB launch history only via native Favorite.add after correct canonical identity and account/permission checks; no fake cards. Native API invocation is not cloud acknowledgment. Separate favorites dry-run, explicit collection selection, idempotent additive import; never remove records on empty result. CUB and Supabase have separate account lifecycles.
- Migration is separate, last; read-only preview, proven mapping, no overwrite of existing cloud state/tombstones, stable import ledger, safe retries. Netlify blob is a legacy source, not a transactional replica.
- Verify NUM states, source-specific resume position, actual device playback and previous-source regressions; no extra continuous polling. No catalog publication or Netlify deployment for this prototype. Test releases pinned to immutable SHA; rollback first disables new intake and drains/reconciles outstanding events, keeps compatible readers and never restores the entire old database over new history.

## Gate status

Repository rollback branches created and verified. Existing CI baseline identified. Phase A is isolated in a draft branch. Protected data backup, integration wiring, real device validation, migration and production publication remain pending. No production data changes are authorized by this draft.
