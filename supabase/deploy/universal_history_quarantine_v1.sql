-- Tolerate a stable singleton unidentified row; preserve all receipts and tables.
begin;
create or replace function lsp_universal_private.history_snapshot(u uuid,p jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare
 prev lsp_universal_private.history_scan_state%rowtype;
 sn bigint; now_ms bigint; safe boolean; raw_count integer; rejected integer; new_count integer; ids jsonb; unknown_now text[]; unknown_before text[]; isolated boolean;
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
 if prev.scan_no is not null and new_count>20 then return jsonb_build_object('status','snapshot_delta_limit');end if;
 -- Changed/oversized quarantine breaks the chain. The first subsequent safe
 -- snapshot is baseline only. A recovered row cannot be treated as new.
 if not safe or not coalesce(prev.safe,false) then
   update lsp_universal_private.history_observed_source set eligible_from_ms=null,eligible_to_ms=null where owner_id=u and eligible_to_ms is not null;
 end if;
 insert into lsp_universal_private.history_observed_source(owner_id,source_id,first_scan,last_scan,eligible_from_ms,eligible_to_ms)
 select u,g.sid,sn,sn,
   case when g.eligible then prev.scanned_ms end,case when g.eligible then now_ms end
 from (
   select x->>'source_id' sid,bool_or(
     safe and coalesce(prev.safe,false) and now_ms>prev.scanned_ms and now_ms-prev.scanned_ms<=172800000
     and x->>'quarantined'='false'
     and (x->>'date_label' in ('сегодня','Сегодня','today','Today','вчера','Вчера','yesterday','Yesterday')
       or (case when coalesce(x->>'source_date_ms','')~'^[1-9][0-9]{0,15}$' then (x->>'source_date_ms')::bigint end)>prev.scanned_ms)
     and not exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.row_id=x->>'row_id')
   ) eligible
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
    and s.eligible_to_ms>=now_ms-172800000
    and not exists(select 1 from lsp_universal_private.history_intent i where i.owner_id=u and i.source_id=s.source_id)
    and exists(select 1 from lsp_universal_private.history_observed_row ro where ro.owner_id=u and ro.source_id=s.source_id and ro.last_scan=sn and not ro.quarantined)
   order by s.eligible_to_ms,s.source_id limit 100) q;
 return jsonb_build_object('status','snapshot_saved','safe',safe,'scan_no',sn,'eligible',ids,'quarantined',rejected,'unknown',cardinality(unknown_now),'isolated',isolated);
end;$$;
revoke all on function lsp_universal_private.history_snapshot(uuid,jsonb) from public,anon,authenticated;
commit;
