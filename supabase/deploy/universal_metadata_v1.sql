-- Additive evidence type only; existing queue receipts and bindings remain intact.
begin;
alter table lsp_universal_private.mapping drop constraint mapping_evidence_check;
alter table lsp_universal_private.mapping add constraint mapping_evidence_check check(evidence in ('verified_external_id','manual_confirmed','matched_metadata'));
create or replace function lsp_universal_private.gateway(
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
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id','matched_metadata') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev in ('manual_confirmed','matched_metadata') and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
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
revoke all on function lsp_universal_private.gateway(text,uuid,text,text,text,jsonb) from public,anon;
grant execute on function lsp_universal_private.gateway(text,uuid,text,text,text,jsonb) to authenticated;
commit;
