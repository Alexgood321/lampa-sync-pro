-- Run only against the disposable CI database. No real user IDs or history.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $test$
declare
  a constant uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  b constant uuid:='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  session_a constant uuid:='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  session_b constant uuid:='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  media constant text:='tmdb:tv:123456';
  e jsonb;
  q jsonb;
  r jsonb;
  n integer:=0;
begin
  e:=jsonb_build_object('schema',1,'event_id',gen_random_uuid(),'device_id',a,
    'device_seq',1,'base_revision',0,'kind','started','media_key',media,
    'episode_key','s1:e1','playback_session_id',session_a,
    'source_kind','hdrezka','source_recipe',jsonb_build_object('film_id','123','season_id','101',
      'episode_id','891','translator_id','5','voice_label','Synthetic'),
    'position_seconds',0,'duration_seconds',0);
  r:=public.lsp_sync_push(jsonb_build_array(e),0);
  if r->>'accepted'<>'1' or r->>'revision'<>'1' then raise exception 'start failed: %',r; end if;
  n:=n+1;
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',2,'base_revision',1,
    'kind','progress','position_seconds',250,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),1);
  if public.lsp_get_resume(media)->>'position_seconds'<>'250' then raise exception 'progress failed'; end if;
  n:=n+1;
  r:=public.lsp_sync_push(jsonb_build_array(q),2);
  if r->>'duplicates'<>'1' or r->>'revision'<>'2' then raise exception 'dedupe failed'; end if;
  n:=n+1;
  -- A second device opening the same source must not zero existing progress.
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_id',b,'device_seq',1,
    'base_revision',2,'playback_session_id',session_b);
  r:=public.lsp_sync_push(jsonb_build_array(q),2);
  if public.lsp_get_resume(media)->>'position_seconds'<>'250' then raise exception 'zero start overwrote checkpoint'; end if;
  n:=n+1;
  -- A late event from the previous session is ignored even with current base.
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',3,'base_revision',3,
    'kind','progress','position_seconds',800,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),3);
  if r->>'ignored'<>'1' or public.lsp_get_resume(media)->>'position_seconds'<>'250' then
    raise exception 'stale session applied';
  end if;
  n:=n+1;
  -- Different translation is an independent source; never copy previous position.
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_id',b,'device_seq',2,
    'base_revision',4,'playback_session_id',session_b,
    'source_recipe',(e->'source_recipe')||'{"translator_id":"6"}'::jsonb);
  r:=public.lsp_sync_push(jsonb_build_array(q),4);
  if public.lsp_get_resume(media)->>'source_key'<>'hdrezka:123:101:891:6' or
    public.lsp_get_resume(media)->>'position_seconds'<>'0' or
    (select count(*) from public.lsp_source_progress where media_key=media)<>2 then
    raise exception 'translation isolation failed';
  end if;
  n:=n+1;
  -- Invalid HDRezka event in a mixed batch must roll back earlier valid rows.
  begin
    perform public.lsp_sync_push(jsonb_build_array(
      q||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',3,'base_revision',5,
        'kind','progress','position_seconds',200,'duration_seconds',1000),
      q||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',4,'base_revision',5,
        'source_recipe',(q->'source_recipe')||'{"url":"https://invalid.example"}'::jsonb)),5);
    raise exception 'invalid batch accepted';
  exception when others then
    if sqlerrm<>'unexpected_hdrezka_fields' then raise; end if;
  end;
  if public.lsp_sync_snapshot()->>'revision'<>'5' or
     public.lsp_get_resume(media)->>'position_seconds'<>'0' then raise exception 'partial batch committed'; end if;
  n:=n+1;
  -- Existing legacy source can still write after the rejected batch.
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_id',b,'device_seq',3,
    'base_revision',5,'playback_session_id',session_b,'source_kind','torrent',
    'source_recipe','{"infohash":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","file_index":0,"file_path":"S01E01.mkv"}'::jsonb);
  r:=public.lsp_sync_push(jsonb_build_array(q),5);
  if public.lsp_get_resume(media)->>'source_kind'<>'torrent' then raise exception 'torrent compatibility failed'; end if;
  n:=n+1;
  -- Manual reset is authoritative; late HDRezka progress must not resurrect it.
  q:=jsonb_build_object('schema',1,'event_id',gen_random_uuid(),'device_id',b,'device_seq',4,
    'base_revision',6,'kind','marked_unwatched','media_key',media,'episode_key','s1:e1');
  r:=public.lsp_sync_push(jsonb_build_array(q),6);
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',4,'base_revision',5,
    'kind','progress','position_seconds',900,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),7);
  if r->>'ignored'<>'1' or public.lsp_get_resume(media) is not null or
     (select state from public.lsp_watch_state where media_key=media and episode_key='s1:e1')<>'reset'
     then raise exception 'reset resurrected'; end if;
  n:=n+1;
  -- Fresh, separately approved viewing on A; B reads the exact saved tuple.
  e:=e||jsonb_build_object('media_key','tmdb:tv:123457','device_seq',5,
    'event_id',gen_random_uuid(),'base_revision',8,
    'source_recipe',(e->'source_recipe')||'{"film_id":"124"}'::jsonb);
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',6,
    'kind','progress','position_seconds',123,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(e,q),8);
  if r->>'accepted'<>'2' or r->>'revision'<>'10' then raise exception 'periodic first pair failed: %',r; end if;
  n:=n+1;
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',7,
    'base_revision',10,'kind','progress','position_seconds',95,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),10);
  if r->>'accepted'<>'1' or public.lsp_get_resume('tmdb:tv:123457')->>'position_seconds'<>'95'
     then raise exception 'acknowledged rewind failed'; end if;
  n:=n+1;
  r:=public.lsp_get_resume('tmdb:tv:123457');
  if r->>'revision'<>'11' or r->>'source_kind'<>'hdrezka' or
     r->>'episode_key'<>'s1:e1' or r->'source_recipe'->>'translator_id'<>'5'
     or r->'source_recipe'->>'film_id'<>'124' then raise exception 'cross-device resume tuple incorrect'; end if;
  n:=n+1;
  -- B continues same translation. A's subsequent checkpoint must lose even
  -- when it has a current global revision; B's actual rewind is authoritative.
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_id',b,'device_seq',5,
    'base_revision',11,'playback_session_id',session_b);
  r:=public.lsp_sync_push(jsonb_build_array(q),11);
  if r->>'accepted'<>'1' or public.lsp_get_resume('tmdb:tv:123457')->>'position_seconds'<>'95'
     then raise exception 'second device launch lost progress'; end if;
  n:=n+1;
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_seq',8,'base_revision',12,
    'kind','progress','position_seconds',999,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),12);
  if r->>'ignored'<>'1' then raise exception 'older device checkpoint accepted'; end if;
  q:=e||jsonb_build_object('event_id',gen_random_uuid(),'device_id',b,'device_seq',6,'base_revision',13,
    'playback_session_id',session_b,'kind','progress','position_seconds',150,'duration_seconds',1000);
  r:=public.lsp_sync_push(jsonb_build_array(q),13);
  if r->>'accepted'<>'1' or public.lsp_get_resume('tmdb:tv:123457')->>'position_seconds'<>'150'
     then raise exception 'second device progress failed'; end if;
  n:=n+1;
  perform set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
  if (select count(*) from public.lsp_source_progress)<>0 or
     (select count(*) from public.lsp_sync_events)<>0 or
     public.lsp_get_resume(media) is not null then raise exception 'RLS leak'; end if;
  n:=n+1;
  raise notice 'PASS % HDRezka SQL pilot assertions',n;
end;
$test$;
rollback;
