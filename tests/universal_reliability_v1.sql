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
 perform pg_sleep(0.01);
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,151) i));
 if r->>'burst'<>'true' or r->>'safe'<>'false' or jsonb_array_length(r->'review')<>22 or r->'eligible'<>'[]'::jsonb then raise exception 'large batch %',r;end if;
 perform pg_sleep(0.01);
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,151) i));
 if r->>'safe'<>'true' or jsonb_array_length(r->'review')<>22 or r->'eligible'<>'[]'::jsonb then raise exception 'recovery %',r;end if;
 perform pg_sleep(0.01);
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,153) i));
 if r->'eligible'<>'["152","153"]'::jsonb then raise exception 'new delta %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('candidate_feedback','{"source_id":"152","reason":"tmdb_timeout"}'),'feedback_saved');
select pg_temp.eq(pg_temp.hist('work_feedback','{"keys":["tmdb:movie:100"]}'),'feedback_saved');
select pg_temp.eq(pg_temp.hist('work_feedback','{"keys":["invalid"]}'),'invalid_feedback');
do $$declare r jsonb;begin
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,153) i));
 if r->'eligible'<>'["153"]'::jsonb then raise exception 'fair retry %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('cycle','{"phase":"start","code":"scanning"}'),'cycle_saved');
select pg_temp.eq(pg_temp.hist('cycle','{"phase":"finish","code":"tmdb_timeout"}'),'cycle_saved');
select pg_temp.eq(pg_temp.hist('health'),'health');
reset role;
update lsp_universal_private.history_observed_source set eligible_to_ms=eligible_to_ms-259200000,eligible_from_ms=eligible_from_ms-259200000,retry_after=null where source_id='152';
select lsp_universal_private.reliability_tick();
do $$begin
 if (select watchdog_status from lsp_universal_private.reliability_state where owner_id='66666666-6666-4666-8666-666666666666')<>'healthy' then raise exception 'watchdog healthy';end if;
 if has_function_privilege('authenticated','lsp_universal_private.reliability_tick()','EXECUTE') then raise exception 'watchdog access';end if;
 if has_table_privilege('authenticated','lsp_universal_private.reliability_log','SELECT') then raise exception 'log access';end if;
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','66666666-6666-4666-8666-666666666666',true);
do $$declare r jsonb;begin
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,153) i));
 if not (r->'eligible' ? '152') then raise exception 'durable candidate after 72h %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:152","source_id":"152","evidence":"matched_metadata","mode":"auto_delta","watched_marker":false,"season":1,"episode":1}'),'pending');
reset role;
update lsp_universal_private.history_scan_state set scanned_ms=scanned_ms-259200000;
select lsp_universal_private.reliability_tick();
do $$begin
 if (select watchdog_status from lsp_universal_private.reliability_state where owner_id='66666666-6666-4666-8666-666666666666')<>'overdue' then raise exception 'watchdog overdue';end if;
end$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','66666666-6666-4666-8666-666666666666',true);
do $$declare r jsonb;begin
 r:=pg_temp.snap((select jsonb_agg(pg_temp.rowj(i)) from generate_series(100,154) i));
 if r->>'gap'<>'true' or r->>'safe'<>'false' or r->'eligible'<>'[]'::jsonb then raise exception 'gap %',r;end if;
 if not exists(select 1 from jsonb_array_elements(r->'review') e where e->>'source_id'='154' and e->>'review_reason'='long_gap') then raise exception 'gap review %',r;end if;
end$$;
reset role;
rollback;
