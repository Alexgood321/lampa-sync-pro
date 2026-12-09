# Shared episode view 0.2.4

Read-only API `episodeViewVersion:1`, `getEpisodeView(card,episode,sourceKey?)`. Explicit unknown/reset, verified completed/inferred/started, newest valid per-episode source progress by revision, optional exact source filter. Never resume from display-only cross-source position. Pending events folded in queue order, manual completion cannot be downgraded by ordinary playback starts. No new database writer, no import/CUB queue changes, no provider mappings or writes. Older clients retain existing APIs. Rollback pinned 0.2.3.
