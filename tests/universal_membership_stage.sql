\set ON_ERROR_STOP on
begin;
create function pg_temp.eq(r jsonb, k text, expected text) returns void language plpgsql as $$
begin if r->>k is distinct from expected then raise exception 'expected % = %, got %',k,expected,r;end if;end;$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','44444444-4444-4444-4444-444444444444',true);
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',0,'["10","11"]',true),'status','baseline');
select pg_temp.eq(public.lsp_us_stage_pending('hd1','cub1','7'),'events','[]');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',0,'["10","11","12"]',true),'status','stale_snapshot');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',1,'[]',false),'status','snapshot_rejected');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',1,'["10","10"]',true),'status','duplicate_membership');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',1,'[10]',true),'status','snapshot_rejected');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',1,'["10","11","12"]',true),'additions','1');
select pg_temp.eq(public.lsp_us_stage_pending('hd1','cub1','7'),'events','[{"source_id": "12", "generation": 1}]');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','12',1,'tmdb:movie:123','title_only'),'status','mapping_rejected');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','10',1,'tmdb:movie:100','manual_confirmed'),'status','event_missing');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','12',1,'tmdb:movie:123','manual_confirmed'),'status','queued');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','12',1,'tmdb:movie:123','manual_confirmed'),'status','queued');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','12',1,'tmdb:tv:123','manual_confirmed'),'status','mapping_conflict');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',2,'["10","11","12","13"]',true),'additions','1');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',3,'["10","11","12"]',true),'removed','1');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','13',1,'tmdb:tv:130','manual_confirmed'),'status','cancelled');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub1','7',4,'["10","11","12","13"]',true),'additions','1');
select pg_temp.eq(public.lsp_us_stage_pending('hd1','cub1','7'),'events','[{"source_id": "13", "generation": 2}]');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','13',2,'tmdb:tv:123','verified_external_id'),'status','conflict');
select pg_temp.eq(public.lsp_us_stage_ingest('hd2','cub1','7',0,'["10","11","12","13"]',true),'status','baseline');
select pg_temp.eq(public.lsp_us_stage_pending('hd2','cub1','7'),'events','[]');
select pg_temp.eq(public.lsp_us_stage_ingest('hd1','cub2','7',0,'["10","11","12","13"]',true),'status','baseline');
select pg_temp.eq(public.lsp_us_stage_pending('hd1','cub2','7'),'events','[]');
select set_config('request.jwt.claim.sub','55555555-5555-5555-5555-555555555555',true);
select pg_temp.eq(public.lsp_us_stage_pending('hd1','cub1','7'),'revision','0');
select pg_temp.eq(public.lsp_us_stage_map('hd1','cub1','7','12',1,'tmdb:movie:123','manual_confirmed'),'status','event_missing');
reset role;
do $$begin
 if (select count(*) from lsp_universal_stage.delivery where owner_id='44444444-4444-4444-4444-444444444444')<>1 then raise exception 'delivery dedup or baseline failed';end if;
 if (select count(*) from lsp_universal_stage.membership_event where owner_id='44444444-4444-4444-4444-444444444444' and state='queued')<>1 then raise exception 'unexpected queue entries';end if;
 if has_function_privilege('anon','public.lsp_us_stage_ingest(text,text,text,bigint,jsonb,boolean)','EXECUTE') then raise exception 'anon ingest exposed';end if;
end$$;
rollback;
