\set ON_ERROR_STOP on
begin;
-- Temporary test helpers execute as caller.
create function pg_temp.expect(r jsonb, expected text) returns void language plpgsql as $$
begin if r->>'status' is distinct from expected then raise exception 'expected %, got %',expected,r;end if;end;$$;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',true);
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:100','hd1','event1'),'pending');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:100','hd1','event1'),'pending');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:100','kp1','event1'),'pending');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:101','hd1','event1'),'event_conflict');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','history','tmdb:tv:100','hd1','event2'),'numeric_alias_conflict');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','history','tmdb:movie:100','hd1','event2'),'pending');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:movie:100',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),'leased');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'busy');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','history','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'alias_busy');
select pg_temp.expect(public.lsp_us_stage_transition('arm','cub1','book','tmdb:movie:100',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',p_fence=>0,p_revision=>10,p_observation=>'absent'),'stale_fence');
select pg_temp.expect(public.lsp_us_stage_transition('arm','cub1','book','tmdb:movie:100',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',p_fence=>1,p_revision=>10,p_observation=>'unknown'),'invalid_transition');
select pg_temp.expect(public.lsp_us_stage_transition('arm','cub1','book','tmdb:movie:100',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',p_fence=>1,p_revision=>10,p_observation=>'absent'),'attempted');
select pg_temp.expect(public.lsp_us_stage_transition('finish','cub1','book','tmdb:movie:100',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',p_fence=>1,p_revision=>9,p_observation=>'present'),'uncertain');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'uncertain');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','history','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'alias_busy');
select pg_temp.expect(public.lsp_us_stage_transition('reconcile','cub1','book','tmdb:movie:100',p_revision=>11,p_observation=>'absent'),'invalid_transition');
select pg_temp.expect(public.lsp_us_stage_transition('reconcile','cub1','book','tmdb:movie:100',p_revision=>11,p_observation=>'present'),'confirmed');
select pg_temp.expect(public.lsp_us_stage_transition('suppress','cub1','book','tmdb:movie:100',p_revision=>10,p_observation=>'absent'),'invalid_transition');
select pg_temp.expect(public.lsp_us_stage_transition('suppress','cub1','book','tmdb:movie:100',p_revision=>12,p_observation=>'absent'),'suppressed');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:100','kp1','event3'),'suppressed');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'suppressed');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','history','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'leased');
select pg_temp.expect(public.lsp_us_stage_transition('observe','cub1','history','tmdb:movie:100',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',p_fence=>1,p_revision=>12,p_observation=>'present'),'confirmed');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:tv:200','hd1','event4'),'pending');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:tv:200',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),'leased');
reset role;
update lsp_universal_stage.delivery set lease_until=clock_timestamp()-interval '1 second' where media_key='tmdb:tv:200';
set local role authenticated;
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:tv:200',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),'leased');
select pg_temp.expect(public.lsp_us_stage_transition('arm','cub1','book','tmdb:tv:200',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',p_fence=>1,p_revision=>12,p_observation=>'absent'),'stale_fence');
select pg_temp.expect(public.lsp_us_stage_transition('arm','cub1','book','tmdb:tv:200',p_worker=>'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',p_fence=>2,p_revision=>12,p_observation=>'absent'),'attempted');
reset role;
update lsp_universal_stage.delivery set lease_until=clock_timestamp()-interval '1 second' where media_key='tmdb:tv:200';
set local role authenticated;
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:tv:200',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),'uncertain');
select pg_temp.expect(public.lsp_us_stage_transition('claim','cub1','book','tmdb:tv:200',p_worker=>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),'uncertain');
-- Different account can neither see nor mutate the first account's ledger.
select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',true);
select pg_temp.expect(public.lsp_us_stage_transition('status','cub1','book','tmdb:movie:100'),'not_found');
select pg_temp.expect(public.lsp_us_stage_transition('enqueue','cub1','book','tmdb:movie:100','hd1','event1'),'pending');
do $$begin
  if has_schema_privilege(current_user,'lsp_universal_stage','USAGE') then raise exception 'private schema exposed';end if;
  if has_table_privilege(current_user,(select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='lsp_universal_stage' and c.relname='delivery'),'UPDATE') then raise exception 'direct update exposed';end if;
end$$;
reset role;
do $$begin
 if has_function_privilege('anon','public.lsp_us_stage_transition(text,text,text,text,text,text,uuid,bigint,bigint,text)','EXECUTE') then raise exception 'anon execute exposed';end if;
 if (select count(*) from lsp_universal_stage.source_event where owner_id='11111111-1111-1111-1111-111111111111' and media_key='tmdb:movie:100' and target_group='book')<>3 then raise exception 'source event dedup failed';end if;
 if (select count(*) from lsp_universal_stage.delivery where owner_id='11111111-1111-1111-1111-111111111111' and media_key='tmdb:movie:100' and target_group='book')<>1 then raise exception 'destination dedup failed';end if;
end$$;
rollback;
