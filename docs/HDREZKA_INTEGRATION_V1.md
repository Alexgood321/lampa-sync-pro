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

Repository rollback branches created and verified. Existing CI baseline identified. Phase A and SHADOW wiring are implemented; publication to main/My Store for opt-in device diagnostics was explicitly approved on 2026-12-07. Protected data backup, canonical identity evidence, real device validation, pilot writes, migration and production publication remain pending. Only opt-in diagnostic runtime publication is authorized; no new HDRezka production data writes are authorized.

## SHADOW: стендовая проверка 7 декабря 2026

Предыдущие тестовые SHA для воспроизводимости стенда (рабочий релиз 1.7.9 / 0.1.24 доставляется через My Store):
- HDRezka 1.7.9-shadow: `9f71b469b3e5bcff1055d7198b2d4fa4b63d292c` — https://cdn.jsdelivr.net/gh/Alexgood321/lampa-hdrezka@9f71b469b3e5bcff1055d7198b2d4fa4b63d292c/rezka.js
- Sync Pro 0.1.24-shadow: `03f4eca1c8461b58e6fc78e1a076ac0996717470` — https://cdn.jsdelivr.net/gh/Alexgood321/lampa-sync-pro@03f4eca1c8461b58e6fc78e1a076ac0996717470/lampa-sync-pro.js

После штатного обновления обоих плагинов в My Store проверять диагностику только на выбранном устройстве; на остальных оставить SHADOW выключенным. Не устанавливать поверх одновременно запущенных старых копий. Сохранить текущие настройки и авторизацию; не очищать localStorage/IndexedDB. После смены ссылок перезапустить Lampa. В настройках Sync Pro включить «HDRezka: диагностика SHADOW» (по умолчанию отключено).

Проверить:
1. Открыть HDRezka из обычной TMDB-карточки, выбрать сезон/серию/озвучку, начать воспроизведение во встроенном плеере. Через меню «HDRezka: отчёт диагностики» проверить start_signal и observed_timecode, ID провайдера и кандидаты media_key/episode_key. Последние **не являются доказательством** канонического соответствия: mapping=unverified всегда, contract_shape — только проверка формата.
2. Запустить через внешний плеер. Ожидается external_handoff; отсутствие timecode не является ошибкой. Не считать сам факт передачи плееру просмотром.
3. Открыть другой эпизод/перевод и затем Torrent/Lampac. Проверить, что события не смешиваются. При неразрешимом названии сезона/серии canonical candidate пустой, а не заменяется ID провайдера.
4. Отключить диагностику: отчёт очищается, исходная работа HDRezka остаётся. SHADOW не создаёт событий HDRezka в CUB/Supabase и не добавляет отдельные HTTP-запросы; старый механизм Netlify продолжает работать как прежде, обычный Sync Pro — тоже.
5. Если тестовый WebView ведёт себя иначе, снять только локальный отчёт без URL потоков, токенов, аккаунтов или паролей. Не включать PILOT.

Откат тестового клиента: отключить диагностику, вернуть исходные неизменяемые ссылки HDRezka https://cdn.jsdelivr.net/gh/Alexgood321/lampa-hdrezka@4a735638fb1971cf287326816eaff8e14777d4b9/rezka.js и Sync Pro https://cdn.jsdelivr.net/gh/Alexgood321/lampa-sync-pro@8eaa7c2589064a04e503e17b9069c4ef8ccfc69d/lampa-sync-pro.js, полностью перезапустить Lampa. Не удалять данные синхронизации и учётные записи.

Стендовые тесты используют обе реальные версии JS с симулированными Lampa events, а также исходные регрессии. Это не E2E на реальном устройстве. Серверный деплой не требуется, миграций/новых API для режима SHADOW нет. Для PILOT отдельные блокирующие условия: защищённая резервная копия, доказанная идентификация контента, изоляция очереди при ошибке записи и совместимое восстановление просмотра.
