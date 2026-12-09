-- Additive, history-only, compatible with 0.2.1; never releases attempted writes.
begin;
alter table lsp_universal_private.delivery
 add column preflight_retry_after timestamptz,
 add column preflight_reason text,
 add column preflight_failures integer not null default 0 check(preflight_failures>=0);
create function lsp_universal_private.delivery_health(u uuid) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 with active as (
  select d.* from lsp_universal_private.delivery d
  join lsp_universal_private.binding b on b.owner_id=d.owner_id and b.target_scope=d.target_scope and b.enabled
  join lsp_universal_private.history_config h on h.owner_id=d.owner_id and h.enabled
  where d.owner_id=u and d.target_group='history' and d.state in ('pending','leased','attempted','uncertain')
  and exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=d.media_key and
     (i.intent_mode='manual' or (i.intent_mode in ('auto','auto_delta') and h.auto_enabled) or
      (i.intent_mode='backfill' and exists(select 1 from lsp_universal_private.history_import j where j.owner_id=u and j.target_scope=d.target_scope and j.phase='running'))))
 ), latest as (
  select max(d.updated_at) at from lsp_universal_private.delivery d join lsp_universal_private.binding b on b.owner_id=d.owner_id and b.target_scope=d.target_scope where d.owner_id=u and d.target_group='history' and d.state='confirmed'
 )
 select jsonb_build_object('delivery_waiting',(select count(*) from active),
 'delivery_deferred',(select count(*) from active where preflight_retry_after>statement_timestamp()),
 'delivery_reasons',(select coalesce(jsonb_object_agg(preflight_reason,n),'{}'::jsonb) from (select preflight_reason,count(*) n from active where preflight_retry_after>statement_timestamp() and preflight_reason is not null group by preflight_reason) q),
 'last_delivery',(select at from latest),
 'delivery_stalled',coalesce((select min(created_at)<statement_timestamp()-interval '15 minutes' from active),false) and coalesce((select at<statement_timestamp()-interval '15 minutes' from latest),true))
$$;
revoke all on function lsp_universal_private.delivery_health(uuid) from public,anon,authenticated;
create or replace function lsp_universal_private.history_gateway(
 p_action text,p_device uuid,p_cub_user text,p_cub_profile text,p_source text,p_data jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 u uuid:=auth.uid(); b lsp_universal_private.binding%rowtype; h lsp_universal_private.history_config%rowtype;
 tgt text; src text; v text; sid text; m text; ev text; ext text; rev bigint; r jsonb; oldm text; rows jsonb;
 mode text; at_ms bigint; prev_ms bigint; now_ms bigint; sn integer; ep integer; marker boolean; prior_state text; detected_ms bigint; delta_state lsp_universal_private.history_scan_state%rowtype;
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_device is null or p_cub_user is null or p_cub_user !~ '^[A-Za-z0-9_-]{1,60}$'
 or p_cub_profile is null or p_cub_profile !~ '^[A-Za-z0-9_-]{1,60}$' or p_source is null or length(p_source) not between 1 and 1024
 or p_action is null or p_action not in ('bind','status','pause','enable_auto','disable_auto','seed','snapshot','health','cycle','candidate_feedback','work_feedback','defer','import_request','import_status','import_work','import_pause','import_resume','import_feedback','lookup','enqueue','work','claim','observe','arm','finish','expire','reconcile')
 or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text)>(case when p_action='snapshot' then 1500000 else 500000 end) then
   return jsonb_build_object('status','invalid_request');
 end if;
 if not exists(select 1 from public.lsp_devices where user_id=u and device_id=p_device) then return jsonb_build_object('status','device_unregistered');end if;
 tgt:='cub:'||p_cub_user||':'||p_cub_profile;
 src:='hdrezka:'||encode(sha256(convert_to(p_source,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('universal-owner',u)::text,3));
 select * into b from lsp_universal_private.binding where owner_id=u for update;
 if not found then return jsonb_build_object('status','not_bound');end if;
 if b.device_id<>p_device or b.target_scope<>tgt or b.source_scope<>src then return jsonb_build_object('status','binding_conflict');end if;
 if not b.enabled then return jsonb_build_object('status','paused');end if;
 select * into h from lsp_universal_private.history_config where owner_id=u for update;
 if not found then
   if p_action<>'bind' then return jsonb_build_object('status','not_bound');end if;
   insert into lsp_universal_private.history_config(owner_id) values(u) returning * into h;
 end if;
 if p_action='bind' then
   update lsp_universal_private.history_config set enabled=true where owner_id=u;
   return jsonb_build_object('status','bound','seeded',h.seed_revision is not null,'pilot',h.pilot_confirmed,'auto',h.auto_enabled);
 elsif p_action='pause' then
   update lsp_universal_private.history_config set enabled=false,auto_enabled=false where owner_id=u;
   return jsonb_build_object('status','paused');
 elsif p_action='status' then
   select coalesce(jsonb_object_agg(state,c),'{}'::jsonb) into rows from
    (select state,count(*) c from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group='history' group by state) q;
   return jsonb_build_object('status',case when h.enabled then 'bound' else 'paused' end,'pilot',h.pilot_confirmed,'auto',h.auto_enabled,'seeded',h.seed_revision is not null,'counts',rows);
 elsif p_action='enable_auto' then
   if not h.enabled or not h.pilot_confirmed or h.seed_revision is null then return jsonb_build_object('status','pilot_required');end if;
   update lsp_universal_private.history_config set auto_enabled=true where owner_id=u;
   return jsonb_build_object('status','auto_enabled');
 elsif p_action='disable_auto' then
   update lsp_universal_private.history_config set auto_enabled=false where owner_id=u;
   return jsonb_build_object('status','auto_disabled');
 end if;
 if not h.enabled then return jsonb_build_object('status','paused');end if;
 if p_action like 'import_%' then return lsp_universal_private.history_import_control(u,tgt,p_action,p_data);end if;
 if p_action='health' then return lsp_universal_private.reliability_health(u);end if;
 if p_action='cycle' then return lsp_universal_private.reliability_cycle(u,p_data);end if;
 -- Capture source evidence even while CUB is unavailable.
 if p_action='snapshot' then return lsp_universal_private.history_snapshot(u,p_data);end if;
 if p_action='candidate_feedback' then
   sid:=p_data->>'source_id';ev:=p_data->>'reason';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev !~ '^[a-z_]{1,60}$' then return jsonb_build_object('status','invalid_feedback');end if;
   update lsp_universal_private.history_observed_source s set
     attempts=least(s.attempts+1,1000),last_error=ev,
     retry_after=clock_timestamp()+make_interval(secs=>least(21600,60*(1<<least(s.attempts,8)))),
     review_reason=case when s.attempts>=4 and ev in ('source_identity_missing','source_type_year_missing','source_title_missing','imdb_conflict','external_id_not_verified','multiple_exact_matches','original_not_found','details_disagree','director_conflict','runtime_conflict','corroboration_missing','mapping_conflict') then 'mapping_review' else s.review_reason end,
     review_from_ms=case when s.attempts>=4 and ev in ('source_identity_missing','source_type_year_missing','source_title_missing','imdb_conflict','external_id_not_verified','multiple_exact_matches','original_not_found','details_disagree','director_conflict','runtime_conflict','corroboration_missing','mapping_conflict') then s.eligible_from_ms else s.review_from_ms end
   where s.owner_id=u and s.source_id=sid and s.eligible_to_ms is not null and s.review_reason is null
     and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=sid);
   if not found then return jsonb_build_object('status','feedback_ignored');end if;
   return jsonb_build_object('status','feedback_saved');
 end if;
 if p_action='seed' then
   v:=p_data->>'revision';
   if v is null or v !~ '^[0-9]{1,16}$' or jsonb_typeof(p_data->'keys') is distinct from 'array' then return jsonb_build_object('status','invalid_seed');end if;
   rev:=v::bigint;
   if jsonb_array_length(p_data->'keys')>10000 or exists(select 1 from jsonb_array_elements(p_data->'keys') j(v) where jsonb_typeof(j.v)<>'string' or (j.v#>>'{}') !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$') then return jsonb_build_object('status','invalid_seed');end if;
   if h.seed_revision is not null and rev<h.seed_revision then return jsonb_build_object('status','stale_seed');end if;
   insert into lsp_universal_private.seen_history(owner_id,media_key) select u,j.v from jsonb_array_elements_text(p_data->'keys') j(v) on conflict do nothing;
   update lsp_universal_private.history_config set seed_revision=rev where owner_id=u;
   return jsonb_build_object('status','seeded','revision',rev);
 end if;
 if h.seed_revision is null then return jsonb_build_object('status','seed_required');end if;
 if p_action='lookup' then
   sid:=p_data->>'source_id';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_source');end if;
   select mp.media_key,mp.evidence,mp.external_id into m,ev,ext from lsp_universal_private.mapping mp where mp.owner_id=u and mp.source_id=sid;
   if not found then return jsonb_build_object('status','not_found');end if;
   return jsonb_build_object('status','mapped','media',m,'evidence',ev,'external_id',ext);
 elsif p_action='work' then
   select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into rows from (
     select d.media_key,d.state,(select min(i.source_id) from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=d.media_key) source_id
     from lsp_universal_private.delivery d where d.owner_id=u and d.target_scope=tgt and d.target_group='history' and d.state in ('pending','leased','attempted','uncertain')
       and (d.state not in ('pending','leased') or (coalesce(d.preflight_retry_after,'-infinity'::timestamptz)<=clock_timestamp() and (d.state='pending' or d.lease_until<=clock_timestamp())))
       and (d.state in ('attempted','uncertain') or exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.media_key=d.media_key and (x.intent_mode<>'backfill' or lsp_universal_private.history_import_allowed(u,x.source_id,tgt))))
     order by case when d.state in ('pending','leased') then 0 else 1 end,d.updated_at,d.created_at limit 100
   ) q;
   return jsonb_build_object('status','work','items',rows);
 end if;
 if p_action='work_feedback' then
   -- One bounded batch. Rotate work, never reset an attempt or permit a POST.
   if jsonb_typeof(p_data->'keys') is distinct from 'array' or jsonb_array_length(p_data->'keys')>100 or
      exists(select 1 from jsonb_array_elements(p_data->'keys') j(v) where jsonb_typeof(j.v)<>'string' or (j.v#>>'{}') !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$') then return jsonb_build_object('status','invalid_feedback');end if;
   update lsp_universal_private.delivery set updated_at=clock_timestamp()
     where owner_id=u and target_scope=tgt and target_group='history' and media_key in (select jsonb_array_elements_text(p_data->'keys'))
     and state in ('pending','leased','attempted','uncertain');
   return jsonb_build_object('status','feedback_saved');
 end if;
 m:=p_data->>'media';
 if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_media');end if;
 if p_action='enqueue' then
   sid:=p_data->>'source_id';ev:=p_data->>'evidence';ext:=p_data->>'external_id';mode:=p_data->>'mode';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id','matched_metadata') or mode is null or mode not in ('manual','auto','auto_delta','backfill') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev in ('manual_confirmed','matched_metadata') and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
   if mode in ('auto','auto_delta') and not(h.pilot_confirmed and h.auto_enabled) then return jsonb_build_object('status','pilot_required');end if;
   if mode='backfill' and (not h.pilot_confirmed or not lsp_universal_private.history_import_allowed(u,sid,tgt)) then
      return jsonb_build_object('status','import_not_authorized');end if;
   if p_data->>'source_date_ms' is not null then
      v:=p_data->>'source_date_ms';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_observation');end if;at_ms:=v::bigint;
   end if;
   if p_data->>'previous_scan_ms' is not null then
      v:=p_data->>'previous_scan_ms';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_observation');end if;prev_ms:=v::bigint;
   end if;
   now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
   if mode='auto' and (at_ms is null or prev_ms is null or at_ms<=prev_ms or at_ms>now_ms+120000 or at_ms<now_ms-2592000000) then return jsonb_build_object('status','date_unverified');end if;
   if mode='auto_delta' then
      select * into delta_state from lsp_universal_private.history_scan_state where owner_id=u;
      if not found or not delta_state.safe or delta_state.scanned_ms<now_ms-900000 then return jsonb_build_object('status','snapshot_unverified');end if;
      select s.eligible_from_ms,s.eligible_to_ms into prev_ms,detected_ms
        from lsp_universal_private.history_observed_source s
        where s.owner_id=u and s.source_id=sid and s.last_scan=delta_state.scan_no
          and s.eligible_from_ms is not null and s.eligible_to_ms> s.eligible_from_ms
          and s.review_reason is null
          and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=sid and ro.last_scan=delta_state.scan_no and not ro.quarantined);
      if not found then return jsonb_build_object('status','delta_unverified');end if;
      -- Exact playback timestamp, if supplied, remains distinct from detection.
      if at_ms is not null and (at_ms>now_ms+120000 or at_ms<now_ms-2592000000) then return jsonb_build_object('status','date_unverified');end if;
   end if;
   if p_data->>'season' is not null then v:=p_data->>'season';if v !~ '^[0-9]{1,3}$' then return jsonb_build_object('status','invalid_observation');end if;sn:=v::int;end if;
   if p_data->>'episode' is not null then v:=p_data->>'episode';if v !~ '^[1-9][0-9]{0,3}$' then return jsonb_build_object('status','invalid_observation');end if;ep:=v::int;end if;
   if (sn is null)<>(ep is null) or (m like 'tmdb:movie:%' and sn is not null) or jsonb_typeof(p_data->'watched_marker') is distinct from 'boolean' then return jsonb_build_object('status','invalid_observation');end if;
   marker:=(p_data->>'watched_marker')::boolean;
   select media_key into oldm from lsp_universal_private.mapping where owner_id=u and source_id=sid;
   if found and oldm<>m then return jsonb_build_object('status','mapping_conflict');end if;
   if mode in ('auto','auto_delta') and ev='manual_confirmed' and oldm is null then return jsonb_build_object('status','mapping_rejected');end if;
   r:=lsp_universal_private.transition('enqueue',tgt,'history',m,src,sid);
   if r->>'status' in ('event_conflict','numeric_alias_conflict') then return r;end if;
   insert into lsp_universal_private.mapping(owner_id,source_id,media_key,evidence,external_id) values(u,sid,m,ev,ext) on conflict do nothing;
   insert into lsp_universal_private.history_intent(owner_id,source_id,media_key,intent_mode,source_date_ms,previous_scan_ms,season,episode,watched_marker,detected_scan_ms)
      values(u,sid,m,mode,at_ms,prev_ms,sn,ep,marker,detected_ms) on conflict do nothing;
   if exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m) and r->>'status'='pending' then
     update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp()
       where owner_id=u and target_scope=tgt and target_group='history' and media_key=m and state='pending';
     return jsonb_build_object('status','suppressed');
   end if;
   return r;
 end if;
 if not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m) then return jsonb_build_object('status','mapping_required');end if;
 if p_action='defer' then
   v:=p_data->>'fence';ev:=p_data->>'observation';
   if v is null or v !~ '^[1-9][0-9]{0,15}$' or ev is null or ev not in ('readback_conflict','readback_unknown','readback_revision_invalid','readback_timeout','readback_dump_failed') then
     return jsonb_build_object('status','invalid_feedback');
   end if;
   perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(u,tgt,split_part(m,':',3))::text,0));
   update lsp_universal_private.delivery d set state='pending',worker=null,lease_until=null,
     preflight_failures=least(d.preflight_failures+1,1000),preflight_reason=ev,
     preflight_retry_after=clock_timestamp()+make_interval(secs=>case when ev='readback_conflict' then least(21600,1800*(1<<least(d.preflight_failures,3))) else least(600,60*(1<<least(d.preflight_failures,4))) end),
     updated_at=clock_timestamp()
     where d.owner_id=u and d.target_scope=tgt and d.target_group='history' and d.media_key=m
       and d.state='leased' and d.worker=p_device and d.fence=v::bigint and d.lease_until>clock_timestamp() and d.before_revision is null;
   if not found then return jsonb_build_object('status','stale_fence');end if;
   return jsonb_build_object('status','deferred');
 end if;
 if p_action in ('claim','arm') then
   -- Keep existing manual and normal automatic authorization paths. A
   -- backfill-only item must also belong to a running frozen import.
   if exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='backfill')
      and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode<>'backfill') then
     if not h.pilot_confirmed or not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=m and i.intent_mode='backfill' and lsp_universal_private.history_import_allowed(u,i.source_id,tgt)) then
       return jsonb_build_object('status','import_not_authorized');end if;
   elsif not h.auto_enabled and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
     return jsonb_build_object('status','auto_disabled');
   end if;
 end if;
 if p_action in ('claim','arm') and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='auto_delta')
   and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
   if not exists(
     select 1 from lsp_universal_private.history_intent i
     join lsp_universal_private.history_scan_state st on st.owner_id=i.owner_id and st.safe
     join lsp_universal_private.history_observed_source os on os.owner_id=i.owner_id and os.source_id=i.source_id and os.last_scan=st.scan_no
     where i.owner_id=u and i.media_key=m and i.intent_mode='auto_delta'
       and os.eligible_to_ms is not null and os.review_reason is null
       and st.scanned_ms>=floor(extract(epoch from clock_timestamp())*1000)::bigint-900000
       and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=i.source_id and ro.last_scan=st.scan_no and not ro.quarantined)
   ) then return jsonb_build_object('status','delta_unverified');end if;
 end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m) then
   update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp() where owner_id=u and target_scope=tgt and target_group='history' and media_key=m and state='pending';
 end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.delivery d where d.owner_id=u and d.target_scope=tgt and d.target_group='history' and d.media_key=m and d.state='pending' and d.preflight_retry_after>clock_timestamp()) then
   return jsonb_build_object('status','deferred');
 end if;
 if p_data ? 'revision' and p_data->>'revision' is not null then
   v:=p_data->>'revision';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 end if;
 v:=p_data->>'fence';
 if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;
 select state into prior_state from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group='history' and media_key=m;
 r:=lsp_universal_private.transition(p_action,tgt,'history',m,null,null,p_device,v::bigint,rev,p_data->>'observation');
 if r->>'status'='confirmed' then
   update lsp_universal_private.delivery set preflight_retry_after=null,preflight_reason=null,preflight_failures=0 where owner_id=u and target_scope=tgt and target_group='history' and media_key=m;
   insert into lsp_universal_private.seen_history(owner_id,media_key) values(u,m) on conflict do nothing;
   if p_action='finish' and prior_state='attempted' and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
     update lsp_universal_private.history_config set pilot_confirmed=true where owner_id=u;
   end if;
 end if;
 return r;
end;$$;
create or replace function lsp_universal_private.reliability_health(u uuid) returns jsonb language sql security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('status','health','watchdog',coalesce(r.watchdog_status,'unknown'),'attempt_at',r.attempt_at,'finished_at',r.finished_at,'result',r.last_result,'failures',coalesce(r.failures,0),'last_scan',s.scanned_ms,'scan_no',s.scan_no,'review_pending',(select count(*) from lsp_universal_private.history_observed_source os where os.owner_id=u and os.review_reason is not null and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=os.source_id)),'waiting_mapping',(select count(*) from lsp_universal_private.history_observed_source os where os.owner_id=u and os.eligible_to_ms is not null and os.review_reason is null and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=os.source_id)))
 || lsp_universal_private.delivery_health(u)
 from (select u owner_id) x left join lsp_universal_private.reliability_state r using(owner_id)
 left join lsp_universal_private.history_scan_state s using(owner_id)
$$;
create or replace function lsp_universal_private.reliability_tick() returns integer language plpgsql security invoker set search_path=pg_catalog as $$
declare x record; code text; previous text; n integer:=0;
begin
 for x in select h.owner_id,h.enabled,b.enabled as bound,s.scanned_ms from lsp_universal_private.history_config h join lsp_universal_private.binding b using(owner_id) left join lsp_universal_private.history_scan_state s using(owner_id) loop
   code:=case when not x.enabled or not x.bound then 'paused' when x.scanned_ms is null then 'no_baseline' when x.scanned_ms<extract(epoch from clock_timestamp())*1000-900000 then 'overdue' when (lsp_universal_private.delivery_health(x.owner_id)->>'delivery_stalled')::boolean then 'delivery_stalled' else 'healthy' end;
   insert into lsp_universal_private.reliability_state(owner_id) values(x.owner_id) on conflict do nothing;
   select watchdog_status into previous from lsp_universal_private.reliability_state where owner_id=x.owner_id for update;
   update lsp_universal_private.reliability_state set watchdog_status=code,checked_at=clock_timestamp() where owner_id=x.owner_id;
   if previous is distinct from code then
     insert into lsp_universal_private.reliability_log(owner_id,phase,code) values(x.owner_id,'watchdog',code);n:=n+1;
   end if;
 end loop;
 delete from lsp_universal_private.reliability_log where created_at<clock_timestamp()-interval '30 days';
 return n;
end;$$;
commit;
