-- PROTOTYPE ONLY: applied by disposable CI, NOT a production migration.
-- CUB remains authoritative. Never stores tokens, cookies, URLs, titles or playback.
begin;
create schema lsp_universal_stage;
revoke all on schema lsp_universal_stage from public, anon, authenticated;
create table lsp_universal_stage.delivery (
 owner_id uuid not null,
 target_scope text not null check (target_scope ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 target_group text not null check (target_group in ('book','wath','like','history')),
 media_key text not null check (media_key ~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$'),
 numeric_id text generated always as (split_part(media_key, ':', 3)) stored,
 state text not null default 'pending' check (state in ('pending','leased','attempted','uncertain','confirmed','suppressed')),
 fence bigint not null default 0 check (fence >= 0),
 worker uuid,
 lease_until timestamptz,
 before_revision bigint check (before_revision >= 0),
 receipt_revision bigint check (receipt_revision >= 0),
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 primary key (owner_id,target_scope,target_group,media_key),
 check ((state in ('leased','attempted')) = (worker is not null and lease_until is not null))
);
create index delivery_alias on lsp_universal_stage.delivery(owner_id,target_scope,numeric_id);
create table lsp_universal_stage.source_event (
 owner_id uuid not null,
 source_scope text not null check (source_scope ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 event_key text not null check (event_key ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 target_scope text not null,
 target_group text not null,
 media_key text not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key (owner_id,source_scope,event_key,target_scope,target_group),
 foreign key (owner_id,target_scope,target_group,media_key) references lsp_universal_stage.delivery(owner_id,target_scope,target_group,media_key)
);
alter table lsp_universal_stage.delivery enable row level security;
alter table lsp_universal_stage.source_event enable row level security;
revoke all on all tables in schema lsp_universal_stage from public, anon, authenticated;
-- A narrow transition RPC, rather than granting arbitrary table mutation.
-- User-facing credentials and stable account binding are NOT implemented here.
create function public.lsp_us_stage_transition(
 p_action text, p_target text, p_group text, p_media text,
 p_source text default null, p_event text default null, p_worker uuid default null,
 p_fence bigint default null, p_revision bigint default null, p_observation text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
 u uuid := auth.uid();
 d lsp_universal_stage.delivery%rowtype;
 alias_id text;
 t timestamptz;
 prior_media text;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501'; end if;
 if p_action is null or p_action not in ('enqueue','claim','observe','arm','finish','expire','suppress','reconcile','status') or
    p_target is null or p_target !~ '^[A-Za-z0-9_.:-]{1,128}$' or
    p_group is null or p_group not in ('book','wath','like','history') or
    p_media is null or p_media !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then
   raise exception 'invalid_scope_or_action' using errcode='22023';
 end if;
 alias_id:=split_part(p_media,':',3);
 -- Numeric alias lock deliberately spans every group and content type.
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(u,p_target,alias_id)::text,0));
 t:=clock_timestamp();
 if p_action='enqueue' then
   if p_source is null or p_source !~ '^[A-Za-z0-9_.:-]{1,128}$' or p_event is null or p_event !~ '^[A-Za-z0-9_.:-]{1,128}$' then
      raise exception 'invalid_source_event' using errcode='22023';
   end if;
   -- Prevent one source event from being mapped to two media keys.
   perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('source',u,p_source,p_event,p_target,p_group)::text,1));
   select media_key into prior_media from lsp_universal_stage.source_event
    where owner_id=u and source_scope=p_source and event_key=p_event and target_scope=p_target and target_group=p_group;
   if found and prior_media<>p_media then return jsonb_build_object('status','event_conflict'); end if;
   if exists(select 1 from lsp_universal_stage.delivery where owner_id=u and target_scope=p_target and numeric_id=alias_id and media_key<>p_media) then
      return jsonb_build_object('status','numeric_alias_conflict');
   end if;
   insert into lsp_universal_stage.delivery(owner_id,target_scope,target_group,media_key)
    values(u,p_target,p_group,p_media) on conflict do nothing;
   insert into lsp_universal_stage.source_event(owner_id,source_scope,event_key,target_scope,target_group,media_key)
    values(u,p_source,p_event,p_target,p_group,p_media) on conflict do nothing;
 end if;
 select * into d from lsp_universal_stage.delivery where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media for update;
 if not found then return jsonb_build_object('status','not_found'); end if;
 if p_action='claim' then
   if p_worker is null then raise exception 'worker_required' using errcode='22023'; end if;
   -- An attempted delivery never becomes pending after expiry. Its outcome is unknown.
   if d.state='attempted' and d.lease_until<=t then
     update lsp_universal_stage.delivery set state='uncertain',worker=null,lease_until=null,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif d.state='pending' or (d.state='leased' and d.lease_until<=t) then
     if exists(select 1 from lsp_universal_stage.delivery where owner_id=u and target_scope=p_target and numeric_id=alias_id
       and target_group<>p_group and (state in ('attempted','uncertain') or (state='leased' and lease_until>t))) then
        return jsonb_build_object('status','alias_busy');
     end if;
     update lsp_universal_stage.delivery set state='leased',worker=p_worker,lease_until=t+interval '60 seconds',fence=fence+1,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif d.state='leased' then
     return jsonb_build_object('status','busy');
   end if;
 elsif p_action in ('observe','arm','finish') then
   if p_worker is null or p_fence is null or d.worker is distinct from p_worker or d.fence<>p_fence or d.lease_until is null or d.lease_until<=t then
      return jsonb_build_object('status','stale_fence');
   end if;
   if p_action='observe' and d.state='leased' and p_observation='present' and p_revision>=0 then
     update lsp_universal_stage.delivery set state='confirmed',worker=null,lease_until=null,receipt_revision=p_revision,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif p_action='arm' and d.state='leased' and p_observation='absent' and p_revision>=0 then
     update lsp_universal_stage.delivery set state='attempted',before_revision=p_revision,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif p_action='finish' and d.state='attempted' and p_observation in ('present','absent','unknown','conflict') then
     update lsp_universal_stage.delivery set
      state=case when p_observation='present' and p_revision>=before_revision then 'confirmed' else 'uncertain' end,
      receipt_revision=case when p_observation='present' and p_revision>=before_revision then p_revision else null end,
      worker=null,lease_until=null,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 elsif p_action='expire' then
   if d.state in ('leased','attempted') and d.lease_until<=t then
      update lsp_universal_stage.delivery set state=case when state='attempted' then 'uncertain' else 'pending' end,
        worker=null,lease_until=null,updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   end if;
 elsif p_action='suppress' then
   if d.state='confirmed' and p_observation='absent' and p_revision>=d.receipt_revision then
     update lsp_universal_stage.delivery set state='suppressed',updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 elsif p_action='reconcile' then
   -- Positive readback only. Absent/unknown can NEVER authorize an automatic retry.
   if d.state='uncertain' and p_observation='present' and p_revision>=d.before_revision then
     update lsp_universal_stage.delivery set state='confirmed',receipt_revision=p_revision,updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 end if;
 return jsonb_build_object('status',d.state,'fence',d.fence,'lease_until',d.lease_until,'receipt_revision',d.receipt_revision);
end;
$$;
revoke all on function public.lsp_us_stage_transition(text,text,text,text,text,text,uuid,bigint,bigint,text) from public,anon,authenticated;
grant execute on function public.lsp_us_stage_transition(text,text,text,text,text,text,uuid,bigint,bigint,text) to authenticated;
commit;
