# HDRezka PILOT v1 — допуск и результаты SHADOW

## Реальный клиент, 7 декабря 2026

Проверенные сборки: HDRezka 1.7.10 (main f1087433c98b861104ab2b7e7590cc01f906ddeb), Sync Pro 0.1.24 (main 055f3b52e84ac38d6e2b42df17cf84d6a95d677d).

- Встроенный плеер: create/start/timeupdate/destroy по одному; позиция 25 с, длительность 1478 с, валидная структура контракта.
- Внешний: зарегистрирована передача внешнему плееру, новая серия, нулевые таймкоды; не доказательство завершения просмотра.
- Другой сериал и озвучка: новый идентификатор контента и translator_id, структура валидна. Счётчики были сброшены; непрерывность сеансов отдельно не подтверждена.
- Torrent: счётчики HDRezka остались неизменны. Отдельная фактическая запись торрент-прогресса в Supabase не подтверждена.
- Online Mod: событий HDRezka нет, счётчики были сброшены. Это не физический E2E Lampac.
- mapping=unverified во всех отчётах: нельзя объявлять каноническое соответствие доказанным.

## Реализованный контур допуска

`adapters/hdrezka-pilot-v1.cjs` — автономное ядро без подключения к рабочему runtime:
- проверка полного конверта события и границ ревизии/устройства;
- явное подтверждение соответствия конкретного фильма и эпизода независимым оператором; отсутствие подтверждения блокирует запись. Не считать одинаковые номера или название доказательством;
- пилот только на заданном аккаунте и устройстве, только после подтверждения backup, совместимых readers и очереди; первоначально только встроенный плеер;
- планирование ограниченной пачки (50 событий, консервативная граница размера); потенциально некорректные HDRezka-события выделяются для карантина. Исходная очередь не изменяется. Аномалии идентичности/порядка блокируют планирование, а не исправляются догадками;
- выбор позиции только для точно совпадающего непомеченного удалённым источника, эпизода и подтверждённого соответствия. Не автозапуск.

Это не подключённый writer: перед подключением нужны реальная атомарная запись карантина вместе с очередью, проверка последовательности после перезапуска, исключение отправки зависимых событий отвергнутой сессии между пачками, защита от ошибок RPC после локальной валидации. Не пересортировывать device_seq и не возвращать карантинные события в хвост без процедуры согласования.

## SQL

Рабочая функция apply_events на момент read-only аудита поддерживает hdrezka и ключ film_id:season_id:episode_id:translator_id, защиту ревизий/сессий и лимит 50 событий/100000 байт. В CI применяется весь набор восьми миграций к отдельному PostgreSQL 17 с синтетическим auth.uid(). Тест проверяет запись, дубликаты, нулевой старт, конфликт сессий, смену озвучки, атомарность ошибочной пачки, совместимость Torrent, ручной сброс и RLS. Это не проверка настоящего HTTP JWT или производственной БД.

## Backup и выпуск

Текущий тариф организации Supabase — Free. Резервную копию пользовательских данных через доступные инструменты не удалось подтвердить: нет операции создания/скачивания backup или доступа к pg_dump. Ничего не копировать в публичный GitHub, не запрашивать секреты в чате. Перед первым PILOT использовать официальный локальный logical backup: https://supabase.com/docs/guides/platform/backups и https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore. Экспорт должен включать шесть LSP-таблиц, lsp_private, схему, политики и RPC; хранить зашифрованно вне production и проверять восстановление в изолированной среде. Не восстанавливать старую БД поверх новых просмотров.

Контрольная точка Git: backup/pre-hdrezka-pilot-20261207 → 055f3b52e84ac38d6e2b42df17cf84d6a95d677d. Существующая контрольная точка HDRezka 1.7.10: f1087433c98b861104ab2b7e7590cc01f906ddeb. Main и My Store не меняются в этом PR.

PILOT заблокирован до фактической проверки mapping, durable queue, rollback/readers, backup, native resume и NUM. CUB и миграция Netlify исключены из этой стадии.

## Клиентская проверка — 7 декабря 2026

- Sync Pro 0.1.25-pilot-preview: встроено проверяемое ядро, локальный rehearsal при явном подтверждении конкретного эпизода; проверка формирования событий и ограничений пачки без записи или изменения общей очереди. Подтверждение хранится только в памяти текущего клиента, привязано к аккаунту/устройству, не является глобальной картой соответствий.
- HDRezka 1.7.11-pilot: точная проверка film/season/episode/translator, канонической нумерации, source_key и времени после загрузки страницы. Облачный режим не читает прежний checkpoint Netlify для выбора позиции. Открытие списка, не автозапуск. При несовпадении не применять таймкод.
- CI 47832456064: 338 прежних клиентских проверок, 96 HDRezka тестов, 8 contract, 8 pilot core, 9 cross-plugin, 25 SQL (итого 484). Отдельный HDRezka CI 47832409118 — success.
- Пользователь разрешил продолжить разработку без backup. Это не означает, что резервная копия создана. Реальная запись всё ещё отключена: остаются durable queue/quarantine, независимое подтверждение соответствия, общая модель подтверждения между устройствами, функциональный end-to-end NUM и проверка actual resume. Черновики PR #7 Sync Pro и #34 HDRezka, main не менялся.

## PILOT writer preview, 7 декабря 2026

- Sync Pro 0.1.26-pilot-writer-preview: атомарная пара started + stopped/completed после подтверждённого встроенного просмотра. Исходная ревизия сеанса, два последовательных device_seq, одна транзакция RPC. Нет автозавершения по переходу на следующую серию. Перед отправкой обязательна проверка сохранения очереди. Сетевой сбой сохраняет исходные event_id; определённые серверные ошибки HDRezka изолируются в локальном карантине; отдельные пачки сохраняют порядок Torrent/Lampac. Неподтверждённая очередь блокирует выход/смену аккаунта. Код writer намеренно заблокирован константой HDREZKA_PILOT_WRITE_ENABLED=false; только синтетический CI заменяет её, без реальных RPC. Не считать это активированным PILOT.
- NUM Series Pro 2.0.12 (PR #126, 789c986aa11a77db1bf3383e1abf72554780a0d2): для текущего HDRezka checkpoint того же эпизода облачный процент приоритетен перед устаревшим торрентным таймлайном. Для Torrent/Lampac прежний max сохранён. Локальный Timeline не меняется. Архив 2.0.11 включён. CI Sync Pro проверяет закреплённый NUM runtime. Сборка не опубликована.
- Предыдущий тест writer: Actions 47833530881 success; совместный NUM regression: 47834206028 success; последний тест независимости повреждённых пар: 47834314639. Физические устройства и реальная Supabase-запись ещё не проверены.
- Оставшиеся обязательные работы: периодический checkpoint (с защитой от устаревшей сессии); исключительное владение прогрессом (Netlify не должен конкурировать с Supabase в PILOT); надёжное подтверждение соответствия для двух устройств; совместимый откат и реальная проверка IndexedDB; ограничение объёма/карантина и сохранение при смене аккаунта. Backup базы пропущен по указанию пользователя, но не выполнен. Main/My Store/Netlify и рабочая БД не изменены.


## Release candidate 0.1.28 / HDRezka 1.7.12 / NUM 2.0.12

This section supersedes earlier preview-only writer lock notes. No production schema migration is required. The user explicitly waived the database backup for the experiment; **there is no verified database backup**. The runtime represents the waiver separately from a verified backup. No automatic enrollment: every account/device must explicitly choose PILOT in settings, and each writer must independently approve the exact episode after confirmed local native playback. Only one approved episode per device is stored; another approval replaces it. The saved tuple is not proof of semantic equivalence, and read access on another device is never writer approval.

- The device-scoped opt-in and operator approval survive restart; account changes revoke them. A second device can read a cloud HDRezka record with exact recipe and source key and revalidate the actual page, season, episode, translation before opening the list. Manual reset and completed status prevent a stale continue action. Opening does not auto-play.
- One session owns the checkpoint store. Initial native start/checkpoint pair, subsequent checkpoints every 20 seconds, pause and close; external players remain legacy. The legacy Netlify history is not migrated, not deleted and not treated as authoritative for the cloud resume request. Site favorites and CUB are outside this release.
- Rollback: stop playback, choose “HDRezka: режим PILOT → Выключить новые облачные сеансы”, sync until queue is empty, check quarantined count, then restore HDRezka 1.7.10 / Sync Pro 0.1.24 / NUM 2.0.11 if required. Do not downgrade with pending events or restore the database over newer viewing data. Existing cloud data remains; older Sync Pro may not display a Continue button for an HDRezka pointer. Normal source buttons and legacy Netlify mode remain. No automatic fallback to a different episode.
- Activation test: update all three plugins on both devices, select PILOT only on the first device, play one known episode via built-in player and close. Independently confirm that the actual content matches the card and episode, then replay for >40 seconds; inspect report and queue; sync. On device B, use the same Sync Pro account, sync and open the same card; confirm exact HDRezka episode and translation before playing. Enable writing on B only after separate local episode confirmation. Stop immediately on mismatched content, wrong voice, stale progress, quarantined events or missing receipt. Physical Android/iOS/Mac and production account tests remain necessary.
- CI tests use synthetic credentials and fixtures; the actual published runtime is exercised without rewriting the activation flag. PostgreSQL tests use disposable database and synthetic auth. Mixed rollback runtime tests use exact previously published main commits.
