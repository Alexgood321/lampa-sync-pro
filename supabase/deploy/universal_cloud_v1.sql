-- Additive standalone Universal Sync v1 deployment, exact CI-tested SQL.
-- No changes to existing playback tables, policies or RPCs.
begin;
create schema lsp_universal_private;
revoke all on schema lsp_universal_private from public, anon, authenticated;
create table lsp_universal_private.delivery (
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
create index delivery_alias on lsp_universal_private.delivery(owner_id,target_scope,numeric_id);
create table lsp_universal_private.source_event (
 owner_id uuid not null,
 source_scope text not null check (source_scope ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 event_key text not null check (event_key ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 target_scope text not null,
 target_group text not null,
 media_key text not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key (owner_id,source_scope,event_key,target_scope,target_group),
 foreign key (owner_id,target_scope,target_group,media_key) references lsp_universal_private.delivery(owner_id,target_scope,target_group,media_key)
);
alter table lsp_universal_private.delivery enable row level security;
alter table lsp_universal_private.source_event enable row level security;
revoke all on all tables in schema lsp_universal_private from public, anon, authenticated;
-- A narrow transition RPC, rather than granting arbitrary table mutation.
-- User-facing credentials and stable account binding are NOT implemented here.
create function lsp_universal_private.transition(
 p_action text, p_target text, p_group text, p_media text,
 p_source text default null, p_event text default null, p_worker uuid default null,
 p_fence bigint default null, p_revision bigint default null, p_observation text default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
 u uuid := auth.uid();
 d lsp_universal_private.delivery%rowtype;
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
   select media_key into prior_media from lsp_universal_private.source_event
    where owner_id=u and source_scope=p_source and event_key=p_event and target_scope=p_target and target_group=p_group;
   if found and prior_media<>p_media then return jsonb_build_object('status','event_conflict'); end if;
   if exists(select 1 from lsp_universal_private.delivery where owner_id=u and target_scope=p_target and numeric_id=alias_id and media_key<>p_media) then
      return jsonb_build_object('status','numeric_alias_conflict');
   end if;
   insert into lsp_universal_private.delivery(owner_id,target_scope,target_group,media_key)
    values(u,p_target,p_group,p_media) on conflict do nothing;
   insert into lsp_universal_private.source_event(owner_id,source_scope,event_key,target_scope,target_group,media_key)
    values(u,p_source,p_event,p_target,p_group,p_media) on conflict do nothing;
 end if;
 select * into d from lsp_universal_private.delivery where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media for update;
 if not found then return jsonb_build_object('status','not_found'); end if;
 if p_action='claim' then
   if p_worker is null then raise exception 'worker_required' using errcode='22023'; end if;
   -- An attempted delivery never becomes pending after expiry. Its outcome is unknown.
   if d.state='attempted' and d.lease_until<=t then
     update lsp_universal_private.delivery set state='uncertain',worker=null,lease_until=null,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif d.state='pending' or (d.state='leased' and d.lease_until<=t) then
     if exists(select 1 from lsp_universal_private.delivery where owner_id=u and target_scope=p_target and numeric_id=alias_id
       and target_group<>p_group and (state in ('attempted','uncertain') or (state='leased' and lease_until>t))) then
        return jsonb_build_object('status','alias_busy');
     end if;
     update lsp_universal_private.delivery set state='leased',worker=p_worker,lease_until=t+interval '60 seconds',fence=fence+1,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif d.state='leased' then
     return jsonb_build_object('status','busy');
   end if;
 elsif p_action in ('observe','arm','finish') then
   if p_worker is null or p_fence is null or d.worker is distinct from p_worker or d.fence<>p_fence or d.lease_until is null or d.lease_until<=t then
      return jsonb_build_object('status','stale_fence');
   end if;
   if p_action='observe' and d.state='leased' and p_observation='present' and p_revision>=0 then
     update lsp_universal_private.delivery set state='confirmed',worker=null,lease_until=null,receipt_revision=p_revision,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif p_action='arm' and d.state='leased' and p_observation='absent' and p_revision>=0 then
     update lsp_universal_private.delivery set state='attempted',before_revision=p_revision,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   elsif p_action='finish' and d.state='attempted' and p_observation in ('present','absent','unknown','conflict') then
     update lsp_universal_private.delivery set
      state=case when p_observation='present' and p_revision>=before_revision then 'confirmed' else 'uncertain' end,
      receipt_revision=case when p_observation='present' and p_revision>=before_revision then p_revision else null end,
      worker=null,lease_until=null,updated_at=t
      where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 elsif p_action='expire' then
   if d.state in ('leased','attempted') and d.lease_until<=t then
      update lsp_universal_private.delivery set state=case when state='attempted' then 'uncertain' else 'pending' end,
        worker=null,lease_until=null,updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   end if;
 elsif p_action='suppress' then
   if d.state='confirmed' and p_observation='absent' and p_revision>=d.receipt_revision then
     update lsp_universal_private.delivery set state='suppressed',updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 elsif p_action='reconcile' then
   -- Positive readback only. Absent/unknown can NEVER authorize an automatic retry.
   if d.state='uncertain' and p_observation='present' and p_revision>=d.before_revision then
     update lsp_universal_private.delivery set state='confirmed',receipt_revision=p_revision,updated_at=t
       where owner_id=u and target_scope=p_target and target_group=p_group and media_key=p_media returning * into d;
   else return jsonb_build_object('status','invalid_transition'); end if;
 end if;
 return jsonb_build_object('status',d.state,'fence',d.fence,'lease_until',d.lease_until,'receipt_revision',d.receipt_revision);
end;
$$;
revoke all on function lsp_universal_private.transition(text,text,text,text,text,text,uuid,bigint,bigint,text) from public,anon,authenticated;

-- One explicitly enrolled coordinator per owner. The binding is fixed until
-- a deliberate future migration; no rebind from another device or account.
create table lsp_universal_private.binding(
 owner_id uuid primary key,
 device_id uuid not null,
 target_scope text not null,
 source_scope text not null,
 seed_revision bigint,
 enabled boolean not null default true,
 created_at timestamptz not null default clock_timestamp()
);
create table lsp_universal_private.seen_book(
 owner_id uuid not null references lsp_universal_private.binding(owner_id),
 media_key text not null check(media_key ~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$'),
 primary key(owner_id,media_key)
);
create table lsp_universal_private.mapping(
 owner_id uuid not null references lsp_universal_private.binding(owner_id),
 source_id text not null check(source_id ~ '^[1-9][0-9]{0,11}$'),
 media_key text not null check(media_key ~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$'),
 evidence text not null check(evidence in ('verified_external_id','manual_confirmed')),
 external_id text check(external_id is null or external_id ~ '^tt[0-9]{7,12}$'),
 primary key(owner_id,source_id)
);
alter table lsp_universal_private.binding enable row level security;
alter table lsp_universal_private.seen_book enable row level security;
alter table lsp_universal_private.mapping enable row level security;
revoke all on all tables in schema lsp_universal_private from public,anon,authenticated;
create function lsp_universal_private.gateway(
 p_action text,p_device uuid,p_cub_user text,p_cub_profile text,p_source text,p_data jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 u uuid:=auth.uid(); b lsp_universal_private.binding%rowtype;
 tgt text; src text; v text; sid text; m text; ev text; ext text; rev bigint; r jsonb; oldm text; rows jsonb;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_device is null or p_cub_user is null or p_cub_user !~ '^[A-Za-z0-9_-]{1,60}$'
 or p_cub_profile is null or p_cub_profile !~ '^[A-Za-z0-9_-]{1,60}$' or p_source is null or length(p_source) not between 1 and 1024
 or p_action is null or p_action not in ('bind','status','pause','seed','enqueue','work','claim','observe','arm','finish','expire','reconcile')
 or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text)>500000 then
   return jsonb_build_object('status','invalid_request');
 end if;
 if not exists(select 1 from public.lsp_devices where user_id=u and device_id=p_device) then return jsonb_build_object('status','device_unregistered');end if;
 tgt:='cub:'||p_cub_user||':'||p_cub_profile;
 src:='hdrezka:'||encode(sha256(convert_to(p_source,'UTF8')),'hex');
 -- Serialize all calls per enrolled owner, then use the tested destination
 -- ledger's alias lock and fencing. No other owner or device can claim its work.
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('universal-owner',u)::text,3));
 select * into b from lsp_universal_private.binding where owner_id=u for update;
 if not found then
   if p_action<>'bind' then return jsonb_build_object('status','not_bound');end if;
   insert into lsp_universal_private.binding(owner_id,device_id,target_scope,source_scope) values(u,p_device,tgt,src) returning * into b;
 elsif b.device_id<>p_device or b.target_scope<>tgt or b.source_scope<>src then
   return jsonb_build_object('status','binding_conflict');
 end if;
 if p_action='bind' then
   update lsp_universal_private.binding set enabled=true where owner_id=u;
   return jsonb_build_object('status','bound','seeded',b.seed_revision is not null);
 elsif p_action='pause' then
   update lsp_universal_private.binding set enabled=false where owner_id=u;
   return jsonb_build_object('status','paused');
 elsif p_action='status' then
   select coalesce(jsonb_object_agg(state,c),'{}'::jsonb) into rows from
    (select state,count(*) c from lsp_universal_private.delivery where owner_id=u and target_scope=tgt group by state) q;
   return jsonb_build_object('status',case when b.enabled then 'bound' else 'paused' end,'seeded',b.seed_revision is not null,'counts',rows);
 end if;
 if not b.enabled then return jsonb_build_object('status','paused');end if;
 if p_action='seed' then
   v:=p_data->>'revision';
   if v is null or v !~ '^[0-9]{1,16}$' or jsonb_typeof(p_data->'keys') is distinct from 'array' then return jsonb_build_object('status','invalid_seed');end if;
   rev:=v::bigint;
   if jsonb_array_length(p_data->'keys')>10000 or exists(select 1 from jsonb_array_elements(p_data->'keys') j(v) where jsonb_typeof(j.v)<>'string' or (j.v#>>'{}') !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$')
      then return jsonb_build_object('status','invalid_seed');end if;
   if b.seed_revision is not null and rev<b.seed_revision then return jsonb_build_object('status','stale_seed');end if;
   insert into lsp_universal_private.seen_book(owner_id,media_key) select u,j.v from jsonb_array_elements_text(p_data->'keys') j(v) on conflict do nothing;
   update lsp_universal_private.binding set seed_revision=rev where owner_id=u;
   return jsonb_build_object('status','seeded','revision',rev);
 end if;
 if b.seed_revision is null then return jsonb_build_object('status','seed_required');end if;
 if p_action='work' then
   select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into rows from (
     select d.media_key,d.state,(select min(mp.source_id) from lsp_universal_private.mapping mp where mp.owner_id=u and mp.media_key=d.media_key) source_id
     from lsp_universal_private.delivery d where d.owner_id=u and d.target_scope=tgt and d.target_group='book' and d.state in ('pending','leased','attempted','uncertain')
     order by case when d.state in ('pending','leased') then 0 else 1 end,d.created_at limit 10
   ) q;
   return jsonb_build_object('status','work','items',rows);
 end if;
 m:=p_data->>'media';
 if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_media');end if;
 if p_action='enqueue' then
   sid:=p_data->>'source_id';ev:=p_data->>'evidence';ext:=p_data->>'external_id';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev='manual_confirmed' and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
   select media_key into oldm from lsp_universal_private.mapping where owner_id=u and source_id=sid;
   if found and oldm<>m then return jsonb_build_object('status','mapping_conflict');end if;
   r:=lsp_universal_private.transition('enqueue',tgt,'book',m,src,sid);
   if r->>'status' in ('event_conflict','numeric_alias_conflict') then return r;end if;
   insert into lsp_universal_private.mapping(owner_id,source_id,media_key,evidence,external_id) values(u,sid,m,ev,ext) on conflict do nothing;
   -- Once observed in CUB, never automatically resurrect a deleted book.
   if exists(select 1 from lsp_universal_private.seen_book where owner_id=u and media_key=m) and r->>'status'='pending' then
     update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp()
       where owner_id=u and target_scope=tgt and target_group='book' and media_key=m and state='pending';
     return jsonb_build_object('status','suppressed');
   end if;
   return r;
 end if;
 if not exists(select 1 from lsp_universal_private.mapping where owner_id=u and media_key=m) then return jsonb_build_object('status','mapping_required');end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.seen_book where owner_id=u and media_key=m) then
   update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp() where owner_id=u and target_scope=tgt and target_group='book' and media_key=m and state='pending';
 end if;
 if p_data ? 'revision' and p_data->>'revision' is not null then
   v:=p_data->>'revision';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 end if;
 v:=p_data->>'fence';
 if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;
 r:=lsp_universal_private.transition(p_action,tgt,'book',m,null,null,p_device,v::bigint,rev,p_data->>'observation');
 if r->>'status'='confirmed' then insert into lsp_universal_private.seen_book(owner_id,media_key) values(u,m) on conflict do nothing;end if;
 return r;
end;$$;
revoke all on function lsp_universal_private.gateway(text,uuid,text,text,text,jsonb) from public,anon,authenticated;
-- The API endpoint itself is SECURITY INVOKER. The private implementation
-- enforces owner, registered device, binding and allowed actions.
grant usage on schema lsp_universal_private to authenticated;
grant execute on function lsp_universal_private.gateway(text,uuid,text,text,text,jsonb) to authenticated;
create function public.lsp_us_v1(p_action text,p_device uuid,p_cub_user text,p_cub_profile text,p_source text,p_data jsonb default '{}'::jsonb)
 returns jsonb language sql security invoker set search_path=pg_catalog as $$
 select lsp_universal_private.gateway(p_action,p_device,p_cub_user,p_cub_profile,p_source,p_data)
$$;
revoke all on function public.lsp_us_v1(text,uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.lsp_us_v1(text,uuid,text,text,text,text,jsonb) to authenticated;
commit;
