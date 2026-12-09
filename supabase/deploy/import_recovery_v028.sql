-- Source-specific health and one-time gated recovery. Existing receipts untouched.
begin;
alter table lsp_universal_private.kp_import_job add column repair_revision integer not null default 0 check(repair_revision>=0);
create or replace function lsp_universal_private.delivery_health(u uuid) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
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
    and exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=d.media_key)
 )
 select jsonb_build_object('delivery_waiting',(select count(*) from active),
 'delivery_deferred',(select count(*) from active where preflight_retry_after>statement_timestamp()),
 'delivery_reasons',(select coalesce(jsonb_object_agg(preflight_reason,n),'{}'::jsonb) from (select preflight_reason,count(*) n from active where preflight_retry_after>statement_timestamp() and preflight_reason is not null group by preflight_reason) q),
 'last_delivery',(select at from latest),
 'next_retry',(select min(preflight_retry_after) from active where preflight_retry_after>statement_timestamp()),
 'delivery_uncertain',(select count(*) from active where state in ('attempted','uncertain')),
 'delivery_stalled',coalesce((select min(created_at)<statement_timestamp()-interval '15 minutes' from active),false) and coalesce((select at<statement_timestamp()-interval '15 minutes' from latest),true))
$$;
create or replace function lsp_universal_private.history_import_control(u uuid,tgt text,a text,p jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare job lsp_universal_private.history_import%rowtype; st lsp_universal_private.history_scan_state%rowtype;
 sid text; reason text; total integer; counts jsonb; work jsonb:='[]'; review jsonb:='[]';
begin
 if a='import_request' then
   if not exists(select 1 from lsp_universal_private.history_config where owner_id=u and enabled and pilot_confirmed and seed_revision is not null) then return jsonb_build_object('status','pilot_required');end if;
   insert into lsp_universal_private.history_import(owner_id,target_scope,phase) values(u,tgt,'requested') on conflict do nothing;
 end if;
 select * into job from lsp_universal_private.history_import where owner_id=u for update;
 if not found then return jsonb_build_object('status','import_none');end if;
 if job.target_scope<>tgt then return jsonb_build_object('status','binding_conflict');end if;
 if a='import_pause' then
   update lsp_universal_private.history_import set phase='paused' where owner_id=u;
 elsif a='import_resume' then
   update lsp_universal_private.history_import set phase=case when scan_no is null then 'requested' else 'running' end where owner_id=u;
 elsif a='import_work' and job.phase='requested' then
   select * into st from lsp_universal_private.history_scan_state where owner_id=u;
   if found and st.safe and st.scanned_ms>=floor(extract(epoch from clock_timestamp())*1000)::bigint-900000 then
     insert into lsp_universal_private.history_import_item(owner_id,source_id)
       select distinct u,r.source_id from lsp_universal_private.history_observed_row r
       where r.owner_id=u and r.last_scan=st.scan_no and not r.quarantined and r.source_id is not null
       on conflict do nothing;
     update lsp_universal_private.history_import set phase='running',scan_no=st.scan_no,
       source_rows=(select count(*) from lsp_universal_private.history_observed_row where owner_id=u and last_scan=st.scan_no),
       quarantined_rows=(select count(*) from lsp_universal_private.history_observed_row where owner_id=u and last_scan=st.scan_no and quarantined)
       where owner_id=u;
   end if;
 elsif a='import_feedback' then
   sid:=p->>'source_id';reason:=p->>'reason';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or reason is null or reason !~ '^[a-z_]{1,60}$' then return jsonb_build_object('status','invalid_feedback');end if;
   if job.phase<>'running' then return jsonb_build_object('status','import_paused');end if;
   update lsp_universal_private.history_import_item i set attempts=least(i.attempts+1,1000),
      retry_after=clock_timestamp()+make_interval(secs=>least(21600,60*(1<<least(i.attempts,8)))),
      review_reason=case when reason in ('source_identity_missing','source_type_year_missing','source_title_missing','imdb_conflict','external_id_not_verified','multiple_exact_matches','original_not_found','details_disagree','director_conflict','runtime_conflict','corroboration_missing','mapping_conflict','numeric_alias_conflict','event_conflict','history_numeric_alias_conflict','history_event_conflict','history_mapping_conflict') then reason else i.review_reason end
   where i.owner_id=u and i.source_id=sid and not exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.source_id=sid);
   return jsonb_build_object('status','feedback_saved');
 end if;
 select * into job from lsp_universal_private.history_import where owner_id=u;
 if a='import_work' and job.phase='running' and p->'repair_revision'='3'::jsonb and job.repair_revision<3 then
   -- Only automatic metadata reviews are reopened, never existing intents or receipts.
   update lsp_universal_private.history_import_item i set review_reason=null,retry_after=null
    where i.owner_id=u and i.review_reason in ('source_type_year_missing','original_not_found','source_title_missing')
      and not exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.source_id=i.source_id);
   update lsp_universal_private.delivery d set preflight_retry_after=null
    where d.owner_id=u and d.target_scope=tgt and d.target_group='history' and d.state='pending' and d.before_revision is null
      and d.preflight_reason='readback_conflict';
   update lsp_universal_private.history_import set repair_revision=3 where owner_id=u;
 end if;
 if a='import_work' and job.phase='running' and p->'repair_revision'='4'::jsonb and job.repair_revision<4 then
   -- One-time recovery after the stricter resolver has been improved.
   update lsp_universal_private.history_import_item i set review_reason=null,retry_after=null,attempts=0
    where i.owner_id=u and (i.review_reason in ('source_type_year_missing','original_not_found','source_title_missing','runtime_conflict','corroboration_missing','external_id_not_verified') or i.review_reason is null)
      and not exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.source_id=i.source_id);
   update lsp_universal_private.delivery d set preflight_retry_after=null
    where d.owner_id=u and d.target_scope=tgt and d.target_group='history' and d.state='pending' and d.before_revision is null
      and d.preflight_reason in ('readback_conflict','readback_conflict_legacy')
      and exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.media_key=d.media_key);
   update lsp_universal_private.history_import set repair_revision=4 where owner_id=u;
 end if;
 select count(*) into total from lsp_universal_private.history_import_item where owner_id=u;
 select coalesce(jsonb_object_agg(k,n),'{}'::jsonb) into counts from (
   select k,count(*) n from (
     select case when d.state in ('confirmed','suppressed','attempted','uncertain','pending','leased') then d.state
       when i.review_reason is not null then 'review'
       when not exists(select 1 from lsp_universal_private.history_observed_row r join lsp_universal_private.history_scan_state s on s.owner_id=r.owner_id and s.scan_no=r.last_scan where r.owner_id=u and r.source_id=i.source_id and not r.quarantined) then 'not_visible'
       else 'mapping' end k
     from lsp_universal_private.history_import_item i
     left join lsp_universal_private.history_intent x on x.owner_id=i.owner_id and x.source_id=i.source_id
     left join lsp_universal_private.delivery d on d.owner_id=i.owner_id and d.target_scope=tgt and d.target_group='history' and d.media_key=x.media_key
     where i.owner_id=u
   ) q group by k
 ) q;
 if a='import_work' and job.phase='running' then
   select coalesce(jsonb_agg(q.source_id),'[]'::jsonb) into work from (
     select i.source_id from lsp_universal_private.history_import_item i
     where i.owner_id=u and i.review_reason is null and (i.retry_after is null or i.retry_after<=clock_timestamp())
       and not exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.source_id=i.source_id)
       and lsp_universal_private.history_import_allowed(u,i.source_id,tgt)
     order by coalesce(i.retry_after,'-infinity'::timestamptz),i.source_id limit (case when p->'batch_size'='6'::jsonb then 6 else 3 end)
   ) q;
 end if;
 select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into review from (
   select i.source_id,i.review_reason as reason from lsp_universal_private.history_import_item i
   where i.owner_id=u and i.review_reason is not null
     and not exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.source_id=i.source_id)
   order by i.source_id limit 20
 ) q;
 return jsonb_build_object('status','import_status','phase',job.phase,'scan_no',job.scan_no,'total',total,
   'source_rows',job.source_rows,'quarantined',job.quarantined_rows,'counts',counts,'work',work,'review',review);
end;$$;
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
    (select d.state,count(*) c from lsp_universal_private.delivery d where d.owner_id=u and d.target_scope=tgt and d.target_group='history'
      and exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=d.media_key) group by d.state) q;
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
       and exists(select 1 from lsp_universal_private.history_intent ki where ki.owner_id=u and ki.media_key=d.media_key)
       and (d.state not in ('pending','leased') or (coalesce(d.preflight_retry_after,'-infinity'::timestamptz)<=clock_timestamp() and (d.state='pending' or d.lease_until<=clock_timestamp())))
       and (d.state in ('attempted','uncertain') or exists(select 1 from lsp_universal_private.history_intent x where x.owner_id=u and x.media_key=d.media_key and (x.intent_mode<>'backfill' or lsp_universal_private.history_import_allowed(u,x.source_id,tgt))))
     order by case when d.state in ('pending','leased') and exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.media_key=d.media_key and i.intent_mode<>'backfill') then 0 when d.state in ('pending','leased') and d.fence=0 then 1 when d.state in ('attempted','uncertain') then 2 else 3 end,d.updated_at,d.created_at limit 100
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
   if v is null or v !~ '^[1-9][0-9]{0,15}$' or ev is null or ev not in ('readback_conflict','readback_conflict_alias','readback_conflict_type','readback_conflict_source','readback_conflict_legacy','readback_conflict_legacy_kind','readback_conflict_legacy_year_missing','readback_conflict_legacy_year','readback_conflict_legacy_original','readback_conflict_legacy_local','readback_conflict_legacy_title_missing','readback_conflict_duplicate','readback_unknown','readback_revision_invalid','readback_timeout','readback_dump_failed') then
     return jsonb_build_object('status','invalid_feedback');
   end if;
   perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(u,tgt,split_part(m,':',3))::text,0));
   update lsp_universal_private.delivery d set state='pending',worker=null,lease_until=null,
     preflight_failures=least(d.preflight_failures+1,1000),preflight_reason=ev,
     preflight_retry_after=clock_timestamp()+make_interval(secs=>case when ev like 'readback_conflict%' then least(21600,1800*(1<<least(d.preflight_failures,3))) else least(600,60*(1<<least(d.preflight_failures,4))) end),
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
create or replace function lsp_universal_private.kp_gateway(
 p_action text,p_device uuid,p_cub_user text,p_cub_profile text,p_source text,p_data jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 u uuid:=auth.uid(); b lsp_universal_private.binding%rowtype;
 job lsp_universal_private.kp_import_job%rowtype;
 it lsp_universal_private.kp_import_item%rowtype;
 d lsp_universal_private.delivery%rowtype;
 tgt text; src text; sid text; grp text; m text; ext text; v text; f bigint; rev bigint;
 v_reason text; r jsonb; counts jsonb; work jsonb:='[]'; reviews jsonb:='[]';
begin
 if u is null then raise exception 'not_authenticated' using errcode='42501';end if;
 if p_device is null or p_cub_user is null or p_cub_user !~ '^[A-Za-z0-9_-]{1,60}$'
 or p_cub_profile is null or p_cub_profile !~ '^[A-Za-z0-9_-]{1,60}$'
 or p_source is null or length(p_source) not between 1 and 1024
 or p_action is null or p_action not in ('start','status','pause','resume','work','map','feedback','present','claim','observe','arm','finish','expire','reconcile','defer')
 or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text)>900000 then
   return jsonb_build_object('status','invalid_request');end if;
 tgt:='cub:'||p_cub_user||':'||p_cub_profile;
 src:='kinopub:'||encode(sha256(convert_to(p_source,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('universal-owner',u)::text,3));
 select * into b from lsp_universal_private.binding where owner_id=u for update;
 if not found or b.device_id<>p_device or b.target_scope<>tgt then return jsonb_build_object('status','binding_conflict');end if;
 if not b.enabled then return jsonb_build_object('status','coordinator_paused');end if;
 if not exists(select 1 from public.lsp_devices where user_id=u and device_id=p_device) then return jsonb_build_object('status','device_unregistered');end if;
 select * into job from lsp_universal_private.kp_import_job where owner_id=u for update;
 if not found then
   if p_action<>'start' then return jsonb_build_object('status','import_none');end if;
   if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items')>6000 then return jsonb_build_object('status','invalid_snapshot');end if;
   if exists(select 1 from jsonb_array_elements(p_data->'items') j(x) where
      jsonb_typeof(x) is distinct from 'object' or x->>'source_id' is null or x->>'source_id' !~ '^[1-9][0-9]{0,11}$'
      or coalesce(x->>'target_group','') not in ('book','history') or x->>'provider_type' is null or x->>'provider_type' !~ '^[a-zA-Z0-9_-]{1,40}$'
      or (x->>'target_group'='history' and x->>'last_seen' is not null and x->>'last_seen' !~ '^[1-9][0-9]{0,11}$')
      or (x->>'target_group'='book' and x->>'last_seen' is not null))
   or exists(select 1 from jsonb_array_elements(p_data->'items') j(x) group by x->>'source_id',x->>'target_group' having count(*)>1)
   or exists(select 1 from jsonb_array_elements(p_data->'items') j(x) group by x->>'source_id' having count(distinct x->>'provider_type')>1)
   then return jsonb_build_object('status','invalid_snapshot');end if;
   if p_data ? 'scan_report' then
     if jsonb_typeof(p_data->'scan_report') is distinct from 'object' then return jsonb_build_object('status','invalid_scan_report');end if;
     if (select count(*) from jsonb_object_keys(p_data->'scan_report'))<>6 or
        exists(select 1 from jsonb_each(p_data->'scan_report') j(k,val) where j.k not in ('book_rows','history_rows','deleted_history','review_book','review_history','unknown_history_dates') or jsonb_typeof(j.val)<>'number' or j.val::text !~ '^(0|[1-9][0-9]{0,4})$') then
        return jsonb_build_object('status','invalid_scan_report');end if;
   end if;
   insert into lsp_universal_private.kp_import_job(owner_id,target_scope,source_scope,device_id,scan_report) values(u,tgt,src,p_device,coalesce(p_data->'scan_report','{}'::jsonb)) returning * into job;
   insert into lsp_universal_private.kp_import_item(owner_id,source_id,target_group,provider_type,last_seen)
   select u,x->>'source_id',x->>'target_group',x->>'provider_type',(x->>'last_seen')::bigint from jsonb_array_elements(p_data->'items') j(x);
 elsif job.target_scope<>tgt or job.source_scope<>src or job.device_id<>p_device then return jsonb_build_object('status','binding_conflict');
 end if;
 if p_action='pause' then update lsp_universal_private.kp_import_job set phase='paused' where owner_id=u returning * into job;
 elsif p_action='resume' then update lsp_universal_private.kp_import_job set phase='running' where owner_id=u returning * into job;end if;
 if p_action='work' and job.phase='running' and p_data->'repair_revision'='4'::jsonb and job.repair_revision<4 then
   update lsp_universal_private.kp_import_item set state=case when media_key is null then 'mapping' else 'ready' end,reason=null,retry_after=null,attempts=0
    where owner_id=u and state='review' and reason in ('readback_conflict','mapping_conflict','tmdb_failed','tmdb_timeout','request_failed')
      and not exists(select 1 from lsp_universal_private.delivery existing_delivery where existing_delivery.owner_id=u and existing_delivery.target_scope=tgt and existing_delivery.target_group=kp_import_item.target_group and existing_delivery.media_key=kp_import_item.media_key and existing_delivery.state in ('attempted','uncertain','confirmed','suppressed'));
   update lsp_universal_private.kp_import_job set repair_revision=4 where owner_id=u returning * into job;
 end if;
 if p_action in ('start','status','pause','resume','work') then
   select coalesce(jsonb_object_agg(g,c),'{}'::jsonb) into counts from (
     select target_group g,jsonb_object_agg(state,n) c from (select target_group,state,count(*) n from lsp_universal_private.kp_import_item where owner_id=u group by 1,2) z group by 1) q;
   if p_action='work' and job.phase='running' then
     select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into work from (
       select source_id,target_group,provider_type,last_seen,media_key,external_id,state from lsp_universal_private.kp_import_item
       where owner_id=u and state in ('mapping','ready','uncertain') and (retry_after is null or retry_after<=clock_timestamp())
       order by case when state='uncertain' then 2 when target_group='book' then 0 else 1 end,last_seen nulls last,source_id,target_group limit 3
     ) q;
   end if;
   select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into reviews from (
     select source_id,target_group,reason from lsp_universal_private.kp_import_item where owner_id=u and state='review' order by updated_at desc limit 20) q;
   return jsonb_build_object('status','import_status','phase',job.phase,'counts',counts,'work',work,'review',reviews,'scan_report',job.scan_report,
     'progress',(select jsonb_build_object('last_success',max(updated_at) filter(where state in ('confirmed','present')),
        'deferred',count(*) filter(where state in ('mapping','ready','uncertain') and retry_after>statement_timestamp()),
        'uncertain',count(*) filter(where state='uncertain'),
        'next_retry',min(retry_after) filter(where state in ('mapping','ready','uncertain') and retry_after>statement_timestamp()))
        from lsp_universal_private.kp_import_item where owner_id=u));
 end if;
 if job.phase<>'running' then return jsonb_build_object('status','import_paused');end if;
 sid:=p_data->>'source_id';grp:=p_data->>'group';
 if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or grp is null or grp not in ('book','history') then return jsonb_build_object('status','invalid_item');end if;
 select * into it from lsp_universal_private.kp_import_item where owner_id=u and source_id=sid and target_group=grp for update;
 if not found then return jsonb_build_object('status','not_member');end if;
 if p_action='map' then
   m:=p_data->>'media';ext:=p_data->>'external_id';
   if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' or ext is null or ext !~ '^tt[0-9]{7,12}$' then return jsonb_build_object('status','mapping_rejected');end if;
   if exists(select 1 from lsp_universal_private.kp_import_item where owner_id=u and source_id=sid and media_key is not null and (media_key<>m or external_id<>ext)) then return jsonb_build_object('status','mapping_conflict');end if;
   update lsp_universal_private.kp_import_item set media_key=m,external_id=ext,state='ready',reason=null,retry_after=null,updated_at=clock_timestamp()
     where owner_id=u and source_id=sid and state='mapping';
   return jsonb_build_object('status','mapped');
 end if;
 if p_action='feedback' then
   v_reason:=p_data->>'reason';
   if v_reason is null or v_reason !~ '^[a-z_]{1,60}$' then return jsonb_build_object('status','invalid_feedback');end if;
   update lsp_universal_private.kp_import_item set
     state=case when state<>'uncertain' and (v_reason in ('mapping_missing','mapping_conflict','unsupported_type','readback_conflict','numeric_alias_conflict','event_conflict') or v_reason like 'readback_conflict_%' or attempts>=5) then 'review' else state end,
     reason=v_reason,attempts=least(attempts+1,1000),retry_after=clock_timestamp()+make_interval(secs=>least(1800,60*(1<<least(attempts,5)))),updated_at=clock_timestamp()
   where owner_id=u and source_id=sid and target_group=grp and state in ('mapping','ready','uncertain');
   return jsonb_build_object('status','feedback_saved');
 end if;
 m:=it.media_key;
 if m is null or p_data->>'media' is distinct from m or it.state not in ('ready','uncertain') then return jsonb_build_object('status','mapping_required');end if;
 v:=p_data->>'fence';if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;f:=v::bigint;
 v:=p_data->>'revision';if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 if p_action='present' then
   if p_data->>'observation' is distinct from 'present' or rev is null then return jsonb_build_object('status','invalid_observation');end if;
   -- No destination write for an existing card. Reconcile only positive
   -- evidence for an expired ambiguous attempt; never re-arm it.
   select * into d from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group=grp and media_key=m;
   if found and d.state in ('attempted','uncertain') then
      r:=lsp_universal_private.transition('expire',tgt,grp,m);
      if r->>'status'='uncertain' then r:=lsp_universal_private.transition('reconcile',tgt,grp,m,null,null,p_device,null,rev,'present');end if;
      if r->>'status'<>'confirmed' then return jsonb_build_object('status','uncertain');end if;
   end if;
   update lsp_universal_private.kp_import_item set state='present',receipt_revision=rev,reason=null,retry_after=null,updated_at=clock_timestamp() where owner_id=u and source_id=sid and target_group=grp;
   return jsonb_build_object('status','present');
 end if;
 if p_action='claim' then
   if it.state='uncertain' then return jsonb_build_object('status','uncertain');end if;
   select * into d from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group=grp and media_key=m;
   if (found and d.state in ('confirmed','suppressed')) or
      ((d.state is null or d.state='pending') and
       (grp='book' and exists(select 1 from lsp_universal_private.seen_book where owner_id=u and media_key=m) or
        grp='history' and exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m))) then
      update lsp_universal_private.kp_import_item set state='suppressed',reason='previously_seen',updated_at=clock_timestamp() where owner_id=u and source_id=sid and target_group=grp;
      return jsonb_build_object('status','suppressed');
   end if;
   r:=lsp_universal_private.transition('enqueue',tgt,grp,m,src,sid);
   if r->>'status' in ('numeric_alias_conflict','event_conflict') then return r;end if;
   if exists(select 1 from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group=grp and media_key=m and state='pending' and preflight_retry_after>clock_timestamp()) then return jsonb_build_object('status','deferred');end if;
   r:=lsp_universal_private.transition('claim',tgt,grp,m,null,null,p_device);
   if r->>'status' in ('attempted','uncertain') then
      update lsp_universal_private.kp_import_item set state='uncertain',reason='readback_required',retry_after=clock_timestamp()+interval '60 seconds' where owner_id=u and source_id=sid and target_group=grp;
   end if;
   return r;
 end if;
 -- Every subsequent transition is limited to this job and its exact mapping.
 if not exists(select 1 from lsp_universal_private.source_event where owner_id=u and source_scope=src and event_key=sid and target_scope=tgt and target_group=grp and media_key=m) then return jsonb_build_object('status','not_enqueued');end if;
 if p_action='defer' then
   v_reason:=p_data->>'observation';
   if v_reason is null or v_reason !~ '^readback_[a-z_]{1,45}$' then return jsonb_build_object('status','invalid_feedback');end if;
   update lsp_universal_private.delivery set state='pending',worker=null,lease_until=null,
     preflight_reason=v_reason,preflight_failures=least(preflight_failures+1,1000),
     preflight_retry_after=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
   where owner_id=u and target_scope=tgt and target_group=grp and media_key=m and state='leased' and worker=p_device and fence=f and lease_until>clock_timestamp() and before_revision is null;
   if not found then return jsonb_build_object('status','stale_fence');end if;
   return jsonb_build_object('status','deferred');
 end if;
 r:=lsp_universal_private.transition(p_action,tgt,grp,m,null,null,p_device,f,rev,p_data->>'observation');
 if r->>'status'='confirmed' then
   update lsp_universal_private.delivery set preflight_reason=null,preflight_retry_after=null,preflight_failures=0 where owner_id=u and target_scope=tgt and target_group=grp and media_key=m;
   if grp='book' then insert into lsp_universal_private.seen_book(owner_id,media_key) values(u,m) on conflict do nothing;
   elsif exists(select 1 from lsp_universal_private.history_config where owner_id=u) then insert into lsp_universal_private.seen_history(owner_id,media_key) values(u,m) on conflict do nothing;end if;
   update lsp_universal_private.kp_import_item set state=case when p_action='observe' then 'present' else 'confirmed' end,receipt_revision=(r->>'receipt_revision')::bigint,reason=null,retry_after=null,updated_at=clock_timestamp() where owner_id=u and source_id=sid and target_group=grp;
 elsif r->>'status'='uncertain' then
   update lsp_universal_private.kp_import_item set state='uncertain',reason='readback_required',retry_after=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp() where owner_id=u and source_id=sid and target_group=grp;
 end if;
 return r;
end;$$;
commit;
