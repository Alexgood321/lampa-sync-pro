# Reliability 0.2.0 - first production reliability release

Scope: preserve HDRezka -> CUB favorites and ordinary history; no changes to native progress or detailed history.
- Local source journal saves before cloud/destination writes. Cloud snapshot is accepted before seed, but CUB writes require seed and fresh evidence.
- Cloud discoveries survive more than 48 hours; new observations after gaps >48h or bursts >20 are recorded for review, not lost or automatically replayed. A fresh safe scan (15 minutes) and current source membership remain mandatory for new writes.
- Retry ledger, bounded batch rotation, per-candidate backoff; repeated definitive mapping failures go to review, transient transport errors continue retry. Attempted/uncertain operations are only reconciled by positive CUB readback, not blindly resent.
- Client history interval 5 min; retry 1–10 min, busy retry 15 sec, context/hidden retry 60 sec. Separate favorites timer. Cloud telemetry codes only, no tokens or titles. Private watchdog records overdue after 15 min; telemetry retention 30 days.
- Cloud scheduler watches availability, does NOT fetch HDRezka or write CUB without the client. Secure server-side ingestion/enrollment and source identity proof are a separate rollout; no privileged credentials in plugins. Source list is not a complete watch journal; exact timestamps are not invented.
- Backup: function definitions and private rows before migration; revert the plugin independently, preserve new columns and confirmed receipts. Restoring old SQL semantics would discard durability and should only be used as controlled rollback after disabling auto.
- Required live acceptance: install both versions if HD adapter updated; capture and automatic CUB receipt on real account; verify NUM and 72h soak. No claim of 24/7 delivery.
