\set ON_ERROR_STOP on
begin;
insert into public.lsp_devices(user_id,device_id) values ('66666666-6666-4666-8666-666666666666','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
create function pg_temp.hist(a text,d jsonb default '{}'::jsonb) returns jsonb language sql as $$select public.lsp_us_history_v1(a,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','10','1','fixed-source',d)$$;
create function pg_temp.eq(r jsonb,expected text) returns void language plpgsql as $$begin if r->>'status' is distinct from expected then raise exception 'expected %, got %',expected,r;end if;end;$$;
create function pg_temp.rowj(i int,ep int default 1) returns jsonb language sql as $$select jsonb_build_object('row_id','videosave_'||i,'source_id',i::text,'quarantined',false,'kind','tv','season',1,'episode',ep,'watched_marker',false,'date_label','Сегодня','source_date_ms',null)$$;
create function pg_temp.qj(i int,known boolean) returns jsonb language sql as $$select jsonb_build_object('row_id','videosave_'||i,'source_id',case when known then i::text end,'quarantined',true,'reason',case when known then 'missing_title' else 'missing_link' end)$$;
create function pg_temp.snap(rows jsonb) returns jsonb language sql as $$select pg_temp.hist('snapshot',jsonb_build_object('proof',2,'raw_rows',jsonb_array_length(rows),'rows',rows))$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','66666666-6666-4666-8666-666666666666',true);
select pg_temp.eq(public.lsp_us_v1('bind','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','10','1','fixed-source'),'bound');
select pg_temp.eq(pg_temp.hist('bind'),'bound');
select pg_temp.eq(pg_temp.hist('seed','{"revision":10,"keys":[]}'),'seeded');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:movie:100","source_id":"1","evidence":"manual_confirmed","mode":"manual","watched_marker":false}'),'pending');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:movie:100"}'),'leased');
select pg_temp.eq(pg_temp.hist('arm','{"media":"tmdb:movie:100","fence":1,"revision":10,"observation":"absent"}'),'attempted');
select pg_temp.eq(pg_temp.hist('finish','{"media":"tmdb:movie:100","fence":1,"revision":11,"observation":"present"}'),'confirmed');
select pg_temp.eq(pg_temp.hist('enable_auto'),'auto_enabled');
do $$declare r jsonb;begin
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,129) i));
 if r->>'safe'<>'true' then raise exception 'baseline %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2101","source_id":"101","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'import_not_authorized');
select pg_temp.eq(pg_temp.hist('import_request'),'import_status');
do $$declare r jsonb;begin
 r:=pg_temp.hist('import_work');
 if r->>'phase'<>'running' or (r->>'total')::int<>30 or jsonb_array_length(r->'work')<>3 then raise exception 'start %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('seed','{"revision":11,"keys":["tmdb:tv:2100"]}'),'seeded');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2100","source_id":"100","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'suppressed');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2101","source_id":"101","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'pending');
select pg_temp.eq(pg_temp.hist('import_pause'),'import_status');
do $$declare r jsonb;begin
 r:=pg_temp.hist('work');
 if exists(select 1 from jsonb_array_elements(r->'items') j where j->>'media_key'='tmdb:tv:2101') then raise exception 'paused item should not be scheduled';end if;
end$$;
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2101"}'),'import_not_authorized');
select pg_temp.eq(pg_temp.hist('import_resume'),'import_status');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2101"}'),'leased');
select pg_temp.eq(pg_temp.hist('import_pause'),'import_status');
select pg_temp.eq(pg_temp.hist('arm','{"media":"tmdb:tv:2101","fence":1,"revision":11,"observation":"absent"}'),'import_not_authorized');
select pg_temp.eq(pg_temp.hist('import_resume'),'import_status');
select pg_temp.eq(pg_temp.hist('arm','{"media":"tmdb:tv:2101","fence":1,"revision":11,"observation":"absent"}'),'attempted');
select pg_temp.eq(pg_temp.hist('finish','{"media":"tmdb:tv:2101","fence":1,"revision":12,"observation":"present"}'),'confirmed');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2104","source_id":"104","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'pending');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2104"}'),'leased');
select pg_temp.eq(pg_temp.hist('defer','{"media":"tmdb:tv:2104","fence":2,"observation":"readback_conflict"}'),'stale_fence');
select pg_temp.eq(pg_temp.hist('defer','{"media":"tmdb:tv:2104","fence":1,"observation":"readback_conflict"}'),'deferred');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2104"}'),'deferred');
do $$declare r jsonb;begin
 r:=pg_temp.hist('work');
 if exists(select 1 from jsonb_array_elements(r->'items') j where j->>'media_key'='tmdb:tv:2104') then raise exception 'deferred work returned';end if;
 r:=pg_temp.hist('health');
 if r->>'delivery_deferred'<>'1' or r->'delivery_reasons'->>'readback_conflict'<>'1' then raise exception 'wrong health %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2105","source_id":"105","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'pending');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2105"}'),'leased');
select pg_temp.eq(pg_temp.hist('arm','{"media":"tmdb:tv:2105","fence":1,"revision":12,"observation":"absent"}'),'attempted');
select pg_temp.eq(pg_temp.hist('defer','{"media":"tmdb:tv:2105","fence":1,"observation":"readback_conflict"}'),'stale_fence');
select pg_temp.eq(pg_temp.hist('finish','{"media":"tmdb:tv:2105","fence":1,"revision":13,"observation":"present"}'),'confirmed');
select pg_temp.eq(pg_temp.hist('import_feedback','{"source_id":"106","reason":"source_type_year_missing"}'),'feedback_saved');
do $$declare r jsonb;begin
 r:=pg_temp.hist('import_work','{"batch_size":6,"repair_revision":3}');
 if jsonb_array_length(r->'work')<>6 or not (r->'work' ? '106') then raise exception 'repair work %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('import_feedback','{"source_id":"106","reason":"source_type_year_missing"}'),'feedback_saved');
do $$declare r jsonb;begin
 r:=pg_temp.hist('import_work','{"batch_size":6,"repair_revision":3}');
 if r->'work' ? '106' then raise exception 'repair repeated %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('import_feedback','{"source_id":"102","reason":"multiple_exact_matches"}'),'feedback_saved');
select pg_temp.eq(pg_temp.hist('import_feedback','{"source_id":"103","reason":"tmdb_timeout"}'),'feedback_saved');
do $$declare r jsonb;begin
 r:=pg_temp.hist('import_work');
 if r->'counts'->>'confirmed'<>'2' or r->'counts'->>'suppressed'<>'1' or r->'counts'->>'review'<>'2' or r->'work' ? '103' then raise exception 'counts %',r;end if;
 perform pg_sleep(0.01);
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,130) i));
 r:=pg_temp.hist('import_request');
 if r->>'total'<>'30' then raise exception 'frozen membership %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2130","source_id":"130","evidence":"matched_metadata","mode":"backfill","watched_marker":false}'),'import_not_authorized');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:2102","source_id":"102","evidence":"manual_confirmed","mode":"backfill","watched_marker":false}'),'pending');
reset role;
do $$begin
 if has_table_privilege('authenticated','lsp_universal_private.history_import_item','SELECT') or has_function_privilege('authenticated','lsp_universal_private.history_import_control(uuid,text,text,jsonb)','EXECUTE') then raise exception 'private access';end if;
 if (select count(*) from lsp_universal_private.history_import_item)<>30 then raise exception 'wrong membership';end if;
end$$;
rollback;
