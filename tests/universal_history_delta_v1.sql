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
 r:=pg_temp.snap(jsonb_build_array(pg_temp.rowj(10),pg_temp.qj(11,true)));
 if r->>'safe'<>'true' or r->'eligible'<>'[]'::jsonb then raise exception 'baseline %',r;end if;
 perform pg_sleep(0.01);
 r:=pg_temp.snap(jsonb_build_array(pg_temp.rowj(10,2),pg_temp.rowj(11),pg_temp.rowj(12)));
 if r->'eligible'<>'["12"]'::jsonb then raise exception 'delta %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:102","source_id":"11","evidence":"matched_metadata","mode":"auto_delta","watched_marker":false}'),'delta_unverified');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:103","source_id":"12","evidence":"matched_metadata","mode":"auto_delta","watched_marker":false,"season":1,"episode":1}'),'pending');
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:103","source_id":"12","evidence":"matched_metadata","mode":"auto_delta","watched_marker":false,"season":1,"episode":1}'),'pending');
do $$declare r jsonb;begin
 r:=pg_temp.snap(jsonb_build_array(pg_temp.rowj(10,2),pg_temp.rowj(12),pg_temp.qj(13,false)));
 if r->>'safe'<>'false' or r->'eligible'<>'[]'::jsonb then raise exception 'unsafe %',r;end if;
 perform pg_sleep(0.01);
 r:=pg_temp.snap(jsonb_build_array(pg_temp.rowj(10,2),pg_temp.rowj(12),pg_temp.rowj(13),pg_temp.rowj(14)));
 if r->'eligible'<>'[]'::jsonb then raise exception 'unsafe recovery %',r;end if;
end$$;
select pg_temp.eq(pg_temp.hist('enqueue','{"media":"tmdb:tv:104","source_id":"14","evidence":"matched_metadata","mode":"auto_delta","watched_marker":false}'),'delta_unverified');
select pg_temp.eq(pg_temp.hist('claim','{"media":"tmdb:tv:103"}'),'delta_unverified');
reset role;
do $$begin
 if has_function_privilege('authenticated','lsp_universal_private.history_snapshot(uuid,jsonb)','EXECUTE') then raise exception 'helper exposure';end if;
 if has_table_privilege('authenticated','lsp_universal_private.history_observed_row','SELECT') then raise exception 'row exposure';end if;
 if not exists(select 1 from lsp_universal_private.history_observed_row where row_id='videosave_10' and episode=2) then raise exception 'episode missing';end if;
 if not exists(select 1 from lsp_universal_private.history_intent where source_id='12' and source_date_ms is null and detected_scan_ms>previous_scan_ms) then raise exception 'observation date lost';end if;
end$$;
rollback;
