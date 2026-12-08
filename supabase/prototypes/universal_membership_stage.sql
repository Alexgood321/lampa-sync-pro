-- PROTOTYPE ONLY; follows universal_queue_stage.sql in disposable CI.
begin;
create table lsp_universal_stage.collection_head(
 owner_id uuid not null,
 source_scope text not null check(source_scope ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 target_scope text not null check(target_scope ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 collection_id text not null check(collection_id ~ '^[1-9][0-9]{0,11}$'),
 revision bigint not null check(revision>0),
 updated_at timestamptz not null default clock_timestamp(),
 primary key(owner_id,source_scope,target_scope,collection_id)
);
create table lsp_universal_stage.membership(
 owner_id uuid not null, source_scope text not null,target_scope text not null,collection_id text not null,
 source_id text not null check(source_id ~ '^[1-9][0-9]{0,11}$'),
 generation bigint not null check(generation>0),
 active boolean not null,
 primary key(owner_id,source_scope,target_scope,collection_id,source_id),
 foreign key(owner_id,source_scope,target_scope,collection_id) references lsp_universal_stage.collection_head
);
create table lsp_universal_stage.membership_event(
 owner_id uuid not null,source_scope text not null,target_scope text not null,collection_id text not null,source_id text not null,
 generation bigint not null check(generation>0),
 state text not null check(state in ('pending_mapping','cancelled','queued','conflict')),
 media_key text,
 evidence text check(evidence in ('verified_external_id','manual_confirmed')),
 created_at timestamptz not null default clock_timestamp(),
 primary key(owner_id,source_scope,target_scope,collection_id,source_id,generation),
 foreign key(owner_id,source_scope,target_scope,collection_id,source_id) references lsp_universal_stage.membership,
 check((media_key is null)=(evidence is null))
);
alter table lsp_universal_stage.collection_head enable row level security;
alter table lsp_universal_stage.membership enable row level security;
alter table lsp_universal_stage.membership_event enable row level security;
revoke all on all tables in schema lsp_universal_stage from public,anon,authenticated;

create function public.lsp_us_stage_ingest(
 p_source text,p_target text,p_collection text,p_expected_revision bigint,p_ids jsonb,p_complete boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 u uuid:=auth.uid(); oldrev bigint; fresh bigint; added bigint:=0; removed bigint:=0; members bigint;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_source is null or p_source !~ '^[A-Za-z0-9_.:-]{1,128}$' or p_target is null or p_target !~ '^[A-Za-z0-9_.:-]{1,128}$'
 or p_collection is null or p_collection !~ '^[1-9][0-9]{0,11}$' or p_expected_revision is null or p_expected_revision<0
 or p_complete is distinct from true or jsonb_typeof(p_ids) is distinct from 'array' then
   return jsonb_build_object('status','snapshot_rejected');
 end if;
 if jsonb_array_length(p_ids)>20000 or exists(select 1 from jsonb_array_elements(p_ids) as j(v)
 where jsonb_typeof(v)<>'string' or (v#>>'{}') !~ '^[1-9][0-9]{0,11}$') then return jsonb_build_object('status','snapshot_rejected');end if;
 select count(distinct v) into members from jsonb_array_elements_text(p_ids) as j(v);
 if members<>jsonb_array_length(p_ids) then return jsonb_build_object('status','duplicate_membership');end if;
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('collection',u,p_source,p_target,p_collection)::text,2));
 select revision into oldrev from lsp_universal_stage.collection_head where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection for update;
 if coalesce(oldrev,0)<>p_expected_revision then return jsonb_build_object('status','stale_snapshot','revision',coalesce(oldrev,0));end if;
 fresh:=coalesce(oldrev,0)+1;
 if oldrev is null then
   insert into lsp_universal_stage.collection_head(owner_id,source_scope,target_scope,collection_id,revision) values(u,p_source,p_target,p_collection,fresh);
   insert into lsp_universal_stage.membership(owner_id,source_scope,target_scope,collection_id,source_id,generation,active)
      select u,p_source,p_target,p_collection,v,1,true from jsonb_array_elements_text(p_ids) as j(v);
   return jsonb_build_object('status','baseline','revision',fresh,'members',members,'additions',0,'removed',0);
 end if;
 -- New membership or genuine reappearance increments generation. Event and head
 -- are committed together; no source cursor advance without a durable observation.
 with changed as (
   insert into lsp_universal_stage.membership as m(owner_id,source_scope,target_scope,collection_id,source_id,generation,active)
    select u,p_source,p_target,p_collection,v,1,true from jsonb_array_elements_text(p_ids) as j(v)
   on conflict(owner_id,source_scope,target_scope,collection_id,source_id) do update set generation=m.generation+1,active=true
    where not m.active
   returning source_id,generation
 ), emitted as (
   insert into lsp_universal_stage.membership_event(owner_id,source_scope,target_scope,collection_id,source_id,generation,state)
    select u,p_source,p_target,p_collection,source_id,generation,'pending_mapping' from changed returning 1
 )
 select count(*) into added from emitted;
 update lsp_universal_stage.membership m set active=false where m.owner_id=u and m.source_scope=p_source and m.target_scope=p_target and m.collection_id=p_collection and m.active and not(p_ids ? m.source_id);
 get diagnostics removed=row_count;
 update lsp_universal_stage.membership_event e set state='cancelled'
  where e.owner_id=u and e.source_scope=p_source and e.target_scope=p_target and e.collection_id=p_collection and e.state='pending_mapping'
  and not exists(select 1 from lsp_universal_stage.membership m where m.owner_id=e.owner_id and m.source_scope=e.source_scope and m.target_scope=e.target_scope and m.collection_id=e.collection_id and m.source_id=e.source_id and m.generation=e.generation and m.active);
 update lsp_universal_stage.collection_head set revision=fresh,updated_at=clock_timestamp()
  where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection;
 return jsonb_build_object('status','accepted','revision',fresh,'members',members,'additions',added,'removed',removed);
end;$$;

create function public.lsp_us_stage_pending(p_source text,p_target text,p_collection text,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare u uuid:=auth.uid(); rev bigint; events jsonb;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'invalid_limit';end if;
 select revision into rev from lsp_universal_stage.collection_head where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection;
 select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into events from (
 select source_id,generation from lsp_universal_stage.membership_event
 where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection and state='pending_mapping'
 order by created_at,source_id,generation limit p_limit) q;
 return jsonb_build_object('revision',coalesce(rev,0),'events',events);
end;$$;

create function public.lsp_us_stage_map(
 p_source text,p_target text,p_collection text,p_id text,p_generation bigint,p_media text,p_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare u uuid:=auth.uid(); e lsp_universal_stage.membership_event%rowtype; r jsonb; k text;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_source is null or p_source !~ '^[A-Za-z0-9_.:-]{1,128}$' or p_target is null or p_target !~ '^[A-Za-z0-9_.:-]{1,128}$'
 or p_collection is null or p_collection !~ '^[1-9][0-9]{0,11}$' or p_id is null or p_id !~ '^[1-9][0-9]{0,11}$'
 or p_generation is null or p_generation<1 or p_media is null or p_media !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$'
 or p_evidence is null or p_evidence not in ('verified_external_id','manual_confirmed') then return jsonb_build_object('status','mapping_rejected');end if;
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('collection',u,p_source,p_target,p_collection)::text,2));
 select * into e from lsp_universal_stage.membership_event where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection and source_id=p_id and generation=p_generation for update;
 if not found then return jsonb_build_object('status','event_missing');end if;
 if e.state='queued' then return jsonb_build_object('status',case when e.media_key=p_media then 'queued' else 'mapping_conflict' end);end if;
 if e.state<>'pending_mapping' then return jsonb_build_object('status',e.state);end if;
 if not exists(select 1 from lsp_universal_stage.membership m where m.owner_id=u and m.source_scope=p_source and m.target_scope=p_target and m.collection_id=p_collection and m.source_id=p_id and m.generation=p_generation and m.active)
 then return jsonb_build_object('status','membership_inactive');end if;
 k:=p_collection||':'||p_id||':'||p_generation::text;
 r:=public.lsp_us_stage_transition('enqueue',p_target,'book',p_media,p_source,k);
 if r->>'status' in ('event_conflict','numeric_alias_conflict') then
   update lsp_universal_stage.membership_event set state='conflict',media_key=p_media,evidence=p_evidence
    where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection and source_id=p_id and generation=p_generation;
   return jsonb_build_object('status','conflict','reason',r->>'status');
 end if;
 if r->>'status' not in ('pending','leased','attempted','uncertain','confirmed','suppressed') then raise exception 'queue_transition_rejected';end if;
 update lsp_universal_stage.membership_event set state='queued',media_key=p_media,evidence=p_evidence
  where owner_id=u and source_scope=p_source and target_scope=p_target and collection_id=p_collection and source_id=p_id and generation=p_generation;
 return jsonb_build_object('status','queued','delivery',r->>'status');
end;$$;
revoke all on function public.lsp_us_stage_ingest(text,text,text,bigint,jsonb,boolean),public.lsp_us_stage_pending(text,text,text,integer),public.lsp_us_stage_map(text,text,text,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.lsp_us_stage_ingest(text,text,text,bigint,jsonb,boolean),public.lsp_us_stage_pending(text,text,text,integer),public.lsp_us_stage_map(text,text,text,text,bigint,text,text) to authenticated;
commit;
