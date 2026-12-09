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
update lsp_universal_private.delivery set updated_at=clock_timestamp()-interval '2 hours' where target_group='history' and state='confirmed';
update lsp_universal_private.delivery set created_at=clock_timestamp()-interval '2 hours' where target_group='history' and state='pending';
update lsp_universal_private.delivery set preflight_reason='readback_conflict_legacy' where media_key='tmdb:tv:2104';
create function pg_temp.kp(a text,d jsonb default '{}'::jsonb) returns jsonb language sql as $$select public.lsp_kp_import_v1(a,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','10','1','kp-source',d)$$;
set local role authenticated;
select pg_temp.eq(pg_temp.kp('start','{"items":[{"source_id":"5","target_group":"history","provider_type":"movie","last_seen":123},{"source_id":"6","target_group":"book","provider_type":"movie","last_seen":null}]}'),'import_status');
select pg_temp.eq(pg_temp.kp('map','{"source_id":"5","group":"history","media":"tmdb:movie:777","external_id":"tt1234567"}'),'mapped');
select pg_temp.eq(pg_temp.kp('claim','{"source_id":"5","group":"history","media":"tmdb:movie:777"}'),'leased');
select pg_temp.eq(pg_temp.kp('arm','{"source_id":"5","group":"history","media":"tmdb:movie:777","revision":13,"fence":1,"observation":"absent"}'),'attempted');
select pg_temp.eq(pg_temp.kp('finish','{"source_id":"5","group":"history","media":"tmdb:movie:777","revision":14,"fence":1,"observation":"present"}'),'confirmed');
do $$declare r jsonb;begin
 r:=pg_temp.hist('health');
 if r->>'delivery_stalled'<>'true' then raise exception 'KinoPub masked HDRezka stall %',r;end if;
 r:=pg_temp.kp('status');if r->'progress'->>'last_success' is null then raise exception 'KinoPub progress missing %',r;end if;
end$$;
select pg_temp.eq(pg_temp.kp('map','{"source_id":"6","group":"book","media":"tmdb:movie:778","external_id":"tt1234568"}'),'mapped');
select pg_temp.eq(pg_temp.kp('feedback','{"source_id":"6","group":"book","reason":"readback_conflict"}'),'feedback_saved');
select pg_temp.eq(pg_temp.hist('import_work','{"batch_size":6,"repair_revision":4}'),'import_status');
select pg_temp.eq(pg_temp.kp('work','{"repair_revision":4}'),'import_status');
reset role;
do $$begin
 if (select repair_revision from lsp_universal_private.history_import limit 1)<>4 then raise exception 'HD repair gate';end if;
 if exists(select 1 from lsp_universal_private.delivery where media_key='tmdb:tv:2104' and preflight_retry_after is not null) then raise exception 'legacy defer not released';end if;
 if (select state from lsp_universal_private.kp_import_item where source_id='5')<>'confirmed' then raise exception 'confirmed KP receipt lost';end if;
 if (select state from lsp_universal_private.kp_import_item where source_id='6')<>'ready' then raise exception 'KP review not reopened';end if;
 if (select receipt_revision from lsp_universal_private.delivery where media_key='tmdb:tv:2105')<>13 then raise exception 'HD receipt lost';end if;
end$$;
set local role authenticated;
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:2104"}'),'leased');
select pg_temp.eq(pg_temp.hist('defer','{"media":"tmdb:tv:2104","fence":2,"observation":"readback_conflict_legacy_year_missing"}'),'deferred');
select pg_temp.eq(pg_temp.hist('import_work','{"batch_size":6,"repair_revision":4}'),'import_status');
reset role;
do $$begin
 if not exists(select 1 from lsp_universal_private.delivery where media_key='tmdb:tv:2104' and preflight_reason='readback_conflict_legacy_year_missing' and preflight_retry_after>now()) then raise exception 'specific reason lost or reopened twice';end if;
end$$;
update lsp_universal_private.delivery set preflight_reason='readback_conflict_legacy_kind' where media_key='tmdb:tv:2104';
set local role authenticated;
select pg_temp.eq(pg_temp.hist('import_feedback','{"source_id":"106","reason":"source_type_year_missing"}'),'feedback_saved');
select pg_temp.eq(pg_temp.hist('import_work','{"batch_size":6,"repair_revision":5}'),'import_status');
reset role;
do $$begin
 if (select repair_revision from lsp_universal_private.history_import limit 1)<>5 then raise exception 'shape repair revision';end if;
 if exists(select 1 from lsp_universal_private.delivery where media_key='tmdb:tv:2104' and preflight_retry_after is not null) then raise exception 'legacy shape defer not released';end if;
 if (select review_reason from lsp_universal_private.history_import_item where source_id='106') is distinct from 'source_type_year_missing' then raise exception 'year review reopened before adapter upgrade';end if;
end$$;
set local role authenticated;
select pg_temp.eq(pg_temp.hist('import_work','{"batch_size":6,"repair_revision":6}'),'import_status');
select pg_temp.eq(pg_temp.kp('feedback','{"source_id":"6","group":"book","reason":"readback_conflict"}'),'feedback_saved');
select pg_temp.eq(pg_temp.kp('pause'),'import_status');
select pg_temp.eq(pg_temp.kp('work','{"repair_revision":5}'),'import_status');
reset role;
do $$begin
 if (select repair_revision from lsp_universal_private.history_import limit 1)<>6 then raise exception 'year repair revision';end if;
 if exists(select 1 from lsp_universal_private.history_import_item where source_id='106' and review_reason is not null) then raise exception 'year review not reopened';end if;
 if (select repair_revision from lsp_universal_private.kp_import_job limit 1)<>4 then raise exception 'paused job repaired';end if;
end$$;
set local role authenticated;
select pg_temp.eq(pg_temp.kp('resume'),'import_status');
select pg_temp.eq(pg_temp.kp('work','{"repair_revision":5}'),'import_status');
reset role;
do $$begin
 if (select state from lsp_universal_private.kp_import_item where source_id='5')<>'confirmed' then raise exception 'confirmed KP receipt lost';end if;
 if (select state from lsp_universal_private.kp_import_item where source_id='6')<>'ready' then raise exception 'review not reopened';end if;
end$$;
rollback;
