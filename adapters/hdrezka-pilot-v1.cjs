'use strict';

// Pilot gate: no I/O, no auth secrets. Only the coordinator may issue events.
// Explicit independently checked media/episode mappings, never inferred from
// provider numbering or a title search result. Production admission stays off
// until the caller can prove the backup and compatible-reader gates.
const {validate}=require('./hdrezka-v1.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowedKeys=['schema','event_id','device_id','device_seq','base_revision','kind',
  'media_key','episode_key','playback_session_id','source_kind','source_recipe',
  'position_seconds','duration_seconds'];
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function exact(o,keys){
  if(!o || typeof o!=='object' || Array.isArray(o))return false;
  const proto=Object.getPrototypeOf(o);
  return (proto===Object.prototype||proto===null)&&Reflect.ownKeys(o).length===keys.length&&
    keys.every(k=>own(o,k)&&own(Object.getOwnPropertyDescriptor(o,k),'value'));
}
function uuid(x){return typeof x==='string'&&UUID.test(x);}
function seq(x){return Number.isSafeInteger(x)&&x>0;}
function rev(x){return Number.isSafeInteger(x)&&x>=0;}
function bodyOf(e,external=false){
  return {schema:e.schema,kind:e.kind,media_key:e.media_key,episode_key:e.episode_key,
    source_recipe:e.source_recipe,position_seconds:e.position_seconds,
    duration_seconds:e.duration_seconds,external};
}
function preflight(e,device,currentRevision){
  if(!exact(e,allowedKeys)||e.source_kind!=='hdrezka'||!uuid(e.event_id)||
      !uuid(e.playback_session_id)||!uuid(device)||e.device_id!==device||
      !seq(e.device_seq)||!rev(e.base_revision)||!rev(currentRevision)||
      e.base_revision>currentRevision)return {ok:false,reason:'identity'};
  return validate(bodyOf(e));
}
function sourceKey(e){
  const r=e.source_recipe;
  return ['hdrezka',r.film_id,r.season_id,r.episode_id,r.translator_id].join(':');
}
// Approval is local, scoped to an exact episode and device/account, not a
// global title alias. No approval may be manufactured from SHADOW counters.
// "operator_checked" requires a later UI/manual independent verification.
function matchesApproval(body,approval,owner,device){
  if(!exact(approval,['schema','evidence','owner','device','media_key','episode_key',
      'film_id','season_id','episode_id'])||approval.schema!==1||
      approval.evidence!=='operator_checked'||!uuid(owner)||!uuid(device)||
      approval.owner!==owner||approval.device!==device)return false;
  const r=body.source_recipe;
  return approval.media_key===body.media_key&&approval.episode_key===body.episode_key&&
    approval.film_id===r.film_id&&approval.season_id===r.season_id&&
    approval.episode_id===r.episode_id;
}
function admit(body,approval,gate){
  const checked=validate(body);
  if(!checked.ok)return checked;
  if(!gate||gate.mode!=='PILOT'||(gate.backupVerified!==true&&gate.backupWaived!==true)||
     gate.compatibleReadersVerified!==true||gate.queueVerified!==true)
    return {ok:false,reason:'pilot_locked'};
  if(!matchesApproval(checked.event,approval,gate.owner,gate.device))
    return {ok:false,reason:'mapping_unverified'};
  // An external handoff alone cannot prove actual playback. Pilot v1 is
  // intentionally native-only; the current legacy external path is unchanged.
  if(body.external)return {ok:false,reason:'external_unconfirmed'};
  return {ok:true,event:checked.event};
}
// Coordinator-side batch construction. This is a staged plan, NOT a mutator.
// Invalid HDRezka events must be durably quarantined before a later sequence
// is sent (otherwise re-insertion could violate monotonic device_seq).
// A failure in persistence must leave the entire original queue untouched.
function utf8Length(s){
  // Works in Lampa WebViews without Node Buffer or TextEncoder.
  let n=0;
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if(c<128)n++;
    else if(c<2048)n+=2;
    else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&
      s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){n+=4;i++;}
    else n+=3;
  }
  return n;
}
function planBatch(queue,device,currentRevision){
  if(!Array.isArray(queue)||!uuid(device)||!rev(currentRevision))
    return {ok:false,reason:'queue_identity'};
  const batch=[],quarantine=[],remaining=[];
  const ids=new Set(), rejectedSessions=new Set();
  let prev=0,bytes=2,stopped=false;
  for(const e of queue){
    if(!e||!uuid(e.event_id)||e.device_id!==device||!seq(e.device_seq)||
        e.device_seq<=prev||ids.has(e.event_id))
      return {ok:false,reason:'queue_order'};
    prev=e.device_seq;ids.add(e.event_id);
    if(stopped){remaining.push(e);continue;}
    if(e.source_kind==='hdrezka'){
      const v=preflight(e,device,currentRevision);
      if(!v.ok){
        if(uuid(e.playback_session_id))rejectedSessions.add(e.playback_session_id);
        quarantine.push({event:e,reason:v.reason});continue;
      }
      if(rejectedSessions.has(e.playback_session_id)){
        quarantine.push({event:e,reason:'rejected_session'});continue;
      }
    }
    // jsonb::text inserts spaces; conservative headroom below server 100000.
    let size;
    try{size=utf8Length(JSON.stringify(e))+4*(Object.keys(e).length+
      Object.keys(e.source_recipe||{}).length+1);}
    catch(ignore){return {ok:false,reason:'serialization'};}
    if(size>90000)return {ok:false,reason:'oversized_event'};
    if(batch.length>=50||bytes+size+2>90000){
      stopped=true;remaining.push(e);continue;
    }
    batch.push(e);bytes+=size+2;
  }
  return {ok:true,batch,quarantine,remaining};
}
// Only a complete, non-deleted episode with an independently approved recipe
// is eligible for HDRezka resume. This is a selection helper, no auto-play.
function selectResume(snapshot,media,approval,owner,device){
  if(!snapshot||!Array.isArray(snapshot.resume_pointers)||
    !Array.isArray(snapshot.source_progress)||!Array.isArray(snapshot.watch_state))return null;
  const p=snapshot.resume_pointers.find(x=>x.media_key===media);
  if(!p)return null;
  const w=snapshot.watch_state.find(x=>x.media_key===media&&x.episode_key===p.episode_key);
  if(!w||w.deleted||w.state==='reset')return null;
  const s=snapshot.source_progress.find(x=>x.media_key===media&&
    x.episode_key===p.episode_key&&x.source_key===p.source_key&&!x.deleted);
  if(!s||s.source_kind!=='hdrezka')return null;
  const v=validate({schema:1,kind:'progress',media_key:media,episode_key:s.episode_key,
    source_recipe:s.source_recipe,position_seconds:s.position_seconds,
    duration_seconds:s.duration_seconds,external:false});
  if(!v.ok||sourceKey(v.event)!==s.source_key||
     !matchesApproval(v.event,approval,owner,device))return null;
  // Completed content stays explicit; no inferred next-episode or auto-start.
  return {...v.event,source_key:s.source_key,watched_state:w.state,revision:p.updated_revision};
}
module.exports={admit,preflight,planBatch,selectResume,matchesApproval};
