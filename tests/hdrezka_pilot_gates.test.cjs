'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {admit,preflight,planBatch,selectResume}=require('../adapters/hdrezka-pilot-v1.cjs');
const owner='11111111-1111-4111-8111-111111111111',device='22222222-2222-4222-8222-222222222222';
const session='33333333-3333-4333-8333-333333333333';
const recipe={film_id:'100',season_id:'13',episode_id:'82',translator_id:'5',voice_label:'Студия'};
const base={schema:1,kind:'started',media_key:'tmdb:tv:999',episode_key:'s2:e3',
  source_recipe:recipe,position_seconds:0,duration_seconds:0,external:false};
const approval={schema:1,evidence:'operator_checked',owner,device,media_key:base.media_key,
  episode_key:base.episode_key,film_id:'100',season_id:'13',episode_id:'82'};
const gate={mode:'PILOT',backupVerified:true,compatibleReadersVerified:true,queueVerified:true,owner,device};
function event(n,patch={}){
  const {external,...body}=base;
  return {...body,event_id:'aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0'),
    device_id:device,device_seq:n,base_revision:10,playback_session_id:session,source_kind:'hdrezka',...patch};
}
test('pilot locked by default and until every readiness flag is verified',()=>{
  assert.equal(admit(base,approval,null).reason,'pilot_locked');
  for(const key of ['backupVerified','compatibleReadersVerified','queueVerified'])
    assert.equal(admit(base,approval,{...gate,[key]:false}).reason,'pilot_locked');
  assert.equal(admit(base,approval,{...gate,mode:'SHADOW'}).reason,'pilot_locked');
});
test('explicit episode-specific independent approval required; no guessing from matching IDs',()=>{
  assert.equal(admit(base,null,gate).reason,'mapping_unverified');
  assert.equal(admit(base,{...approval,evidence:'title_match'},gate).reason,'mapping_unverified');
  for(const [key,value] of [['owner',device],['device',owner],['media_key','tmdb:tv:123'],
      ['episode_key','s2:e4'],['film_id','101'],['season_id','2'],['episode_id','3']])
    assert.equal(admit(base,{...approval,[key]:value},gate).reason,'mapping_unverified',key);
  const x=admit(base,approval,gate);assert.equal(x.ok,true);
  assert.notEqual(x.event.source_recipe,recipe);
  assert.equal(x.event.source_kind,'hdrezka');
  assert.equal('owner' in x.event,false);
  assert.equal('device' in x.event,false);
});
test('external handoff cannot create a pilot write or false completion',()=>{
  assert.equal(admit({...base,external:true},approval,gate).reason,'external_unconfirmed');
  assert.equal(admit({...base,kind:'completed',position_seconds:89,duration_seconds:100},approval,gate).ok,false);
  assert.equal(admit({...base,kind:'completed',position_seconds:90,duration_seconds:100},approval,gate).ok,true);
});
test('queue event envelope rejects future revisions, foreign device, fields and malformed metadata',()=>{
  assert.equal(preflight(event(1),device,10).ok,true);
  for(const p of [{base_revision:11},{device_id:owner},{device_seq:0},{event_id:'bad'},
    {playback_session_id:'bad'},{token:'secret'},{source_recipe:{...recipe,url:'https://invalid.example'}},
    {kind:'progress',position_seconds:3,duration_seconds:0}])
    assert.equal(preflight(event(1,p),device,10).ok,false);
});
test('plan quarantines invalid provider payload without modifying legacy events or original queue',()=>{
  const bad=event(2,{source_recipe:{...recipe,film_id:'bad'}});
  const old=event(1,{source_kind:'torrent',source_recipe:{infohash:'A'.repeat(40),file_index:0,file_path:'file.mkv'}});
  const online=event(3,{source_kind:'lampac',source_recipe:{balanser:'test'}});
  const queue=[old,bad,online],before=JSON.stringify(queue);
  const p=planBatch(queue,device,10);
  assert.equal(p.ok,true);assert.deepEqual(p.batch,[old,online]);
  assert.equal(p.quarantine[0].event,bad);assert.equal(p.quarantine[0].reason,'source_recipe');
  assert.deepEqual(p.remaining,[]);assert.equal(JSON.stringify(queue),before);
});
test('sequence anomalies cannot be silently reordered or dropped',()=>{
  assert.equal(planBatch([event(2),event(1)],device,10).ok,false);
  assert.equal(planBatch([event(1),event(1)],device,10).ok,false);
  assert.equal(planBatch([event(1,{device_id:owner})],device,10).ok,false);
});
test('bounded batches preserve order and leave untouched tail',()=>{
  const queue=Array.from({length:55},(_,i)=>event(i+1));
  const p=planBatch(queue,device,10);assert.equal(p.ok,true);
  assert.equal(p.batch.length,50);assert.deepEqual(p.remaining,queue.slice(50));
  assert.equal(planBatch([event(1,{source_kind:'torrent',source_recipe:{file_path:'я'.repeat(50000)}})],device,10).reason,'oversized_event');
});
test('resume requires exact non-deleted pointer, matching provider episode and approved mapping',()=>{
  const p={media_key:base.media_key,episode_key:base.episode_key,source_key:'hdrezka:100:13:82:5',updated_revision:15};
  const source={...p,source_kind:'hdrezka',source_recipe:recipe,position_seconds:120,duration_seconds:1000,deleted:false};
  const state={media_key:base.media_key,episode_key:base.episode_key,state:'in_progress',deleted:false};
  const snap={resume_pointers:[p],source_progress:[source],watch_state:[state]};
  const r=selectResume(snap,base.media_key,approval,owner,device);
  assert.equal(r.position_seconds,120);assert.equal(r.revision,15);
  assert.equal(r.episode_key,'s2:e3');assert.equal(r.source_recipe.translator_id,'5');
  assert.equal(selectResume(snap,base.media_key,null,owner,device),null);
  assert.equal(selectResume({...snap,watch_state:[{...state,state:'reset'}]},base.media_key,approval,owner,device),null);
  assert.equal(selectResume({...snap,source_progress:[{...source,deleted:true}]},base.media_key,approval,owner,device),null);
  assert.equal(selectResume({...snap,source_progress:[{...source,source_recipe:{...recipe,translator_id:'6'}}]},base.media_key,approval,owner,device),null);
});
