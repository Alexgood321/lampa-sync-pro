-- Reliability v1: additive schema, durable discovery, telemetry, safe recovery.
begin;
alter table lsp_universal_private.history_observed_source
 add column review_reason text,
 add column review_from_ms bigint,
 add column attempts integer not null default 0,
 add column retry_after timestamptz,
 add column last_error text;
create table lsp_universal_private.reliability_state(
 owner_id uuid primary key references lsp_universal_private.history_config(owner_id),
 attempt_at timestamptz,finished_at timestamptz,last_result text,
 failures integer not null default 0,watchdog_status text not null default 'unknown',
 checked_at timestamptz not null default clock_timestamp()
);
create table lsp_universal_private.reliability_log(
 id bigint generated always as identity primary key,
 owner_id uuid not null references lsp_universal_private.history_config(owner_id),
 created_at timestamptz not null default clock_timestamp(),
 phase text not null,code text not null
);
create index reliability_log_created on lsp_universal_private.reliability_log(created_at);
alter table lsp_universal_private.reliability_state enable row level security;
alter table lsp_universal_private.reliability_log enable row level security;
revoke all on lsp_universal_private.reliability_state,lsp_universal_private.reliability_log from public,anon,authenticated;
create function lsp_universal_private.reliability_cycle(u uuid,p jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare phase text:=p->>'phase';code text:=p->>'code';
begin
 if phase is null or phase not in ('start','finish') or code is null or code !~ '^[a-z_]{1,60}$' then return jsonb_build_object('status','invalid_cycle');end if;
 insert into lsp_universal_private.reliability_state(owner_id) values(u) on conflict do nothing;
 if phase='start' then
   update lsp_universal_private.reliability_state set attempt_at=clock_timestamp() where owner_id=u;
 else
   update lsp_universal_private.reliability_state set finished_at=clock_timestamp(),last_result=code,
     failures=case when code='ok' then 0 else least(failures+1,1000) end where owner_id=u;
 end if;
 insert into lsp_universal_private.reliability_log(owner_id,phase,code) values(u,phase,code);
 return jsonb_build_object('status','cycle_saved');
end;$$;
create function lsp_universal_private.reliability_health(u uuid) returns jsonb language sql security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('status','health','watchdog',coalesce(r.watchdog_status,'unknown'),'attempt_at',r.attempt_at,'finished_at',r.finished_at,'result',r.last_result,'failures',coalesce(r.failures,0),'last_scan',s.scanned_ms,'scan_no',s.scan_no)
 from (select u owner_id) x left join lsp_universal_private.reliability_state r using(owner_id)
 left join lsp_universal_private.history_scan_state s using(owner_id)
$$;
create function lsp_universal_private.reliability_tick() returns integer language plpgsql security invoker set search_path=pg_catalog as $$
declare x record; code text; previous text; n integer:=0;
begin
 for x in select h.owner_id,h.enabled,b.enabled as bound,s.scanned_ms from lsp_universal_private.history_config h join lsp_universal_private.binding b using(owner_id) left join lsp_universal_private.history_scan_state s using(owner_id) loop
   code:=case when not x.enabled or not x.bound then 'paused' when x.scanned_ms is null then 'no_baseline' when x.scanned_ms<extract(epoch from clock_timestamp())*1000-900000 then 'overdue' else 'healthy' end;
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
revoke all on function lsp_universal_private.reliability_cycle(uuid,jsonb),lsp_universal_private.reliability_health(uuid),lsp_universal_private.reliability_tick() from public,anon,authenticated;
create or replace function lsp_universal_private.history_snapshot(u uuid,p jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare
 prev lsp_universal_private.history_scan_state%rowtype;
 sn bigint; now_ms bigint; safe boolean; raw_count integer; rejected integer; new_count integer; ids jsonb; unknown_now text[]; unknown_before text[]; isolated boolean; burst boolean; gap boolean; review jsonb; details jsonb; new_sources integer;
begin
 if jsonb_typeof(p->'rows') is distinct from 'array' or p->>'proof' is distinct from '2'
 or coalesce(p->>'raw_rows','') !~ '^[1-9][0-9]{0,3}$' then return jsonb_build_object('status','snapshot_invalid');end if;
 raw_count:=(p->>'raw_rows')::int;
 if raw_count>3000 or jsonb_array_length(p->'rows')<>raw_count then return jsonb_build_object('status','snapshot_invalid');end if;
 if exists(select 1 from jsonb_array_elements(p->'rows') j(x) where jsonb_typeof(x) is distinct from 'object'
  or coalesce(x->>'row_id','') !~ '^videosave[a-zA-Z0-9_-]{1,80}$'
  or jsonb_typeof(x->'quarantined') is distinct from 'boolean'
  or (x->>'source_id' is not null and x->>'source_id' !~ '^[1-9][0-9]{0,11}$')
  or (x->>'quarantined'='false' and (x->>'source_id' is null or coalesce(x->>'kind','?') not in ('','movie','tv')
      or jsonb_typeof(x->'watched_marker') is distinct from 'boolean' or jsonb_typeof(x->'date_label') is distinct from 'string' or length(x->>'date_label')>100
      or (x->>'season' is null)<>(x->>'episode' is null)
      or (x->>'season' is not null and (x->>'kind'<>'tv' or x->>'season' !~ '^[0-9]{1,3}$' or x->>'episode' !~ '^[1-9][0-9]{0,3}$'))
      or (x->>'source_date_ms' is not null and x->>'source_date_ms' !~ '^[1-9][0-9]{0,15}$')))
  or (x->>'quarantined'='true' and (coalesce(x->>'reason','') not in ('missing_title','missing_link','invalid_url') or (x->>'source_id' is not null and x->>'reason'<>'missing_title'))))
  then return jsonb_build_object('status','snapshot_invalid');end if;
 if (select count(distinct x->>'row_id') from jsonb_array_elements(p->'rows') j(x))<>raw_count then return jsonb_build_object('status','snapshot_invalid');end if;
 if exists(select 1 from jsonb_array_elements(p->'rows') j(x) join lsp_universal_private.history_observed_row ro on ro.owner_id=u and ro.row_id=x->>'row_id'
    where ro.source_id is not null and x->>'source_id' is not null and ro.source_id<>x->>'source_id') then return jsonb_build_object('status','snapshot_conflict');end if;
 select count(*) into rejected from jsonb_array_elements(p->'rows') j(x) where x->>'quarantined'='true';
 if rejected=raw_count then return jsonb_build_object('status','snapshot_invalid');end if;
 select * into prev from lsp_universal_private.history_scan_state where owner_id=u;
 select coalesce(array_agg(x->>'row_id' order by x->>'row_id'),'{}'::text[]) into unknown_now
   from jsonb_array_elements(p->'rows') j(x) where x->>'source_id' is null;
 select coalesce(array_agg(ro.row_id order by ro.row_id),'{}'::text[]) into unknown_before
   from lsp_universal_private.history_observed_row ro
   where ro.owner_id=u and ro.last_scan=prev.scan_no and ro.quarantined and ro.source_id is null;
 -- A stable singleton quarantine is tolerated only in a substantial list.
 -- Any change to the unidentified set breaks the evidence chain.
 isolated:=prev.scan_no is not null and cardinality(unknown_now)=1
   and unknown_now=unknown_before and raw_count-rejected>=20
   and rejected<=greatest(1,floor(raw_count*0.05)::int);
 safe:=(cardinality(unknown_now)=0 and cardinality(unknown_before)=0) or isolated;
 sn:=coalesce(prev.scan_no,0)+1;
 now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 select count(distinct x->>'source_id') into new_count from jsonb_array_elements(p->'rows') j(x)
   where x->>'source_id' is not null and not exists(select 1 from lsp_universal_private.history_observed_source s where s.owner_id=u and s.source_id=x->>'source_id');
 burst:=prev.scan_no is not null and new_count>20;
 gap:=prev.scan_no is not null and now_ms-prev.scanned_ms>172800000;
 -- A broad change is recorded for review, not rejected or auto-imported.
 if burst or gap then safe:=false;end if;
 -- Previously verified detections are durable. Current safe membership is
 -- required again before any automatic write. An unsafe scan never creates
 -- automatic eligibility and never destroys previously recorded evidence.
 insert into lsp_universal_private.history_observed_source(owner_id,source_id,first_scan,last_scan,eligible_from_ms,eligible_to_ms,review_reason,review_from_ms)
 select u,g.sid,sn,sn,
   case when g.eligible then prev.scanned_ms end,case when g.eligible then now_ms end,
   case when prev.scan_no is not null and g.new_row and not g.eligible then case when burst then 'large_delta' when gap then 'long_gap' when not safe or not prev.safe then 'unsafe_observation' else 'date_unverified' end end,
   case when prev.scan_no is not null and g.new_row and not g.eligible then prev.scanned_ms end
 from (
   select x->>'source_id' sid,bool_or(
     safe and coalesce(prev.safe,false) and now_ms>prev.scanned_ms and now_ms-prev.scanned_ms<=172800000
     and x->>'quarantined'='false'
     and (x->>'date_label' in ('сегодня','Сегодня','today','Today','вчера','Вчера','yesterday','Yesterday')
       or (case when coalesce(x->>'source_date_ms','')~'^[1-9][0-9]{0,15}$' then (x->>'source_date_ms')::bigint end)>prev.scanned_ms)
     and not exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.row_id=x->>'row_id')
   ) eligible,
   bool_or(x->>'quarantined'='false' and not exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.row_id=x->>'row_id')) new_row
   from jsonb_array_elements(p->'rows') j(x) where x->>'source_id' is not null group by x->>'source_id'
 ) g on conflict(owner_id,source_id) do update set last_scan=excluded.last_scan;
 insert into lsp_universal_private.history_observed_row(owner_id,row_id,source_id,quarantined,kind,season,episode,watched_marker,date_label,source_date_ms,last_scan)
 select u,x->>'row_id',x->>'source_id',(x->>'quarantined')::boolean,
 case when x->>'quarantined'='false' then x->>'kind' end,
 case when x->>'quarantined'='false' then (x->>'season')::int end,
 case when x->>'quarantined'='false' then (x->>'episode')::int end,
 case when x->>'quarantined'='false' then (x->>'watched_marker')::boolean end,
 case when x->>'quarantined'='false' then x->>'date_label' end,
 case when x->>'quarantined'='false' then (x->>'source_date_ms')::bigint end,sn
 from jsonb_array_elements(p->'rows') j(x)
 on conflict(owner_id,row_id) do update set
 source_id=coalesce(excluded.source_id,history_observed_row.source_id),quarantined=excluded.quarantined,
 kind=excluded.kind,season=excluded.season,episode=excluded.episode,watched_marker=excluded.watched_marker,date_label=excluded.date_label,
 source_date_ms=excluded.source_date_ms,last_scan=excluded.last_scan,
 changed_at=case when (history_observed_row.season,history_observed_row.episode,history_observed_row.watched_marker,history_observed_row.date_label,history_observed_row.quarantined)
 is distinct from (excluded.season,excluded.episode,excluded.watched_marker,excluded.date_label,excluded.quarantined) then clock_timestamp() else history_observed_row.changed_at end;
 insert into lsp_universal_private.history_scan_state(owner_id,scan_no,scanned_ms,safe) values(u,sn,now_ms,safe)
 on conflict(owner_id) do update set scan_no=excluded.scan_no,scanned_ms=excluded.scanned_ms,safe=excluded.safe;
 select coalesce(jsonb_agg(q.source_id),'[]'::jsonb) into ids from (
   select s.source_id from lsp_universal_private.history_observed_source s where s.owner_id=u and s.last_scan=sn and safe
    and s.eligible_to_ms is not null and s.review_reason is null and (s.retry_after is null or s.retry_after<=clock_timestamp())
    and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=s.source_id)
    and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=s.source_id and ro.last_scan=sn and not ro.quarantined)
   order by coalesce(s.retry_after,'-infinity'::timestamptz),s.eligible_to_ms,s.source_id limit 100) q;
 select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into review from (
   select s.source_id,s.review_reason,s.review_from_ms as previous_scan_ms
   from lsp_universal_private.history_observed_source s where s.owner_id=u and s.last_scan=sn and s.review_reason is not null
     and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=s.source_id)
     and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=s.source_id and ro.last_scan=sn and not ro.quarantined)
   order by s.first_scan,s.source_id limit 300) q;
 select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into details from (
   select s.source_id,s.eligible_from_ms as previous_scan_ms
   from lsp_universal_private.history_observed_source s where s.owner_id=u and s.source_id in (select jsonb_array_elements_text(ids))) q;
 return jsonb_build_object('status','snapshot_saved','safe',safe,'scan_no',sn,'eligible',ids,'candidates',details,'review',review,
   'quarantined',rejected,'unknown',cardinality(unknown_now),'isolated',isolated,'burst',burst,'gap',gap);
end;$$;
revoke all on function lsp_universal_private.history_snapshot(uuid,jsonb) from public,anon,authenticated;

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
 or p_action is null or p_action not in ('bind','status','pause','enable_auto','disable_auto','seed','snapshot','health','cycle','candidate_feedback','lookup','enqueue','work','claim','observe','arm','finish','expire','reconcile')
 or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text)>500000 then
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
 if p_action='health' then return lsp_universal_private.reliability_health(u);end if;
 if p_action='cycle' then return lsp_universal_private.reliability_cycle(u,p_data);end if;
 -- Capture source evidence even while CUB is unavailable. Delivery still
 -- requires a successful seed, fresh readback and all existing guards.
 if p_action='snapshot' then return lsp_universal_private.history_snapshot(u,p_data);end if;
 if p_action='candidate_feedback' then
   sid:=p_data->>'source_id';ev:=p_data->>'reason';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}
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
     order by case when d.state in ('pending','leased') then 0 else 1 end,d.updated_at,d.created_at limit 100
   ) q;
   return jsonb_build_object('status','work','items',rows);
 end if;
 m:=p_data->>'media';
 if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_media');end if;
 if p_action='enqueue' then
   sid:=p_data->>'source_id';ev:=p_data->>'evidence';ext:=p_data->>'external_id';mode:=p_data->>'mode';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id','matched_metadata') or mode is null or mode not in ('manual','auto','auto_delta') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev in ('manual_confirmed','matched_metadata') and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
   if mode in ('auto','auto_delta') and not(h.pilot_confirmed and h.auto_enabled) then return jsonb_build_object('status','pilot_required');end if;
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
      if not found or not delta_state.safe then return jsonb_build_object('status','snapshot_unverified');end if;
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
 if p_action in ('claim','arm') and not h.auto_enabled and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then return jsonb_build_object('status','auto_disabled');end if;
 if p_action in ('claim','arm') and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='auto_delta')
   and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
   if not exists(
     select 1 from lsp_universal_private.history_intent i
     join lsp_universal_private.history_scan_state st on st.owner_id=i.owner_id and st.safe
     join lsp_universal_private.history_observed_source os on os.owner_id=i.owner_id and os.source_id=i.source_id and os.last_scan=st.scan_no
     where i.owner_id=u and i.media_key=m and i.intent_mode='auto_delta'
       and os.eligible_to_ms is not null and os.review_reason is null
       and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=i.source_id and ro.last_scan=st.scan_no and not ro.quarantined)
   ) then return jsonb_build_object('status','delta_unverified');end if;
 end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m) then
   update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp() where owner_id=u and target_scope=tgt and target_group='history' and media_key=m and state='pending';
 end if;
 if p_data ? 'revision' and p_data->>'revision' is not null then
   v:=p_data->>'revision';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 end if;
 v:=p_data->>'fence';
 if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;
 select state into prior_state from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group='history' and media_key=m;
 r:=lsp_universal_private.transition(p_action,tgt,'history',m,null,null,p_device,v::bigint,rev,p_data->>'observation');
 if r->>'status'='confirmed' then
   insert into lsp_universal_private.seen_history(owner_id,media_key) values(u,m) on conflict do nothing;
   if p_action='finish' and prior_state='attempted' and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
     update lsp_universal_private.history_config set pilot_confirmed=true where owner_id=u;
   end if;
 end if;
 return r;
end;$$;
revoke all on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) from public,anon;
grant execute on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) to authenticated;
 or ev is null or ev !~ '^[a-z_]{1,60}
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
 if p_action='snapshot' then return lsp_universal_private.history_snapshot(u,p_data);end if;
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
     order by case when d.state in ('pending','leased') then 0 else 1 end,d.created_at limit 10
   ) q;
   return jsonb_build_object('status','work','items',rows);
 end if;
 m:=p_data->>'media';
 if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_media');end if;
 if p_action='enqueue' then
   sid:=p_data->>'source_id';ev:=p_data->>'evidence';ext:=p_data->>'external_id';mode:=p_data->>'mode';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id','matched_metadata') or mode is null or mode not in ('manual','auto','auto_delta') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev in ('manual_confirmed','matched_metadata') and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
   if mode in ('auto','auto_delta') and not(h.pilot_confirmed and h.auto_enabled) then return jsonb_build_object('status','pilot_required');end if;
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
      if not found or not delta_state.safe then return jsonb_build_object('status','snapshot_unverified');end if;
      select s.eligible_from_ms,s.eligible_to_ms into prev_ms,detected_ms
        from lsp_universal_private.history_observed_source s
        where s.owner_id=u and s.source_id=sid and s.last_scan=delta_state.scan_no
          and s.eligible_from_ms is not null and s.eligible_to_ms> s.eligible_from_ms
          and s.eligible_to_ms>=now_ms-172800000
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
 if p_action in ('claim','arm') and not h.auto_enabled and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then return jsonb_build_object('status','auto_disabled');end if;
 if p_action in ('claim','arm') and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='auto_delta')
   and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
   if not exists(
     select 1 from lsp_universal_private.history_intent i
     join lsp_universal_private.history_scan_state st on st.owner_id=i.owner_id and st.safe
     join lsp_universal_private.history_observed_source os on os.owner_id=i.owner_id and os.source_id=i.source_id and os.last_scan=st.scan_no
     where i.owner_id=u and i.media_key=m and i.intent_mode='auto_delta'
       and os.eligible_to_ms>=floor(extract(epoch from clock_timestamp())*1000)::bigint-172800000
       and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=i.source_id and ro.last_scan=st.scan_no and not ro.quarantined)
   ) then return jsonb_build_object('status','delta_unverified');end if;
 end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m) then
   update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp() where owner_id=u and target_scope=tgt and target_group='history' and media_key=m and state='pending';
 end if;
 if p_data ? 'revision' and p_data->>'revision' is not null then
   v:=p_data->>'revision';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 end if;
 v:=p_data->>'fence';
 if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;
 select state into prior_state from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group='history' and media_key=m;
 r:=lsp_universal_private.transition(p_action,tgt,'history',m,null,null,p_device,v::bigint,rev,p_data->>'observation');
 if r->>'status'='confirmed' then
   insert into lsp_universal_private.seen_history(owner_id,media_key) values(u,m) on conflict do nothing;
   if p_action='finish' and prior_state='attempted' and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
     update lsp_universal_private.history_config set pilot_confirmed=true where owner_id=u;
   end if;
 end if;
 return r;
end;$$;
revoke all on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) from public,anon;
grant execute on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) to authenticated;
 then return jsonb_build_object('status','invalid_feedback');end if;
   update lsp_universal_private.history_observed_source s set
     attempts=least(s.attempts+1,1000),last_error=ev,
     retry_after=clock_timestamp()+make_interval(secs=>least(21600,60*(1<<least(s.attempts,8)))),
     review_reason=case when s.attempts>=4 then 'mapping_review' else s.review_reason end,
     review_from_ms=case when s.attempts>=4 then s.eligible_from_ms else s.review_from_ms end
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
 if p_action='snapshot' then return lsp_universal_private.history_snapshot(u,p_data);end if;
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
     order by case when d.state in ('pending','leased') then 0 else 1 end,d.created_at limit 10
   ) q;
   return jsonb_build_object('status','work','items',rows);
 end if;
 m:=p_data->>'media';
 if m is null or m !~ '^tmdb:(movie|tv):[1-9][0-9]{0,11}$' then return jsonb_build_object('status','invalid_media');end if;
 if p_action='enqueue' then
   sid:=p_data->>'source_id';ev:=p_data->>'evidence';ext:=p_data->>'external_id';mode:=p_data->>'mode';
   if sid is null or sid !~ '^[1-9][0-9]{0,11}$' or ev is null or ev not in ('manual_confirmed','verified_external_id','matched_metadata') or mode is null or mode not in ('manual','auto','auto_delta') or
      (ev='verified_external_id' and (ext is null or ext !~ '^tt[0-9]{7,12}$')) or (ev in ('manual_confirmed','matched_metadata') and ext is not null) then return jsonb_build_object('status','mapping_rejected');end if;
   if mode in ('auto','auto_delta') and not(h.pilot_confirmed and h.auto_enabled) then return jsonb_build_object('status','pilot_required');end if;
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
      if not found or not delta_state.safe then return jsonb_build_object('status','snapshot_unverified');end if;
      select s.eligible_from_ms,s.eligible_to_ms into prev_ms,detected_ms
        from lsp_universal_private.history_observed_source s
        where s.owner_id=u and s.source_id=sid and s.last_scan=delta_state.scan_no
          and s.eligible_from_ms is not null and s.eligible_to_ms> s.eligible_from_ms
          and s.eligible_to_ms>=now_ms-172800000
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
 if p_action in ('claim','arm') and not h.auto_enabled and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then return jsonb_build_object('status','auto_disabled');end if;
 if p_action in ('claim','arm') and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='auto_delta')
   and not exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
   if not exists(
     select 1 from lsp_universal_private.history_intent i
     join lsp_universal_private.history_scan_state st on st.owner_id=i.owner_id and st.safe
     join lsp_universal_private.history_observed_source os on os.owner_id=i.owner_id and os.source_id=i.source_id and os.last_scan=st.scan_no
     where i.owner_id=u and i.media_key=m and i.intent_mode='auto_delta'
       and os.eligible_to_ms>=floor(extract(epoch from clock_timestamp())*1000)::bigint-172800000
       and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=i.source_id and ro.last_scan=st.scan_no and not ro.quarantined)
   ) then return jsonb_build_object('status','delta_unverified');end if;
 end if;
 if p_action='claim' and exists(select 1 from lsp_universal_private.seen_history where owner_id=u and media_key=m) then
   update lsp_universal_private.delivery set state='suppressed',updated_at=clock_timestamp() where owner_id=u and target_scope=tgt and target_group='history' and media_key=m and state='pending';
 end if;
 if p_data ? 'revision' and p_data->>'revision' is not null then
   v:=p_data->>'revision';if v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_revision');end if;rev:=v::bigint;
 end if;
 v:=p_data->>'fence';
 if v is not null and v !~ '^[0-9]{1,16}$' then return jsonb_build_object('status','invalid_fence');end if;
 select state into prior_state from lsp_universal_private.delivery where owner_id=u and target_scope=tgt and target_group='history' and media_key=m;
 r:=lsp_universal_private.transition(p_action,tgt,'history',m,null,null,p_device,v::bigint,rev,p_data->>'observation');
 if r->>'status'='confirmed' then
   insert into lsp_universal_private.seen_history(owner_id,media_key) values(u,m) on conflict do nothing;
   if p_action='finish' and prior_state='attempted' and exists(select 1 from lsp_universal_private.history_intent where owner_id=u and media_key=m and intent_mode='manual') then
     update lsp_universal_private.history_config set pilot_confirmed=true where owner_id=u;
   end if;
 end if;
 return r;
end;$$;
revoke all on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) from public,anon;
grant execute on function lsp_universal_private.history_gateway(text,uuid,text,text,text,jsonb) to authenticated;

commit;
