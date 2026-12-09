-- Production only: pg_cron extension is not present in the disposable CI image.
-- This job observes health and prunes telemetry only. It never writes to CUB,
-- calls HDRezka, or removes user history.
begin;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('lsp_universal_reliability_watchdog_v1','* * * * *','select lsp_universal_private.reliability_tick();');
commit;
