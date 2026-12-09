-- Card membership does not require a fabricated watch timestamp.
begin;
alter table lsp_universal_private.kp_import_job add column scan_report jsonb not null default '{}'::jsonb check(jsonb_typeof(scan_report)='object');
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
   return jsonb_build_object('status','import_status','phase',job.phase,'counts',counts,'work',work,'review',reviews,'scan_report',job.scan_report);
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
     state=case when state<>'uncertain' and (v_reason in ('mapping_missing','mapping_conflict','unsupported_type','readback_conflict','numeric_alias_conflict','event_conflict') or attempts>=5) then 'review' else state end,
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
