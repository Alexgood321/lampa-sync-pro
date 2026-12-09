/* Lampa Sync Pro 0.2.1-pilot | https://github.com/Alexgood321/lampa-sync-pro
 * Supabase Auth + transactional RPC. Torrent-only capture and guarded resume.
 * Does not modify CUB, Trakt, HDRezka/Netlify or native history during bootstrap.
 */
(function (win) {
  'use strict';
  if (!win || !win.Lampa) return;
  if (typeof win.plugin_lampa_sync_pro_destroy === 'function') {
    try { win.plugin_lampa_sync_pro_destroy(); } catch (ignored) {}
  } else if (win.plugin_lampa_sync_pro_ready) return;
  win.plugin_lampa_sync_pro_ready = true;

  var Lampa = win.Lampa;
  var L = Lampa;
  var VERSION = '0.2.9';
  var CHANNEL = 'pilot';
  // Available, but never active by default. Account/device opt-in required.
  var HDREZKA_PILOT_WRITE_ENABLED = true;
  var BASE = 'https://kkrmivgrnfqauvplccqm.supabase.co';
  var KEY = 'sb_publishable_mpmJzdr8DZM4kukXPAdKmw_6YDWl2VH';
  var STORE_KEY = 'lampa_sync_pro_local_v1';
  var STOPPED = false;
  var loaded = false, db = null, storageMode = 'indexeddb';
  var subscriptions = [], sendTimer = null;
  var networkBusy = false, refreshing = false, refreshWaiters = [];
  var lastSuccessfulSync = 0;
  var recoveryWritePending = false;
  var hdrezkaQuarantine = [], pilotBinding=null, pilotApproval=null, pilotBindingPending=false;
  var retryAfter = 0, active = null, staged = null, currentFull = null;
  var lastTorrent = null, torrPoll = null, torrStatus = 'not_checked';
  var torrentResumeJob = null, torrentFocusJob = null;
  var resumeFilesCache=null, resumePrefetchJob=null;
  var resumeOverrides = {}, stateListeners = [], onlineResumeTimer=null;
  // Supabase Realtime Phoenix 1.0.0; only the per-user revision head is replicated.
  var rtSocket=null, rtAccount='', rtTopic='', rtJoinRef='', rtRef=0;
  var rtJoined=false, rtStarting=false, rtState='disconnected', rtAttempt=0;
  var rtSubscriptions=[], rtHeartbeat=null, rtPingRef='', rtPingAt=0;
  var rtJoinTimeout=null, rtReconnect=null, rtAuthTimer=null, rtPullTimer=null;
  var rtPendingRevision=0, rtLastEventAt=0, rtJoinCatchup=false;
  var deviceRegistrationAt = 0;
  var state = { schema: 1, userId: '', auth: null, deviceId: '', seq: 0,
    revision: 0, snapshot: null, outbox: [], lastTorrent: null, lastPlayback: null };

  function number(value) {
    var x = Number(value);
    return isFinite(x) ? x : 0;
  }
  function str(x) { return x === null || x === undefined ? '' : String(x).trim(); }
  function validUUID(x) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str(x)); }
  function uuid() {
    var c = win.crypto || win.msCrypto;
    if (!c || typeof c.getRandomValues !== 'function') return '';
    var bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var h = [], i;
    for (i = 0; i < 16; i++) h.push(('0' + bytes[i].toString(16)).slice(-2));
    return h.slice(0,4).join('') + '-' + h.slice(4,6).join('') + '-' +
      h.slice(6,8).join('') + '-' + h.slice(8,10).join('') + '-' + h.slice(10).join('');
  }
  function note(message) {
    if (!STOPPED && L.Noty && L.Noty.show) L.Noty.show('Lampa Sync: ' + message);
  }
  function option(name, def) {
    try {
      var v = L.Storage.get('lsp_' + name, def);
      return v === true || v === 'true';
    } catch (e) { return def; }
  }

  // SHADOW only: no calls to newEvent, RPC, Favorite or durable storage.
  // This validator is copied from adapters/hdrezka-v1.cjs; CI checks parity.
  var hdrezkaShadow = (function() {
    /* HDREZKA_CONTRACT_BEGIN */
// Pure, disconnected v1 contract. No player subscriptions, storage or network.
// Canonical identity must be established by the future trusted resolver; this
// validates its representation, not the truth of a TMDB/provider mapping.
const VERSION = 1;
const ID = /^[1-9]\d{0,11}$/;
const ZERO_ID = /^(0|[1-9]\d{0,11})$/;
const MEDIA = /^tmdb:(movie|tv):[1-9]\d{0,11}$/;
const EPISODE = /^s(0|[1-9]\d{0,2}):e([1-9]\d{0,3})$/;
const TYPES = new Set(['started','progress','paused','stopped','completed']);
const FIELDS = ['schema','kind','media_key','episode_key','source_recipe',
  'position_seconds','duration_seconds','external'];
const RECIPE = ['film_id','season_id','episode_id','translator_id','voice_label'];
function plain(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
}
function exact(x, fields) {
  return plain(x) && Reflect.ownKeys(x).length === fields.length &&
    fields.every(k => Object.prototype.hasOwnProperty.call(x,k) &&
      Object.prototype.hasOwnProperty.call(Object.getOwnPropertyDescriptor(x,k),'value'));
}
function matches(re,x) { return typeof x === 'string' && re.test(x); }
function seconds(x) { return Number.isInteger(x) && x >= 0 && x <= 86400; }
function reject(reason) { return {ok:false,reason}; }

function validate(input) {
  // All fields required; unknown fields (including URLs and auth data) rejected.
  if (!exact(input,FIELDS) || input.schema !== VERSION) return reject('schema');
  if (!TYPES.has(input.kind) || typeof input.external !== 'boolean') return reject('kind');
  if (!matches(MEDIA,input.media_key)) return reject('media_identity');
  const movie = input.media_key.indexOf('tmdb:movie:') === 0;
  if (movie ? input.episode_key !== 'movie' : !matches(EPISODE,input.episode_key))
    return reject('episode_identity');
  const r = input.source_recipe;
  if (!exact(r,RECIPE) || !matches(ID,r.film_id) ||
      !matches(ZERO_ID,r.translator_id) ||
      typeof r.voice_label !== 'string' || r.voice_label.length > 100 ||
      /[\x00-\x1f\x7f]/.test(r.voice_label) || /(?:https?:\/\/|magnet:|bearer\s)/i.test(r.voice_label))
    return reject('source_recipe');
  if (movie ? (r.season_id !== '0' || r.episode_id !== '0') :
      (!matches(ZERO_ID,r.season_id) || !matches(ID,r.episode_id)))
    return reject('source_episode');
  const p=input.position_seconds, d=input.duration_seconds;
  if (!seconds(p) || !seconds(d) || (p>0 && d===0) || (d>0 && p>d+30))
    return reject('timecode');
  // No unsupported external progress or inferred completion in v1.
  if (input.external && (input.kind!=='started' || p!==0 || d!==0))
    return reject('external_untracked');
  if (input.kind==='started' && (p!==0 || d!==0)) return reject('start_timecode');
  if (input.kind==='completed' && (d<60 || p/d<0.9)) return reject('completion_evidence');
  const event = {schema:VERSION,kind:input.kind,media_key:input.media_key,
    episode_key:input.episode_key,source_kind:'hdrezka',
    source_recipe:{film_id:r.film_id,season_id:r.season_id,episode_id:r.episode_id,
      translator_id:r.translator_id,voice_label:r.voice_label},
    position_seconds:p,duration_seconds:d};
  // Sync Pro alone assigns event_id/device_id/device_seq/base_revision/session.
  return {ok:true,event,external:input.external};
}

    /* HDREZKA_CONTRACT_END */
    var pilotCore=(function(){
      /* HDREZKA_PILOT_BEGIN */
// Pilot gate: no I/O, no auth secrets. Only the coordinator may issue events.
// Explicit independently checked media/episode mappings, never inferred from
// provider numbering or a title search result. Production admission stays off
// until the caller can prove the backup and compatible-reader gates.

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
      /* HDREZKA_PILOT_END */
      return {admit:admit,preflight:preflight,planBatch:planBatch,selectResume:selectResume,matchesApproval:matchesApproval};
    })();
    var pending=null, running=null, blocked=false;
    var counts={}, last=null, approval=null, preview=null;
    var MARK='__lsp_hdrezka_shadow_v1';
    function inc(name){counts[name]=(counts[name]||0)+1;}
    function clear(){pending=null;running=null;blocked=false;counts={};last=null;approval=null;preview=null;}
    function enabled(){return !STOPPED && loaded && option('hdrezka_shadow',false);}
    function pilotEnabled(){return !!(HDREZKA_PILOT_WRITE_ENABLED&&pilotBinding&&state.auth&&
      pilotBinding.owner===state.userId&&pilotBinding.device===state.deviceId&&pilotBinding.backupWaived===true);}
    function setPilot(on,done){
      if(!loaded||!state.auth||!validUUID(state.userId)||!validUUID(state.deviceId))return done(false);
      if(pilotBindingPending||(on&&activeCloud()))return done(false);
      pilotBindingPending=true;
      pilotBinding=on?{owner:state.userId,device:state.deviceId,backupWaived:true}:null;
      if(on){L.Storage.set('lsp_hdrezka_shadow',true);restoreApproval();}
      persistRecoveredQueue(function(err){pilotBindingPending=false;if(err&&on){pilotBinding=null;save();}done(!err);});
    }
    function restoreApproval(){approval=pilotApproval;}
    function marked(data){return !!data && Object.prototype.hasOwnProperty.call(data,MARK);}
    function prepare(candidate) {
      if(!enabled())return null;
      pending=null;
      try {
        // Canonical identity is an unverified candidate, never a proven mapping.
        if(!exact(candidate,['schema','media_key','episode_key','source_recipe']) ||
          candidate.schema!==1) {inc('invalid');return 'invalid';}
        var r=candidate.source_recipe;
        if(!exact(r,RECIPE) || !matches(ID,r.film_id) ||
          !matches(ZERO_ID,r.season_id) || !matches(ZERO_ID,r.episode_id) ||
          !matches(ZERO_ID,r.translator_id) || typeof r.voice_label!=='string' ||
          r.voice_label.length>100 || /[\x00-\x1f\x7f]/.test(r.voice_label) ||
          /(?:https?:\/\/|magnet:|bearer\s)/i.test(r.voice_label)){
          inc('invalid');return 'invalid';
        }
        var media=candidate.media_key, ep=candidate.episode_key;
        if(typeof media!=='string'||typeof ep!=='string'||
          (media!==''&&!matches(MEDIA,media))||
          (ep!==''&&ep!=='movie'&&!matches(EPISODE,ep))){inc('invalid');return 'invalid';}
        var recipe={film_id:r.film_id,season_id:r.season_id,episode_id:r.episode_id,
          translator_id:r.translator_id,voice_label:r.voice_label};
        var shape=validate({schema:1,kind:'started',media_key:media,episode_key:ep,
          source_recipe:recipe,position_seconds:0,duration_seconds:0,external:false});
        var id=uuid();if(!id){inc('invalid');return 'invalid';}
        pending={id:id,at:Date.now(),owner:state.userId,device:state.deviceId,
          candidate:{media_key:media,episode_key:ep,source_recipe:recipe},
          shape:shape.ok,phase:'prepared'};
        inc('prepared');return id;
      }catch(ignore){inc('invalid');return 'invalid';}
    }
    function alive(ctx) {
      return !!ctx && !STOPPED && loaded && (enabled()||ctx.cloudOwned===true) &&
        ctx.owner===state.userId && ctx.device===state.deviceId;
    }
    function eligible(ctx){
      return pilotEnabled() && !pilotBindingPending && alive(ctx) && !!approval &&
        option('capture',true) && !!state.auth && ctx.shape &&
        state.outbox.length<=598 && hdrezkaQuarantine.length<100 &&
        pilotCore.matchesApproval({media_key:ctx.candidate.media_key,episode_key:ctx.candidate.episode_key,
          source_recipe:ctx.candidate.source_recipe},approval,state.userId,state.deviceId);
    }
    function reserveNative(marker){
      return !!pending && pending.id===marker && eligible(pending);
    }
    function claimNative(marker){
      if(!running||running.id!==marker||['created','started'].indexOf(running.phase)<0||
        !eligible(running))return false;
      if(Date.now()-running.at>120000||Date.now()<running.at)return false;
      running.cloudOwned=true;running.writeEligible=true;running.approval=Object.assign({},approval);
      running.backupWaived=true;
      return true;
    }
    function drain(){
      if(running&&running.cloudOwned){pending=null;return;}
      clear();
    }
    function activeCloud(){return !!(running&&running.cloudOwned);}
    function create(data){
      running=null;blocked=marked(data);
      var p=pending;pending=null;
      if(!blocked)return false;
      if(!alive(p)||p.id!==data[MARK]||Date.now()-p.at>120000||
        Date.now()<p.at){if(enabled())inc('unmatched');return true;}
      running=p;running.phase='created';inc('created');
      return true;
    }
    function start(data,external){
      if(!marked(data)&&!blocked)return false;
      if(!marked(data)||!alive(running)||running.id!==data[MARK]||
        running.phase!=='created'||Date.now()-running.at>120000){
        if(enabled())inc('unmatched');return true;
      }
      running.phase=external?'external':'started';
      running.baseRevision=state.revision;
      running.writeEligible=!external&&(running.cloudOwned||eligible(running));
      running.nextCheckpoint=Date.now()+20000;
      preview=null;
      inc(external?'external_handoff':'start_signal');
      // Record only metadata and whether the v1 envelope is well-formed.
      // No URLs, auth, opaque launch IDs, or user/device identifiers.
      last={media_key:running.candidate.media_key,episode_key:running.candidate.episode_key,
        film_id:running.candidate.source_recipe.film_id,
        season_id:running.candidate.source_recipe.season_id,
        episode_id:running.candidate.source_recipe.episode_id,
        translator_id:running.candidate.source_recipe.translator_id,
        mapping:'unverified',contract_shape:running.shape,
        phase:running.phase,position_seconds:0,duration_seconds:0};
      return true;
    }
    function time(e){
      if(!blocked)return false;
      if(!alive(running)||running.phase!=='started'||!e||!last)return true;
      var p=e.current==null?e.time:e.current,d=e.duration;
      // Do not turn missing/invalid timecodes into a real zero or completion.
      if(typeof p!=='number'||typeof d!=='number'||!isFinite(p)||!isFinite(d)||
        p<0||d<=0||p>86400||d>86400||p>d+30){inc('bad_timecode');return true;}
      p=Math.round(p);d=Math.round(d);
      if(d<1)return true;
      if(!running.observed){running.observed=true;inc('observed_timecode');}
      last.position_seconds=p;last.duration_seconds=d;
      if(!running.previewAt||Date.now()-running.previewAt>=20000){
        running.previewAt=Date.now();previewEvent(running,'progress',p,d);
      }
      if(!running.complete&&d>=60&&p/d>=0.9){running.complete=true;inc('threshold_observed');}
      if(Date.now()>=running.nextCheckpoint)checkpointNative('progress');
      return true;
    }
    function checkpointNative(kind){
      if(!blocked||!alive(running)||running.phase!=='started'||!running.observed||!last)return;
      running.nextCheckpoint=Date.now()+20000;
      queueConfirmed(running,last.position_seconds,last.duration_seconds,kind);
    }
    function close(){
      if(blocked&&alive(running)){inc('closed');if(last){last.phase='closed';if(running.observed){
        previewEvent(running,'stopped',last.position_seconds,last.duration_seconds);checkpointNative('stopped');
      }}}
      running=null;blocked=false;
    }
    // The following rehearsal never sends RPCs or alters state.outbox.
    // Approval is explicit, in memory, scoped to this account/device/episode.
    function approveLast(){
      if(!enabled()||!state.auth||!validUUID(state.userId)||!validUUID(state.deviceId)||
          !last||last.contract_shape!==true||last.phase!=='closed'||last.duration_seconds<=0)return false;
      approval={schema:1,evidence:'operator_checked',owner:state.userId,device:state.deviceId,
        media_key:last.media_key,episode_key:last.episode_key,film_id:last.film_id,
        season_id:last.season_id,episode_id:last.episode_id};
      pilotApproval=Object.assign({},approval);save();
      preview=null;inc('operator_approval');
      if(currentFull)updateFull(currentFull);
      return true;
    }
    function previewEvent(ctx,kind,p,d){
      if(!alive(ctx)||!approval||!ctx.shape||!state.auth||ctx.phase==='external')return;
      if(!ctx.rehearsedStart&&kind!=='started'){
        ctx.rehearsedStart=true;previewEvent(ctx,'started',0,0);
      }
      var c=ctx.candidate;
      var input={schema:1,kind:kind,media_key:c.media_key,episode_key:c.episode_key,
        source_recipe:c.source_recipe,position_seconds:p,duration_seconds:d,external:false};
      // These flags exercise hypothetical readiness in a read-only rehearsal.
      // They do NOT assert actual production readiness.
      var gate={mode:'PILOT',backupVerified:true,compatibleReadersVerified:true,queueVerified:true,
        owner:state.userId,device:state.deviceId};
      var admitted=pilotCore.admit(input,approval,gate);
      if(!admitted.ok){preview={status:'rejected',reason:admitted.reason};return;}
      var e=Object.assign({},admitted.event,{event_id:uuid(),device_id:state.deviceId,
        device_seq:state.seq+1,base_revision:state.revision,playback_session_id:ctx.id});
      var result=pilotCore.planBatch(state.outbox.concat([e]),state.deviceId,state.revision);
      var accepted=result.ok&&result.batch.some(function(item){return item.event_id===e.event_id;});
      var deferred=result.ok&&result.remaining.some(function(item){return item.event_id===e.event_id;});
      preview={status:accepted?'validated':deferred?'deferred':'rejected',
        reason:result.reason||(accepted||deferred?'':'quarantined'),
        kind:kind,position_seconds:p,duration_seconds:d,production_write:false};
    }
    // First pilot sends a pair only after confirmed native playback ends.
    // Same captured base revision and session, atomic server transaction.
    function queueConfirmed(ctx,p,d,kind){
      if(!HDREZKA_PILOT_WRITE_ENABLED||!ctx.cloudOwned||!ctx.writeEligible||!alive(ctx)||!state.auth||
        !ctx.approval||ctx.backupWaived!==true||!validUUID(state.deviceId)||
        !isSafeSeq(ctx.baseRevision)||ctx.baseRevision>state.revision||
        p<0||(!ctx.writeStarted&&p===0)||d<=0||state.outbox.length>598||hdrezkaQuarantine.length>=100||
        !isSafeSeq(state.seq+2))return false;
      var c=ctx.candidate;
      var gate={mode:'PILOT',backupWaived:ctx.backupWaived===true,compatibleReadersVerified:true,queueVerified:true,
        owner:state.userId,device:state.deviceId};
      // Explicit per-device waiver; never misreport a backup as verified.
      var finalKind=d>=60&&p/d>=0.9?'completed':kind;
      if(ctx.writeCompleted)return false;
      if(ctx.lastPosition===p&&ctx.lastDuration===d&&finalKind!=='stopped')return false;
      // Offline checkpoints retain the original revision until the preceding
      // transaction is positively acknowledged; never invent a newer revision.
      // A newer snapshot for this episode means the active session may have
      // been reset or superseded. Do not silently adopt its revision.
      if(ctx.writeStarted&&Number.isSafeInteger(ctx.ackRevision)&&state.snapshot&&(state.snapshot.watch_state||[]).some(function(w){
        return w.media_key===c.media_key&&w.episode_key===c.episode_key&&
          Number(w.updated_revision)>ctx.ackRevision;
      })){ctx.writeEligible=false;inc('pilot_stale_session');return false;}
      function make(kind,position,duration,offset){
        var input={schema:1,kind:kind,media_key:c.media_key,episode_key:c.episode_key,
          source_recipe:c.source_recipe,position_seconds:position,duration_seconds:duration,external:false};
        var a=pilotCore.admit(input,ctx.approval,gate);
        if(!a.ok)return null;
        var e=Object.assign({},a.event,{event_id:uuid(),device_id:state.deviceId,
          device_seq:state.seq+offset,base_revision:Number.isSafeInteger(ctx.ackRevision)?ctx.ackRevision:ctx.baseRevision,playback_session_id:ctx.id});
        return pilotCore.preflight(e,state.deviceId,state.revision).ok?e:null;
      }
      var start=ctx.writeStarted?null:make('started',0,0,1),finish=make(finalKind,p,d,ctx.writeStarted?1:2);
      if(!finish||(!ctx.writeStarted&&(!start||start.event_id===finish.event_id)))return false;
      if(hdrezkaQuarantine.some(function(q){return q.event&&q.event.playback_session_id===ctx.id;}))return false;
      // Do not recreate an episode after a locally queued manual reset.
      if(state.outbox.some(function(e){return e.media_key===c.media_key&&e.episode_key===c.episode_key&&
        (e.kind==='marked_unwatched'||e.kind==='deleted');}))return false;
      if(start){state.seq+=2;state.outbox.push(start,finish);inc('pilot_pairs_queued');}
      else {state.seq++;state.outbox.push(finish);inc('pilot_checkpoints_queued');}
      ctx.writeStarted=true;ctx.lastPosition=p;ctx.lastDuration=d;
      if(finalKind==='completed')ctx.writeCompleted=true;
      recoveryWritePending=true;
      save();scheduleSync();
      return true;
    }
    function preflightPair(pair){
      if(!Array.isArray(pair)||pair.length!==2)return false;
      var a=pair[0],b=pair[1];
      if(!pilotCore.preflight(a,state.deviceId,state.revision).ok||
         !pilotCore.preflight(b,state.deviceId,state.revision).ok)return false;
      return a.kind==='started'&&(b.kind==='progress'||b.kind==='paused'||b.kind==='stopped'||b.kind==='completed')&&
        a.playback_session_id===b.playback_session_id&&a.media_key===b.media_key&&
        a.episode_key===b.episode_key&&a.base_revision===b.base_revision&&
        a.device_seq+1===b.device_seq&&a.event_id!==b.event_id&&
        JSON.stringify(a.source_recipe)===JSON.stringify(b.source_recipe);
    }
    function ack(batch,data){
      if(!running||!batch.length||running.id!==batch[0].playback_session_id)return;
      // Only a fully accepted transaction can establish a fresh revision.
      // Duplicate/ignored acknowledgements require a new confirmed session.
      if(data.ignored||data.duplicates||data.accepted!==batch.length){running.writeEligible=false;return;}
      running.ackRevision=data.revision;
    }
    function resumeRecord(key,record){
      if(!state.auth||!record||record.source_kind!=='hdrezka'||
        !Number.isSafeInteger(record.revision)||record.revision<1||
        record.watched_state!=='in_progress'||record.media_key!==key)return null;
      var local=getEpisodeState(key,record.episode_key);
      if(local&&(local.state==='reset'||local.state==='completed'))return null;
      var v=validate({schema:1,kind:'progress',media_key:key,episode_key:record.episode_key,
        source_recipe:record.source_recipe,position_seconds:record.position_seconds,
        duration_seconds:record.duration_seconds,external:false});
      if(!v.ok)return null;
      var r=v.event.source_recipe,sk=['hdrezka',r.film_id,r.season_id,r.episode_id,r.translator_id].join(':');
      if(sk!==record.source_key)return null;
      // An authenticated account's saved tuple is a READ candidate only.
      // Provider rechecks the exact page/episode/voice; this never grants writer approval.
      return Object.assign({},v.event,{source_key:sk,watched_state:'in_progress',revision:record.revision});
    }
    function report(){
      var c={}, k;for(k in counts)if(Object.prototype.hasOwnProperty.call(counts,k))c[k]=counts[k];
      var copy=null;if(last){copy={};for(k in last)if(Object.prototype.hasOwnProperty.call(last,k))copy[k]=last[k];}
      return {schema:1,mode:pilotEnabled()&&enabled()?'PILOT':enabled()?'SHADOW':'LEGACY',counts:c,last:copy,preview:preview?Object.assign({},preview):null};
    }
    return {api:{version:1,prepare:prepare,report:report,reserveNative:reserveNative,claimNative:claimNative},drain:drain,activeCloud:activeCloud,setPilot:setPilot,pilotEnabled:pilotEnabled,restoreApproval:restoreApproval,approveLast:approveLast,resumeRecord:resumeRecord,preflightPair:preflightPair,preflightSingle:function(e){return pilotCore.preflight(e,state.deviceId,state.revision).ok;},ack:ack,checkpointNative:checkpointNative,clear:clear,create:create,
      start:start,time:time,close:close,marked:marked,blocked:function(){return blocked;}};
  })();

  function snapshotState() {
    return { schema: 1, userId: state.userId, auth: state.auth, deviceId: state.deviceId,
      seq: state.seq, revision: state.revision, snapshot: state.snapshot,
      outbox: state.outbox.slice(), hdrezkaQuarantine:hdrezkaQuarantine.slice(), pilotBinding:pilotBinding,pilotApproval:pilotApproval, lastTorrent: state.lastTorrent, lastPlayback:state.lastPlayback };
  }
  function fallbackLoad(cb) {
    storageMode = 'localstorage';
    try { cb(JSON.parse(win.localStorage.getItem(STORE_KEY) || 'null')); }
    catch (e) { cb(null); }
  }
  function loadState(cb) {
    if (!win.indexedDB) return fallbackLoad(cb);
    try {
      var request = win.indexedDB.open('lampa_sync_pro_v1', 1);
      request.onupgradeneeded = function () {
        var database = request.result;
        if (!database.objectStoreNames.contains('kv')) database.createObjectStore('kv');
      };
      request.onerror = function () { fallbackLoad(cb); };
      request.onsuccess = function () {
        db = request.result;
        try {
          var transaction = db.transaction(['kv'], 'readonly');
          var read = transaction.objectStore('kv').get('state');
          read.onsuccess = function () { cb(read.result || null); };
          read.onerror = function () { db = null; fallbackLoad(cb); };
        } catch (e) { db = null; fallbackLoad(cb); }
      };
    } catch (e) { fallbackLoad(cb); }
  }
  function save() {
    if (!loaded || STOPPED) return;
    var value = snapshotState();
    if (db) {
      try { db.transaction(['kv'], 'readwrite').objectStore('kv').put(value, 'state'); return; }
      catch (e) { storageMode = 'localstorage'; db = null; }
    }
    try { win.localStorage.setItem(STORE_KEY, JSON.stringify(value)); }
    catch (e) { note('Не удалось сохранить локальный кэш'); }
  }
  function sanitizeSaved(s) {
    if (!s || s.schema !== 1) return;
    state.userId = validUUID(s.userId) ? s.userId : '';
    state.auth = s.auth && s.auth.refresh_token && s.auth.access_token ? s.auth : null;
    state.deviceId = validUUID(s.deviceId) ? s.deviceId : '';
    state.seq = Math.max(0, Math.floor(number(s.seq)));
    state.revision = Math.max(0, Math.floor(number(s.revision)));
    state.snapshot = s.snapshot && s.snapshot.status === 'ok' ? s.snapshot : null;
    var record = s.lastTorrent;
    if (record && validUUID(record.session_id) &&
        /^tmdb:(tv|movie):\d{1,12}$|^imdb:tt\d{1,12}$|^kinopoisk:\d{1,12}$/.test(str(record.media_key)) &&
        /^(movie|s\d{1,3}:e\d{1,4})$/.test(str(record.episode_key)) &&
        record.recipe && /^[A-F0-9]{40}$|^[A-Z2-7]{32}$/.test(str(record.recipe.infohash)) &&
        number(record.updated_at)>Date.now()-6*60*60*1000) {
      state.lastTorrent = record;
    }
    var last=s.lastPlayback;
    if(last && validUUID(last.session_id) &&
      /^(tmdb:(tv|movie):\d{1,12}|imdb:tt\d{1,12}|kinopoisk:\d{1,12})$/.test(str(last.media_key)) &&
      /^s\d{1,3}:e[1-9]\d{0,3}$/.test(str(last.episode_key)) &&
      number(last.at)>Date.now()-30*86400000 &&
      number(last.at)<=Date.now()+60000 &&
      (last.source_kind==='torrent'||last.source_kind==='lampac')) {
      state.lastPlayback={media_key:last.media_key,episode_key:last.episode_key,
        session_id:last.session_id,source_kind:last.source_kind,at:number(last.at),
        external:last.external===true,tracked:last.tracked===true};
    }
    state.outbox = Array.isArray(s.outbox) ? s.outbox.filter(function (e) {
      return e && e.schema === 1 && validUUID(e.event_id) && validUUID(e.device_id);
    }) : [];
    // Never truncate a durable HDRezka chain when restoring older mixed queues.
    if(!hasPendingHdrezka())state.outbox=state.outbox.slice(-750);
    hdrezkaQuarantine=Array.isArray(s.hdrezkaQuarantine)?s.hdrezkaQuarantine.slice():[];
    if(state.auth&&state.userId&&s.pilotBinding&&s.pilotBinding.owner===state.userId&&
      s.pilotBinding.device===state.deviceId&&s.pilotBinding.backupWaived===true)
      pilotBinding={owner:state.userId,device:state.deviceId,backupWaived:true};
    var ap=s.pilotApproval;
    if(state.auth&&ap&&ap.schema===1&&ap.evidence==='operator_checked'&&ap.owner===state.userId&&
      ap.device===state.deviceId&&/^tmdb:(tv|movie):[1-9]\d{0,11}$/.test(ap.media_key)&&
      /^(movie|s\d{1,3}:e[1-9]\d{0,3})$/.test(ap.episode_key)&&/^[1-9]\d{0,11}$/.test(ap.film_id)&&
      /^(0|[1-9]\d{0,11})$/.test(ap.season_id)&&/^(0|[1-9]\d{0,11})$/.test(ap.episode_id))
      pilotApproval={schema:1,evidence:'operator_checked',owner:state.userId,device:state.deviceId,
        media_key:ap.media_key,episode_key:ap.episode_key,film_id:ap.film_id,season_id:ap.season_id,episode_id:ap.episode_id};
    state.outbox.forEach(function(e) {
      var seq=Number(e.device_seq);
      if(isSafeSeq(seq) && seq>state.seq)state.seq=seq;
    });
    if (!state.auth || !state.userId) { state.auth = null; state.userId = ''; state.outbox = []; state.snapshot = null; state.revision = 0; state.lastTorrent=null; state.lastPlayback=null; }
  }
  function request(method, path, payload, token, done) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    function finish(err, data) {
      if (finished || STOPPED) return;
      finished = true;
      done(err, data);
    }
    try {
      xhr.open(method, BASE + path, true);
      xhr.timeout = 14000;
      xhr.setRequestHeader('apikey', KEY);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Accept', 'application/json');
      if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.onload = function () {
        var parsed = null;
        try { parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null; }
        catch (ignore) {}
        if (xhr.status >= 200 && xhr.status < 300) return finish(null, parsed);
        var err = new Error('HTTP ' + xhr.status);
        err.status = xhr.status;
        err.code = parsed && (parsed.code || parsed.error_code || parsed.error) || 'request_failed';
        err.serverMessage = str(parsed && parsed.message).slice(0,120);
        finish(err);
      };
      xhr.onerror = function () { finish(new Error('network_error')); };
      xhr.ontimeout = function () { finish(new Error('timeout')); };
      xhr.send(payload === undefined ? null : JSON.stringify(payload));
    } catch (e) { finish(new Error('request_unavailable')); }
  }
  function storeAuth(data) {
    if (!data || !data.access_token || !data.refresh_token || !data.user || !validUUID(data.user.id)) return false;
    var user = str(data.user.id);
    if(state.userId&&state.userId!==user&&(hasPendingHdrezka()||hdrezkaShadow.activeCloud())){note('Сначала синхронизируйте очередь HDRezka');return false;}
    if(state.userId!==user){hdrezkaShadow.clear();hdrezkaQuarantine=[];pilotBinding=null;pilotApproval=null;}
    if (state.userId && state.userId !== user) {
      realtimeStop();
      state.revision = 0;
      state.outbox = [];
      state.snapshot = null;
      state.seq = 0;
      state.deviceId = uuid();
      deviceRegistrationAt=0;
      state.lastTorrent=null;
      state.lastPlayback=null;
      lastTorrent=null;
      clearTorrPoll();
    }
    state.userId = user;
    state.auth = { access_token: data.access_token, refresh_token: data.refresh_token,
      expires_at: Date.now() + Math.max(1,number(data.expires_in))*1000,
      email: str(data.user.email) };
    save();
    if (rtJoined && rtAccount===user) realtimeAuthSchedule();
    return true;
  }
  function token(done) {
    if (!state.auth) return done(new Error('not_signed_in'));
    if (Date.now() + 90000 < number(state.auth.expires_at)) return done(null, state.auth.access_token);
    refreshWaiters.push(done);
    if (refreshing) return;
    refreshing = true;
    request('POST','/auth/v1/token?grant_type=refresh_token',
      { refresh_token: state.auth.refresh_token }, null, function(err,data) {
      refreshing = false;
      if (!err && !storeAuth(data)) err = new Error('invalid_auth_response');
      var callbacks = refreshWaiters.slice();
      refreshWaiters = [];
      callbacks.forEach(function(cb) { cb(err, err ? null : state.auth.access_token); });
    });
  }
  function rpc(name, params, done, retried) {
    token(function (err, jwt) {
      if (err) return done(err);
      request('POST', '/rest/v1/rpc/' + name, params || {}, jwt, function (error, result) {
        if (error && error.status === 401 && !retried && state.auth) {
          state.auth.expires_at = 0;
          return rpc(name, params, done, true);
        }
        done(error, result);
      });
    });
  }
  function detectedPlatform() {
    var nav=win.navigator || {}, ua=str(nav.userAgent);
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && number(nav.maxTouchPoints)>1))
      return 'ipad';
    if (/iPhone|iPod/i.test(ua)) return 'iphone';
    var androidApp=false, tv=false;
    try {
      androidApp=!!(L.Platform && L.Platform.is && L.Platform.is('android'));
      tv=!!(L.Platform && L.Platform.is && L.Platform.is('tv'));
    } catch(ignore) {}
    if (/Android/i.test(ua) || androidApp) {
      if (/Android TV|Google TV|AFT[A-Z0-9]|BRAVIA|SHIELD Android TV|MiTV|TVOS/i.test(ua) || tv)
        return 'android_tv';
      return 'android';
    }
    if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
    if (/Windows/i.test(ua)) return 'windows';
    if (/Linux/i.test(ua)) return 'linux';
    return 'unknown';
  }
  function devicePlayer() {
    var value='';
    try {value=str(L.Storage.get('lsp_device_player','unknown')).toLowerCase();}
    catch(ignore) {}
    return /^(vimu|vlc|iina|native)$/.test(value) ? value : 'unknown';
  }
  function platformLabel(platform) {
    var names={iphone:'iPhone',ipad:'iPad',mac:'Mac',android_tv:'Android TV',
      android:'Android',windows:'Windows',linux:'Linux',unknown:'Не определено'};
    return names[platform] || names.unknown;
  }
  // Identification never changes the playback event schema or CUB history.
  // Only the device itself can automatically report its platform; old IDs remain unknown.
  function registerDevice(force) {
    if (!loaded || STOPPED || !state.auth || !validUUID(state.deviceId)) return;
    if (!force && Date.now()-deviceRegistrationAt<6*3600000) return;
    deviceRegistrationAt=Date.now();
    var owner=state.userId;
    rpc('lsp_register_device',{p_device_id:state.deviceId,
      p_platform:detectedPlatform(),p_player:devicePlayer()},function(err) {
      if (owner!==state.userId)return;
      if (err) {
        deviceRegistrationAt=0;
        if(force)note('Регистрация устройства недоступна: '+str(err.code||err.message).slice(0,40));
      } else if(force)note('Устройство зарегистрировано: '+platformLabel(detectedPlatform()));
    });
  }
  function renameDevice(deviceId,current) {
    if (!state.auth)return note('Сначала войдите в Sync Pro');
    if (!validUUID(deviceId))return note('Некорректный ID устройства');
    if (!L.Input || !L.Input.edit)return note('Ввод имени недоступен');
    L.Input.edit({value:current || '',title:'Название устройства (до 60 символов)',
      free:true,nosave:true},function(value) {
      var v=str(value);
      if(v.length>60)return note('Название слишком длинное');
      rpc('lsp_rename_device',{p_device_id:deviceId,p_name:v},function(err) {
        if(err)return note('Не удалось назвать устройство');
        note(v ? 'Устройство названо: '+v : 'Имя устройства очищено');
      });
    });
  }
  function showDevices() {
    if(!state.auth)return note('Сначала войдите в Sync Pro');
    if(!L.Select || !L.Select.show)return note('Список устройств недоступен');
    token(function(err,jwt) {
      if(err)return note('Нет доступа к устройствам');
      request('GET','/rest/v1/lsp_devices?select=device_id,platform,device_name,player,last_seen,first_seen&order=last_seen.desc',
        undefined,jwt,function(error,rows) {
          if(error || !Array.isArray(rows))return note('Список устройств не загружен');
          L.Select.show({title:'Устройства Lampa Sync Pro',items:rows.map(function(row) {
            var isMe=row.device_id===state.deviceId;
            var label=row.device_name || platformLabel(row.platform);
            return {title:(isMe?'● ':'')+label+' #'+str(row.device_id).slice(0,8)+
              ' · '+str(row.player||'unknown')+
              (row.platform==='unknown'?' · не определено':''),
              device_id:row.device_id,device_name:row.device_name||''};
          }),onSelect:function(item){renameDevice(item.device_id,item.device_name);}});
        });
    });
  }
  function selectAccount(data) {
    if (!storeAuth(data)) { note('Ошибка данных авторизации'); return; }
    retryAfter = 0;
    registerDevice();
    realtimeStart();
    sync(true);
  }
  function prompt(title, next) {
    if (!L.Input || !L.Input.edit) return note('Не поддерживается ввод на этом устройстве');
    L.Input.edit({ value: '', title: title, free: true, nosave: true }, function (value) {
      var v = str(value);
      if (v) next(v);
    });
  }
  function login(register) {
    prompt('Email Lampa Sync Pro',function(email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        return note('Некорректный email');
      }
      prompt('Пароль Lampa Sync Pro',function(password) {
        if (password.length < 6) return note('Пароль слишком короткий');
        var path = register ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
        request('POST',path,{email:email,password:password},null,function(err,data) {
          password = ''; // Password is never written to storage.
          if (err) return note('Авторизация не выполнена (' + str(err.code).slice(0,55) + ')');
          if (!data || !data.access_token) return note('Проверьте почту и подтвердите регистрацию');
          selectAccount(data);
          note('Аккаунт подключён');
        });
      });
    });
  }
  function logout() {
    if(hasPendingHdrezka()||hdrezkaShadow.activeCloud()){note('Сначала завершите просмотр и синхронизируйте очередь HDRezka');return;}
    hdrezkaShadow.clear();hdrezkaQuarantine=[];pilotBinding=null;pilotApproval=null;
    finishResumeLoading();
    realtimeStop();
    stopOnlineResume();
    cancelTorrentResume();
    abandonTorrentPrefetch();
    resumeFilesCache=null;
    cancelTorrentFocus();
    clearTorrPoll();
    lastTorrent=null;
    var oldJwt = state.auth && state.auth.access_token;
    state.auth = null;
    state.userId = '';
    state.outbox = [];
    state.snapshot = null;
    state.lastTorrent=null;
    state.lastPlayback=null;
    state.revision = 0;
    state.seq = 0;
    state.deviceId = uuid();
    deviceRegistrationAt = 0;
    save();
    currentFull = null;
    if (oldJwt) request('POST','/auth/v1/logout',{},oldJwt,function () {});
    note('Выход выполнен, локальный кэш очищен');
  }
  function mediaKey(card) {
    if (!card || typeof card !== 'object') return '';
    var kind = str(card.media_type || card.type).toLowerCase();
    var tv = kind === 'tv' || kind === 'series' || !!card.number_of_seasons || !!card.first_air_date ||
      (!!card.name && !card.title && !card.release_date);
    var id = str(card.tmdb_id || card.id);
    var source = str(card.source).toLowerCase();
    if (/^\d{1,12}$/.test(id) && (!source || source === 'tmdb' || source === 'themoviedb'))
      return 'tmdb:' + (tv ? 'tv' : 'movie') + ':' + id;
    var imdb = str(card.imdb_id);
    if (/^tt\d{1,12}$/.test(imdb)) return 'imdb:' + imdb;
    var kp = str(card.kinopoisk_id);
    if (/^\d{1,12}$/.test(kp)) return 'kinopoisk:' + kp;
    return '';
  }
  function parseEpisode(data) {
    var s = Math.floor(number(data && (data.season || data.__num_season)));
    var e = Math.floor(number(data && (data.episode || data.__num_episode)));
    if (s >= 0 && e > 0) return 's' + s + ':e' + e;
    var path = str(data && (data.path || data.path_human || data.file_path));
    var match = path.match(/\b[Ss](\d{1,3})[ ._\-]*[Ee](\d{1,4})\b/) ||
      path.match(/\b(\d{1,3})x(\d{1,4})\b/i);
    return match ? 's' + Number(match[1]) + ':e' + Number(match[2]) : '';
  }
  function sourceFrom(data, fallback) {
    var a = data || {}, b = fallback || {};
    var ownHash = str(a.torrent_hash || a.infohash).toUpperCase();
    var fallbackHash = str(b.torrent_hash || b.infohash).toUpperCase();
    if (ownHash && fallbackHash && ownHash!==fallbackHash) return null;
    var hash = ownHash || fallbackHash;
    var index = a.file_index != null ? a.file_index : (a.id != null ? a.id :
      (b.file_index != null ? b.file_index : b.id));
    var path = str(a.file_path || a.path || b.file_path || b.path);
    var title = str(a.torrent_title || a.path_human || b.torrent_title || b.path_human);
    var idx = Number(index);
    if (!/^([A-F0-9]{40}|[A-Z2-7]{32})$/.test(hash) || !isFinite(idx) ||
      idx < 0 || idx > 100000 || Math.floor(idx) !== idx ||
      path.length < 1 || path.length > 600 ||
      /^(?:https?:|magnet:)/i.test(path)) return null;
    return { infohash: hash, file_index: idx, file_path: path,
      torrent_title: title.slice(0,300) };
  }
  function getCard(data) {
    var d = data || {};
    if (d.card) return d.card;
    if (d.movie) return d.movie;
    if (d.isonline!==true && staged && staged.card && Date.now()-staged.at<100000) return staged.card;
    if (L.Activity && typeof L.Activity.active==='function') {
      var current=L.Activity.active() || {};
      if (current.movie || current.card) return current.movie || current.card;
    }
    if (staged && staged.card && Date.now()-staged.at<100000) return staged.card;
    return null;
  }
  function nativeOnlineRecipe(data,card) {
    if(!data || !card || !L.Storage)return null;
    var meta=data.lampac_resume || {};
    var inherited=meta.recipe || meta;
    var supplied=inherited.mode==='online' && inherited.online ? inherited.online : null;
    if(!supplied && data.isonline!==true)return null;
    supplied=supplied || {};
    var balancer=str(supplied.balanser);
    if(!balancer) {
      try{balancer=str(typeof L.Storage.field==='function' ?
        L.Storage.field('active_balanser'):L.Storage.get('active_balanser',''));}
      catch(ignore){return null;}
    }
    if(!/^[A-Za-z0-9_.-]{1,64}$/.test(balancer))return null;
    var choices={};
    try{choices=L.Storage.get('online_choice_'+balancer,{}) || {};}catch(ignore){}
    if(typeof choices==='string'){try{choices=JSON.parse(choices);}catch(ignore){choices={};}}
    var choice=choices[card.id] || {}, id=str(supplied.voice_id || data.voice_id || choice.voice_id);
    if(!/^[A-Za-z0-9_.:-]{0,100}$/.test(id))id='';
    var season=supplied.season_index!=null?supplied.season_index:choice.season;
    var voice=supplied.voice_index!=null?supplied.voice_index:choice.voice;
    return {balanser:balancer,voice_id:id,
      voice_name:str(supplied.voice_name || data.voice_name || choice.voice_name).slice(0,100),
      season_index:Math.max(0,Math.min(1000,Math.floor(number(season)))),
      voice_index:Math.max(0,Math.min(1000,Math.floor(number(voice))))};
  }
  function makeContext(data) {
    var d = data || {};
    var fallback = staged && Date.now() - staged.at < 100000 ? staged.file : null;
    var card = getCard(d) || (fallback && fallback.card);
    var torrent=d.isonline===true ? null : sourceFrom(d,fallback);
    var online=torrent ? null : nativeOnlineRecipe(d,card);
    var src=torrent || online;
    var media = mediaKey(card);
    if (!src || !media) return null;
    var episode = /^tmdb:movie:/.test(media) || (!!card && card.release_date && !card.first_air_date &&
      !card.number_of_seasons) ? 'movie' : (parseEpisode(d) || parseEpisode(fallback));
    if (!episode) return null;
    return {card:card,media_key:media,episode_key:episode,recipe:src,
      source_kind:torrent?'torrent':'lampac',
      timeline_hash: str(d.timeline_hash || d.timeline && d.timeline.hash ||
        fallback && (fallback.timeline_hash || fallback.timeline && fallback.timeline.hash)),
      session_id: uuid(), position: 0, duration: 0, lastSent: 0, confirmed: false,
      completed: false, external: false };
  }
  function newEvent(ctx, kind) {
    if (!state.auth || !ctx || !ctx.session_id || !state.deviceId) return;
    var evt = { schema: 1, event_id: uuid(), device_id: state.deviceId,
      device_seq: ++state.seq, base_revision: state.revision, kind: kind,
      media_key: ctx.media_key, episode_key: ctx.episode_key,
      playback_session_id: ctx.session_id, source_kind: ctx.source_kind || 'torrent',
      source_recipe: ctx.recipe, position_seconds: Math.round(ctx.position),
      duration_seconds: Math.round(ctx.duration) };
    if (!evt.event_id) return;
    state.outbox.push(evt);
    if (state.outbox.length > 700 && !hasPendingHdrezka()) {
      for (var i=0;i<state.outbox.length-600;i++) {
        if (state.outbox[i].kind==='progress') { state.outbox.splice(i,1); break; }
      }
    }
    save();
    scheduleSync();
  }
  function checkpoint(ctx, kind, force) {
    if (!ctx || !ctx.confirmed || !state.auth) return;
    var now = Date.now();
    if (!force && now - ctx.lastSent < 20000) return;
    if (ctx.completed && kind !== 'completed') return;
    ctx.lastSent = now;
    if (!ctx.completed && ctx.duration >= 60 && ctx.position / ctx.duration >= 0.9) {
      ctx.completed = true;
      kind = 'completed';
    }
    newEvent(ctx,kind);
  }
  function updateProgress(e) {
    if (!active || !active.confirmed || active.external || !e ||
        (e.current==null && e.time==null)) return;
    var p = number(e.current != null ? e.current : e.time);
    var dur = number(e.duration);
    if (p < 0 || p > 86400 || dur < 0 || dur > 86400) return;
    if (dur) active.duration = Math.round(dur);
    active.position = Math.max(0,Math.round(p));
    if (active.position>0) {active.hasPlayerProgress=true;rememberTrackedPlayback(active);}
    checkpoint(active,'progress',false);
  }
  function subscribe(listener,kind,handler) {
    if (listener && typeof listener.follow==='function') {
      listener.follow(kind,handler);
      subscriptions.push({listener:listener,kind:kind,handler:handler});
    }
  }
  function isNextEpisode(previous,current) {
    if(!previous || !current || previous.media_key!==current.media_key)return false;
    var a=str(previous.episode_key).match(/^s(\d{1,3}):e(\d{1,4})$/);
    var b=str(current.episode_key).match(/^s(\d{1,3}):e(\d{1,4})$/);
    // Avoid guessing transitions between seasons without episode counts.
    return !!a && !!b && Number(a[1])===Number(b[1]) &&
      Number(b[2])===Number(a[2])+1;
  }
  function autoMarkPrevious(ctx) {
    if(!ctx || !ctx.confirmed || !state.auth || !option('auto_next_complete',true))
      return false;
    var previous=state.lastPlayback, candidate=null;
    if(previous && isNextEpisode(previous,ctx)) {
      // Do not infer completion from a stale app session or a native player.
      // The last confirmed external start must be within 30 days.
      if(!previous.external || previous.tracked ||
        number(previous.at)<Date.now()-30*86400000 ||
        number(previous.at)>Date.now()+60000)return false;
      candidate=previous;
    } else {
      // Another device may have played it. A cloud resume pointer proves a
      // committed start; strict zero timecodes identify an untracked stream.
      var remote=findCachedResume(ctx.media_key);
      if(remote && isNextEpisode(remote,ctx) &&
        (remote.source_kind==='torrent'||remote.source_kind==='lampac') &&
        remote.watched_state==='in_progress' &&
        number(remote.position_seconds)===0 && number(remote.duration_seconds)===0)
        candidate=remote;
    }
    if(!candidate)return false;
    var previousState=getEpisodeState(candidate.media_key,candidate.episode_key);
    if(previousState && (previousState.state==='reset' ||
      previousState.state==='completed'))return false;
    return markEpisode(candidate.media_key,candidate.episode_key,true,'inferred');
  }
  function rememberPlayback(ctx) {
    if(!ctx || !ctx.confirmed || !ctx.session_id)return;
    state.lastPlayback=/^s\d{1,3}:e[1-9]\d{0,3}$/.test(ctx.episode_key) ?
      {media_key:ctx.media_key,episode_key:ctx.episode_key,
        session_id:ctx.session_id,source_kind:ctx.source_kind,at:Date.now(),
        external:ctx.external===true,tracked:ctx.position>0} : null;
    save();
  }
  function rememberTrackedPlayback(ctx) {
    var record=state.lastPlayback;
    if(!ctx || !record || record.session_id!==ctx.session_id ||
      record.tracked || ctx.position<=0)return;
    record.tracked=true;
    save();
  }
  function startCapture(data, external) {
    if (!state.auth || !option('capture',true)) return;
    if (!active || !active.session_id) active = makeContext(data);
    if (!active || !active.session_id || active.confirmed) return;
    var d = data || {};
    if (active.source_kind==='torrent' && d.url && staged && staged.file && staged.file.url &&
        d.url !== staged.file.url &&
        str(d.url).toUpperCase().indexOf(active.recipe.infohash) < 0 &&
        Date.now()-staged.at<100000) {
      active = null;
      return;
    }
    active.confirmed = true;
    active.external = external;
    active.owner = state.userId;
    if(active.source_kind==='torrent') {
      lastTorrent=active;
      rememberLastTorrent(active);
    }
    if (d.timeline && number(d.timeline.time) >= 0) active.position = Math.round(number(d.timeline.time));
    if (d.timeline && number(d.timeline.duration) > 0) active.duration = Math.round(number(d.timeline.duration));
    autoMarkPrevious(active);
    rememberPlayback(active);
    newEvent(active,'started');
    if(active.source_kind==='torrent')startTorrPoll(active);
  }

  function clearTorrPoll() {
    if (torrPoll) { clearInterval(torrPoll); torrPoll=null; }
  }
  function rememberLastTorrent(ctx) {
    if (!ctx || !ctx.session_id || !ctx.recipe) return;
    state.lastTorrent = {
      media_key:ctx.media_key,episode_key:ctx.episode_key,recipe:ctx.recipe,
      session_id:ctx.session_id,updated_at:Date.now(),
      position:Math.round(ctx.position||0),duration:Math.round(ctx.duration||0)
    };
    save();
  }
  function restoreLastTorrent() {
    var data=state.lastTorrent;
    if (!data || !state.auth || !state.userId) return;
    if (!data.recipe || !data.recipe.infohash) return;
    lastTorrent={media_key:data.media_key,episode_key:data.episode_key,
      recipe:data.recipe,session_id:data.session_id,
      confirmed:true,external:true,owner:state.userId,
      position:Math.max(0,number(data.position)),
      duration:Math.max(0,number(data.duration)),lastSent:0,completed:false};
  }
  function trackTimecodeEnabled() {
    if (!L.Storage) return false;
    try {
      var val=typeof L.Storage.field==='function' ?
        L.Storage.field('torrserver_tracktimecode') :
        L.Storage.get('torrserver_tracktimecode',false);
      return val===true || val==='true';
    } catch(e){ return false; }
  }
  function viewedRequest(hash,callback) {
    if (!trackTimecodeEnabled())
      return callback(new Error('Включите TrackTimecode в Lampa'));
    if (!L.Torserver) return callback(new Error('TorrServer недоступен'));
    var responded=false,timeout=setTimeout(function(){
      deliver(new Error('Нет ответа /viewed'));
    },6500);
    function deliver(error,response) {
      if (responded || STOPPED) return;
      responded=true;
      clearTimeout(timeout);
      if (error) return callback(error);
      var list=response;
      if (typeof list==='string') {
        try { list=JSON.parse(list); } catch (e) { list=null; }
      }
      if (!Array.isArray(list)) return callback(new Error('Неверный ответ /viewed'));
      callback(null,list);
    }
    try {
      if (typeof L.Torserver.viewed==='function') {
        L.Torserver.viewed(hash,function(items){deliver(null,items);},function(){deliver(new Error('Ошибка /viewed'));});
      } else if (typeof L.Reguest==='function' && typeof L.Torserver.url==='function') {
        var request=new L.Reguest();
        if (typeof request.timeout==='function') request.timeout(6000);
        request.silent(L.Torserver.url()+'/viewed',function(items){deliver(null,items);},
          function(){deliver(new Error('Ошибка /viewed'));},
          JSON.stringify({action:'list',hash:hash}));
      } else {
        deliver(new Error('Нет API /viewed'));
      }
    } catch(e) { deliver(new Error('Не удалось запросить /viewed')); }
  }
  function knownCloudPosition(ctx) {
    var records=state.snapshot && state.snapshot.source_progress || [];
    var key='torrent:'+str(ctx.recipe.infohash).toUpperCase()+':'+String(ctx.recipe.file_index);
    var pos=0;
    for (var i=0;i<records.length;i++){
      var row=records[i];
      if (row.media_key===ctx.media_key && row.episode_key===ctx.episode_key &&
        row.source_key===key && !row.deleted) {
        pos=Math.max(0,number(row.position_seconds));
        if (!ctx.duration && number(row.duration_seconds)>0)
          ctx.duration=Math.round(number(row.duration_seconds));
        break;
      }
    }
    return pos;
  }
  function captureTorrViewed(ctx,kind,manual,done) {
    done=typeof done==='function' ? done : function() {};
    if (!ctx || !ctx.confirmed || !state.auth || !option('capture',true))
      return done(new Error('Просмотр не активен'));
    if (ctx.owner!==state.userId || (active && active!==ctx))
      return done(new Error('Изменился сеанс просмотра'));
    if (!ctx.recipe || !/^([0-9A-F]{40}|[A-Z2-7]{32})$/.test(str(ctx.recipe.infohash).toUpperCase()) ||
        !isFinite(Number(ctx.recipe.file_index)) ||
        Number(ctx.recipe.file_index)<1) return done(new Error('Неизвестен файл торрента'));
    if (ctx.viewedPending) return done(new Error('Проверка уже выполняется'));
    ctx.viewedPending=true;
    var owner=state.userId, session=ctx.session_id;
    viewedRequest(ctx.recipe.infohash,function(err,list) {
      ctx.viewedPending=false;
      if (owner!==state.userId || session!==ctx.session_id || (active && active!==ctx))
        return done(new Error('Сеанс завершён'));
      if (err) { torrStatus=err.message;return done(err); }
      var row=null, fileId=Number(ctx.recipe.file_index);
      for (var i=0;i<list.length;i++) {
        var item=list[i];
        if (item && Number(item.file_index)===fileId &&
           str(item.hash).toUpperCase()===str(ctx.recipe.infohash).toUpperCase()) {
          row=item;break;
        }
      }
      var seconds=row && Number(row.timecode);
      if (!isFinite(seconds) || seconds<=0 || seconds>86400) {
        torrStatus='empty';
        return done(null,0);
      }
      seconds=Math.round(seconds);
      var previous=ctx.viewedLastSeen;
      ctx.viewedLastSeen=seconds;
      torrStatus='timecode:'+seconds;
      if (ctx.hasPlayerProgress) return done(null,seconds);
      // Do not interpret an unchanged old TorrServer checkpoint as a newer seek.
      var cloud=knownCloudPosition(ctx);
      var changed=previous!==undefined && previous!==seconds;
      var newlyAvailable=previous===undefined && seconds>cloud &&
        (!ctx.position || seconds>ctx.position);
      if ((changed || newlyAvailable) && seconds!==ctx.viewedLastEmitted) {
        ctx.position=seconds;
        rememberTrackedPlayback(ctx);
        ctx.viewedLastEmitted=seconds;
        checkpoint(ctx,kind==='stopped'?'stopped':'progress',true);
        rememberLastTorrent(ctx);
      }
      done(null,seconds);
    });
  }
  function startTorrPoll(ctx) {
    clearTorrPoll();
    if (!trackTimecodeEnabled() || !ctx || !ctx.confirmed) return;
    setTimeout(function(){
      if (!STOPPED && ctx===active) captureTorrViewed(ctx,'progress',false,function(){});
    },1500);
    torrPoll=setInterval(function(){
      if (!STOPPED && ctx===active) captureTorrViewed(ctx,'progress',false,function(){});
    },15000);
  }
  function installCapture() {
    if (!L.Player || !L.Player.listener) return;
    subscribe(L.Listener,'torrent_file',function(e) {
      if (!e || e.type!=='onenter' || !e.element) return;
      var file = e.element;
      staged = { file: file, card: file.card || e.params && e.params.movie, at: Date.now() };
    });
    subscribe(L.Player.listener,'create',function(e) {
      clearTorrPoll();
      var d=e && e.data || e;
      if(hdrezkaShadow.create(d)){active=null;staged=null;return;}
      active = makeContext(d);
    });
    subscribe(L.Player.listener,'start',function(e) {
      var d=e && e.data || e;
      if(hdrezkaShadow.start(d,false))return;
      startCapture(d,false);
    });
    subscribe(L.Player.listener,'external',function(e) {
      var d=e && e.data || e;
      if(hdrezkaShadow.start(d,true))return;
      startCapture(d,true);
    });
    subscribe(L.Player.listener,'destroy',function() {
      hdrezkaShadow.close();
      var ctx=active;
      clearTorrPoll();
      active=null;
      staged=null;
      if (ctx && ctx.confirmed) {
        if (ctx.source_kind!=='lampac' && ctx.external && !ctx.position) {
          captureTorrViewed(ctx,'stopped',false,function() {});
          // External players may persist their timecode after the stream closes.
          setTimeout(function() {
            if (!STOPPED && state.userId===ctx.owner && !active && lastTorrent===ctx)
              captureTorrViewed(ctx,'stopped',false,function() {});
          },2500);
        } else if (ctx.position>0) checkpoint(ctx,'stopped',true);
      }
    });
    if (L.PlayerVideo && L.PlayerVideo.listener) {
      subscribe(L.PlayerVideo.listener,'timeupdate',function(e){
        if(!hdrezkaShadow.time(e))updateProgress(e);
      });
      subscribe(L.PlayerVideo.listener,'pause',function() { hdrezkaShadow.checkpointNative('paused');checkpoint(active,'paused',true); });
      subscribe(L.PlayerVideo.listener,'ended',function() {
        if (!active || active.external) return;
        if (active.duration) active.position = active.duration;
        rememberTrackedPlayback(active);
        checkpoint(active,'completed',true);
      });
    }
    if (L.Timeline && L.Timeline.listener) {
      subscribe(L.Timeline.listener,'update',function(e) {
        if (!active || !active.confirmed || !e || !e.data) return;
        if (!active.timeline_hash || str(e.data.hash)!==active.timeline_hash) return;
        var road = e.data.road || {};
        if (road.time==null) return;
        var p = number(road.time), dur = number(road.duration);
        if (p<0 || p>86400 || dur<0 || dur>86400) return;
        active.position = Math.round(p);
        if (dur>0) active.duration = Math.round(dur);
        if (active.position>0) {active.hasPlayerProgress=true;rememberTrackedPlayback(active);}
        checkpoint(active,'progress',false);
      });
    }
  }
  function scheduleSync() {
    if (sendTimer || STOPPED || !state.auth) return;
    sendTimer = setTimeout(function() { sendTimer=null; sync(false); },1800);
  }
  function applyRemote(snapshot) {
    if (!snapshot || snapshot.status!=='ok') return;
    state.snapshot = snapshot;
    resumeOverrides = {};
    state.revision = Math.max(0,Math.floor(number(snapshot.revision)));
    save();
    if (currentFull) updateFull(currentFull);
    notifyState();
  }
  function rebaseRemainder(startAt,revision,acknowledged,ignored) {
    // Do NOT rebase events from a different media/session or after a stale write:
    // otherwise an offline queue could overwrite newer progress from another device.
    if (ignored) return;
    var sessions = {};
    acknowledged.forEach(function(e) {
      if (e.playback_session_id) {
        sessions[e.media_key + '|' + e.episode_key + '|' + e.playback_session_id] = true;
      }
    });
    state.outbox.forEach(function(e) {
      var key = e.media_key + '|' + e.episode_key + '|' + e.playback_session_id;
      if (e.base_revision === startAt && sessions[key]) e.base_revision = revision;
    });
  }

  // Only server-confirmed event IDs may be removed from a stranded queue.
  // Repair never creates new event IDs, drops unconfirmed events, changes
  // playback progress or rewrites base_revision (conflict/OCC semantics).
  function isSafeSeq(n) {
    return typeof n==='number' && isFinite(n) &&
      n>=0 && Math.floor(n)===n && n<=9007199254740990;
  }
  function syncFailureDescription(err) {
    var message=str(err && err.serverMessage);
    var failures={
      device_sequence_conflict:'конфликт номеров событий устройства',
      invalid_event_identity:'некорректная последовательность событий',
      invalid_event_schema:'некорректный формат события',
      invalid_media_identity:'некорректный идентификатор фильма или серии',
      invalid_playback_data:'некорректный таймкод воспроизведения',
      invalid_batch:'сервер отклонил пакет событий'
    };
    if(failures[message])return failures[message]+' ('+message+')';
    return str(err && (err.code || err.message) || 'request_failed').slice(0,70);
  }
  function persistRecoveredQueue(done) {
    var finished=false, value=snapshotState();
    recoveryWritePending=true;
    function finish(err) {
      if(finished)return;
      finished=true;
      if(!err)recoveryWritePending=false;
      done(err||null);
    }
    if(db){
      try{
        var transaction=db.transaction(['kv'],'readwrite');
        transaction.oncomplete=function(){finish(null);};
        transaction.onerror=function(){finish(new Error('queue_persistence_failed'));};
        transaction.onabort=function(){finish(new Error('queue_persistence_failed'));};
        transaction.objectStore('kv').put(value,'state');
        return;
      }catch(ignore){finish(new Error('queue_persistence_failed'));return;}
    }
    try{win.localStorage.setItem(STORE_KEY,JSON.stringify(value));finish(null);}
    catch(ignore){finish(new Error('queue_persistence_failed'));}
  }
  function recoverSequenceConflict(owner,done) {
    if(STOPPED || owner!==state.userId)return done(new Error('account_changed'));
    var device=state.deviceId;
    if(!validUUID(device) || !state.auth)return done(new Error('queue_identity_missing'));
    if(state.outbox.some(function(e){return e.device_id!==device || !validUUID(e.event_id);}))
      return done(new Error('queue_device_mismatch'));
    token(function(err,jwt){
      if(STOPPED || owner!==state.userId || device!==state.deviceId)
        return done(new Error('account_changed'));
      if(err)return done(err);
      request('GET','/rest/v1/lsp_devices?select=device_id,last_seq&device_id=eq.'+
        device+'&limit=1',undefined,jwt,function(error,rows){
        if(STOPPED || owner!==state.userId || device!==state.deviceId)
          return done(new Error('account_changed'));
        if(error)return done(error);
        if(!Array.isArray(rows) || rows.length>1)
          return done(new Error('invalid_server_device_state'));
        if(rows.length && (rows[0].device_id!==device ||
          rows[0].last_seq===null || rows[0].last_seq===undefined ||
          rows[0].last_seq==='' || !isSafeSeq(Number(rows[0].last_seq))))
          return done(new Error('invalid_server_device_state'));
        var lastSeq=rows.length?Number(rows[0].last_seq):0;
        // Query accepted IDs in small chunks to fit Safari/WebView URL limits.
        var pending=state.outbox.filter(function(e){return e.device_id===device;});
        var ids=pending.map(function(e){return e.event_id;});
        var accepted={};
        function scan(offset){
          if(STOPPED || owner!==state.userId || device!==state.deviceId)
            return done(new Error('account_changed'));
          if(offset>=ids.length)return commit();
          var chunk=ids.slice(offset,offset+20);
          request('GET','/rest/v1/lsp_sync_events?select=event_id&device_id=eq.'+
            device+'&event_id=in.('+chunk.join(',')+')&limit=20',
            undefined,jwt,function(e,records){
            if(STOPPED || owner!==state.userId || device!==state.deviceId)
              return done(new Error('account_changed'));
            if(e)return done(e);
            if(!Array.isArray(records))
              return done(new Error('invalid_server_event_state'));
            for(var j=0;j<records.length;j++){
              var id=str(records[j] && records[j].event_id);
              if(chunk.indexOf(id)<0)return done(new Error('invalid_server_event_state'));
              accepted[id]=true;
            }
            scan(offset+chunk.length);
          });
        }
        function commit(){
          if(STOPPED || owner!==state.userId || device!==state.deviceId)
            return done(new Error('account_changed'));
          var before=state.outbox.length, next=lastSeq, changed=false;
          var kept=[],overflow=false,badIdentity=false;
          state.outbox.forEach(function(event){
            if(event.device_id!==device || !validUUID(event.event_id)){
              badIdentity=true;return;
            }
            if(accepted[event.event_id]){changed=true;return;}
            // Build new event objects; never mutate or discard an event
            // before validating the entire recovered queue.
            var old=Number(event.device_seq);
            next=Math.max(next+1,isSafeSeq(old)?old:1);
            if(!isSafeSeq(next) || next>9007199254740990){
              overflow=true;return;
            }
            var copy={};
            Object.keys(event).forEach(function(key){copy[key]=event[key];});
            if(old!==next){copy.device_seq=next;changed=true;}
            kept.push(copy);
          });
          if(badIdentity)return done(new Error('queue_device_mismatch'));
          if(overflow)return done(new Error('device_sequence_overflow'));
          if(kept.length!==before)changed=true;
          state.outbox=kept;
          if(state.seq<lastSeq){state.seq=lastSeq;changed=true;}
          if(kept.length && state.seq<next){state.seq=next;changed=true;}
          if(!changed)return done(new Error('sequence_recovery_no_change'));
          // Do not send the repaired queue until IndexedDB commits.
          persistRecoveredQueue(function(saveErr){
            if(saveErr)return done(saveErr);
            done(null,{recovered:kept.length,deduplicated:before-kept.length,
              lastSeq:lastSeq});
          });
        }
        scan(0);
      });
    });
  }

  function readSnapshot(done,owner) {
    rpc('lsp_sync_snapshot',{},function(err,data) {
      if (owner !== state.userId) return done(new Error('account_changed'));
      if (!err && data && data.status==='ok') applyRemote(data);
      done(err,data);
    });
  }
  function hasPendingHdrezka(){
    return state.outbox.some(function(e){return e&&e.source_kind==='hdrezka';});
  }
  function quarantineHdrezka(batch,reason,done,owner,recoveryCount,revisionRetries){
    // Isolate only positively identified HDRezka events at the queue head.
    // Do not retry them after a higher device sequence has been committed.
    if(!batch.length||batch.some(function(e,i){return e!==state.outbox[i]||e.source_kind!=='hdrezka';})||
      hdrezkaQuarantine.length+batch.length>100)return done(new Error('hdrezka_quarantine_full'));
    hdrezkaQuarantine=hdrezkaQuarantine.concat(batch.map(function(e){return {event:e,reason:reason};}));
    state.outbox.splice(0,batch.length);
    persistRecoveredQueue(function(err){
      if(err)return done(err);
      flushQueue(done,owner,recoveryCount,revisionRetries);
    });
  }
  function flushQueue(done,owner,recoveryCount,revisionRetries) {
    if (STOPPED || owner !== state.userId) return done(new Error('account_changed'));
    if (recoveryWritePending) return persistRecoveredQueue(function(err){
      if(err)return done(err);
      flushQueue(done,owner,recoveryCount,revisionRetries);
    });
    if (!state.outbox.length) return done(null);
    var batch = state.outbox.slice(0,50);
    var hdIndex=batch.findIndex(function(e){return e.source_kind==='hdrezka';});
    var hdBatch=hdIndex===0;
    if(hdIndex>0)batch=batch.slice(0,hdIndex);
    if(hdBatch){
      // A paired start/checkpoint must stay together, never share a legacy batch.
      if(!HDREZKA_PILOT_WRITE_ENABLED)return done(new Error('hdrezka_writer_locked'));
      batch=state.outbox.slice(0,2);
      if(batch.length===2&&(batch[1].source_kind!=='hdrezka'||
        batch[1].playback_session_id!==batch[0].playback_session_id))batch=batch.slice(0,1);
      if(batch[0].kind!=='started'){
        batch=batch.slice(0,1);
        if(hdrezkaQuarantine.some(function(q){return q.event&&q.event.playback_session_id===batch[0].playback_session_id;}))
          return quarantineHdrezka(batch,'rejected_hdrezka_session',done,owner,recoveryCount,revisionRetries);
        if(['progress','paused','stopped','completed'].indexOf(batch[0].kind)<0||
          !hdrezkaShadow.preflightSingle(batch[0]))
          return quarantineHdrezka(batch,'invalid_hdrezka_checkpoint',done,owner,recoveryCount,revisionRetries);
      }else if(!hdrezkaShadow.preflightPair(batch))
        return quarantineHdrezka(batch,'invalid_hdrezka_pair',done,owner,recoveryCount,revisionRetries);
      // Persist the IDs before the first network attempt; retry the same IDs.
      if(!recoveryWritePending){
        return persistRecoveredQueue(function(err){
          if(err)return done(err);
          sendBatch();
        });
      }
    }
    sendBatch();
    function sendBatch(){
    if(STOPPED||owner!==state.userId)return done(new Error('account_changed'));
    var base = state.revision;
    rpc('lsp_sync_push',{p_events:batch,p_expected_revision:base},function(err,data) {
      if (owner !== state.userId) return done(new Error('account_changed'));
      if (err && err.code==='P0001' &&
          err.serverMessage==='device_sequence_conflict' &&
          (recoveryCount||0)<2) {
        return recoverSequenceConflict(owner,function(recoverErr,info){
          if(recoverErr)return done(recoverErr);
          if(info && info.deduplicated)
            note('Подтверждено в облаке: '+info.deduplicated+
              '; восстановлена очередь: '+info.recovered);
          flushQueue(done,owner,(recoveryCount||0)+1,revisionRetries||0);
        });
      }
      if(hdBatch&&err&&err.code==='P0001'&&
        ['invalid_event_schema','invalid_media_identity','invalid_playback_data',
         'invalid_hdrezka_recipe','unexpected_hdrezka_fields','unsupported_source'].indexOf(err.serverMessage)>=0)
        return quarantineHdrezka(batch,err.serverMessage,done,owner,recoveryCount,revisionRetries);
      if (err) return done(err);
      if (!data) return done(new Error('empty_push_response'));
      if (data.status==='conflict') {
        if ((revisionRetries||0)>=3) return done(new Error('revision_conflict_retry_limit'));
        state.revision = Math.max(0,Math.floor(number(data.revision)));
        save();
        return flushQueue(done,owner,recoveryCount||0,(revisionRetries||0)+1);
        // Deliberately preserve each event's original base_revision.
      }
      if (data.status!=='ok') return done(new Error('unexpected_push_response'));
      if(hdBatch&&(!Number.isSafeInteger(data.revision)||data.revision<base||
        ![data.accepted,data.duplicates,data.ignored].every(function(n){return Number.isSafeInteger(n)&&n>=0;})||
        data.accepted+data.duplicates+data.ignored!==batch.length))
        return done(new Error('hdrezka_invalid_ack'));
      if (number(data.ignored)>0) note('Часть устаревших изменений пропущена: ' + data.ignored);
      if(batch.some(function(e,i){return state.outbox[i]!==e;}))return done(new Error('queue_prefix_changed'));
      if(hdBatch)hdrezkaShadow.ack(batch,data);
      state.outbox.splice(0,batch.length);
      state.revision = Math.max(0,Math.floor(number(data.revision)));
      if(hdBatch){
        // Rebase only positively accepted, same-session successors. Never
        // advance a stale checkpoint after a duplicate/ignored response.
        if(data.accepted===batch.length&&!data.duplicates&&!data.ignored){
          var previous=batch[batch.length-1];
          state.outbox.forEach(function(e){
            if(e.source_kind==='hdrezka'&&e.playback_session_id===previous.playback_session_id&&
              e.base_revision===previous.base_revision)e.base_revision=state.revision;
          });
        }
      }else rebaseRemainder(base,state.revision,batch,number(data.ignored));
      save();
      flushQueue(done,owner,recoveryCount||0,0);
    });
    }
  }
  function sync(userInitiated, skipTorrRead) {
    if (STOPPED || !loaded || !state.auth) {
      if (userInitiated) note('Сначала войдите в аккаунт');
      return;
    }
    if (networkBusy) {
      if (userInitiated) note('Синхронизация уже выполняется');
      return;
    }
    if (!userInitiated && Date.now()<retryAfter) return;
    if (userInitiated && !skipTorrRead && lastTorrent &&
        state.userId===lastTorrent.owner) {
      return captureTorrViewed(lastTorrent,'progress',true,function() {
        sync(true,true);
      });
    }
    networkBusy = true;
    var owner = state.userId;
    readSnapshot(function(error) {
      if (error) return finish(error);
      flushQueue(function(err) {
        if (err) return finish(err);
        readSnapshot(function(last) { finish(last); },owner);
      },owner);
    },owner);
    function finish(err) {
      networkBusy = false;
      if (err) {
        retryAfter = Date.now()+45000;
        if (userInitiated) note('Ошибка синхронизации: '+syncFailureDescription(err));
      } else {
        retryAfter = 0;
        lastSuccessfulSync = Date.now();
        if (userInitiated) note('Синхронизировано. Ревизия ' + state.revision);
      }
      if (rtJoinCatchup && rtJoined && !STOPPED && !err) {
        rtJoinCatchup=false;
        return sync(false);
      }
      rtJoinCatchup=false;
      realtimeDrain();
      if (!err && state.outbox.length && !STOPPED) scheduleSync();
    }
  }
  function realtimeAllowed() {
    return !STOPPED && loaded && !!state.auth && validUUID(state.userId) &&
      !(win.document && win.document.visibilityState==='hidden') &&
      (!win.navigator || win.navigator.onLine!==false);
  }
  function realtimeClearTimers() {
    if (rtHeartbeat) clearInterval(rtHeartbeat);
    if (rtJoinTimeout) clearTimeout(rtJoinTimeout);
    if (rtReconnect) clearTimeout(rtReconnect);
    if (rtAuthTimer) clearTimeout(rtAuthTimer);
    if (rtPullTimer) clearTimeout(rtPullTimer);
    rtHeartbeat=rtJoinTimeout=rtReconnect=rtAuthTimer=rtPullTimer=null;
  }
  function realtimeStop() {
    realtimeClearTimers();
    var socket=rtSocket;
    rtSocket=null;
    rtAccount='';
    rtTopic='';
    rtJoined=false;
    rtStarting=false;
    rtJoinRef='';
    rtSubscriptions=[];
    rtPingRef='';
    rtPingAt=0;
    rtPendingRevision=0;
    rtJoinCatchup=false;
    rtAttempt=0;
    rtState='disconnected';
    if (socket) {
      try {
        socket.onopen=socket.onmessage=socket.onerror=socket.onclose=null;
        socket.close();
      } catch(ignore){}
    }
  }
  function realtimeRetry() {
    if (!realtimeAllowed() || rtReconnect) return;
    rtAttempt=Math.min(rtAttempt+1,6);
    var wait=Math.min(30000,1000*Math.pow(2,rtAttempt-1));
    rtState='reconnecting';
    rtReconnect=setTimeout(function(){
      rtReconnect=null;
      realtimeStart();
    },wait);
  }
  function realtimeDrop(socket) {
    if (socket && rtSocket!==socket) return;
    if (rtHeartbeat) clearInterval(rtHeartbeat);
    if (rtJoinTimeout) clearTimeout(rtJoinTimeout);
    if (rtAuthTimer) clearTimeout(rtAuthTimer);
    rtHeartbeat=rtJoinTimeout=rtAuthTimer=null;
    rtJoined=false;
    rtStarting=false;
    rtSubscriptions=[];
    rtPingRef='';
    rtPingAt=0;
    var previous=rtSocket;
    rtSocket=null;
    try{
      if(previous){
        previous.onopen=previous.onmessage=previous.onerror=previous.onclose=null;
        previous.close();
      }
    }catch(ignore){}
    if (realtimeAllowed()) realtimeRetry();
    else rtState='paused';
  }
  function realtimeSend(topic,event,payload,joinRef) {
    if (!rtSocket || rtSocket.readyState!==1) return '';
    var ref=String(++rtRef);
    try {
      rtSocket.send(JSON.stringify({
        topic:topic,event:event,payload:payload||{},ref:ref,
        join_ref:event==='phx_join' ? ref : (joinRef===undefined?rtJoinRef:joinRef)
      }));
      return ref;
    }catch(e){return '';}
  }
  function realtimeAuthSchedule() {
    if (rtAuthTimer) clearTimeout(rtAuthTimer);
    rtAuthTimer=null;
    if (!rtJoined || !state.auth || rtAccount!==state.userId) return;
    var delay=Math.max(1000,number(state.auth.expires_at)-Date.now()-65000);
    rtAuthTimer=setTimeout(function(){
      rtAuthTimer=null;
      var account=rtAccount, socket=rtSocket;
      token(function(err,jwt){
        if (!rtJoined || rtSocket!==socket || rtAccount!==account) return;
        if (err || !jwt || !realtimeSend(rtTopic,'access_token',{access_token:jwt}))
          return realtimeDrop(socket);
        realtimeAuthSchedule();
      });
    },delay);
  }
  function realtimeHeartbeatStart(socket) {
    if (rtHeartbeat) clearInterval(rtHeartbeat);
    rtHeartbeat=setInterval(function(){
      if (rtSocket!==socket || !rtJoined) return;
      if (rtPingRef && Date.now()-rtPingAt>45000)
        return realtimeDrop(socket);
      if (!rtPingRef) {
        rtPingRef=realtimeSend('phoenix','heartbeat',{},null);
        rtPingAt=Date.now();
        if (!rtPingRef) realtimeDrop(socket);
      }
    },20000);
  }
  function realtimeDrain() {
    if (!rtPendingRevision || rtPendingRevision<=state.revision) {
      rtPendingRevision=0;
      return;
    }
    if (networkBusy || rtPullTimer || STOPPED || !state.auth) return;
    var wait=Math.max(300,retryAfter-Date.now());
    rtPullTimer=setTimeout(function(){
      rtPullTimer=null;
      if (!rtPendingRevision || rtPendingRevision<=state.revision) {
        rtPendingRevision=0;return;
      }
      if (networkBusy) return;
      rtPendingRevision=0;
      sync(false);
    },wait);
  }
  function realtimeMessage(socket,event) {
    if (!event || rtSocket!==socket || rtAccount!==state.userId) return;
    var msg;
    try {msg=JSON.parse(event.data);}catch(ignore){return;}
    if (!msg || typeof msg!=='object' || Array.isArray(msg)) return;
    if (msg.event==='phx_reply' && msg.topic==='phoenix' && msg.ref===rtPingRef) {
      rtPingRef='';rtPingAt=0;return;
    }
    if (msg.topic!==rtTopic) return;
    if (msg.event==='phx_reply' && msg.ref===rtJoinRef) {
      if (!msg.payload || msg.payload.status!=='ok' ||
          !msg.payload.response || !Array.isArray(msg.payload.response.postgres_changes) ||
          !msg.payload.response.postgres_changes.length) return realtimeDrop(socket);
      rtSubscriptions=msg.payload.response.postgres_changes.map(function(item){return String(item.id);});
      rtJoined=true;
      rtState='connected';
      rtAttempt=0;
      if (rtJoinTimeout) clearTimeout(rtJoinTimeout);
      rtJoinTimeout=null;
      realtimeHeartbeatStart(socket);
      realtimeAuthSchedule();
      // Always fill the HTTP -> subscription gap, even if an older sync is in flight.
      rtJoinCatchup=true;
      if (!networkBusy) {
        rtJoinCatchup=false;
        sync(false);
      }
      return;
    }
    if (msg.event==='phx_error' || msg.event==='phx_close') return realtimeDrop(socket);
    if (msg.event==='system' && msg.payload && msg.payload.extension==='postgres_changes' &&
        msg.payload.status && msg.payload.status!=='ok') return realtimeDrop(socket);
    if (!rtJoined || msg.event!=='postgres_changes') return;
    var payload=msg.payload || {};
    var ids=payload.ids || [];
    if (!Array.isArray(ids) || !ids.some(function(id){
      return rtSubscriptions.indexOf(String(id))>=0;
    })) return;
    var data=payload.data||{},row=data.record||{};
    if (data.schema!=='public' || data.table!=='lsp_sync_heads' ||
        (data.type!=='INSERT' && data.type!=='UPDATE') ||
        str(row.user_id).toLowerCase()!==state.userId.toLowerCase()) return;
    var rev=Number(row.revision);
    if (!isFinite(rev) || rev<0 || Math.floor(rev)!==rev || rev<=state.revision) return;
    rtLastEventAt=Date.now();
    rtPendingRevision=Math.max(rtPendingRevision,rev);
    realtimeDrain();
  }
  function realtimeStart() {
    if (!realtimeAllowed()) {
      if (!win.WebSocket) rtState='unsupported';
      return;
    }
    if (typeof win.WebSocket!=='function') {
      rtState='unsupported';
      return; // Manual sync and foreground REST remain available.
    }
    if (rtSocket || rtStarting || rtReconnect) return;
    rtStarting=true;
    rtState='connecting';
    var account=state.userId;
    token(function(err,jwt){
      if (STOPPED || !realtimeAllowed() || state.userId!==account) {
        rtStarting=false;return;
      }
      if (err || !jwt) {
        rtStarting=false;
        return realtimeRetry();
      }
      var socket;
      try {
        socket=new win.WebSocket(BASE.replace(/^http/,'ws')+
          '/realtime/v1/websocket?apikey='+encodeURIComponent(KEY)+'&vsn=1.0.0');
      } catch(e) {
        rtStarting=false;
        return realtimeRetry();
      }
      rtSocket=socket;
      rtAccount=account;
      rtTopic='realtime:lsp-sync-'+account;
      socket.onopen=function(){
        if (socket!==rtSocket || account!==state.userId) return;
        rtStarting=false;
        rtJoinRef=realtimeSend(rtTopic,'phx_join',{
          config:{private:false,postgres_changes:[{
            event:'*',schema:'public',table:'lsp_sync_heads',
            filter:'user_id=eq.'+account
          }]},
          access_token:jwt
        },null);
        if (!rtJoinRef) return realtimeDrop(socket);
        rtJoinTimeout=setTimeout(function(){
          rtJoinTimeout=null;
          if (rtSocket===socket && !rtJoined) realtimeDrop(socket);
        },12000);
      };
      socket.onmessage=function(event){realtimeMessage(socket,event);};
      socket.onerror=function(){realtimeDrop(socket);};
      socket.onclose=function(){realtimeDrop(socket);};
    });
  }
  function notifyState() {
    stateListeners.slice().forEach(function(listener) {
      try{listener(state.revision);}catch(ignore){}
    });
  }
  function onStateChange(listener) {
    if(typeof listener!=='function')return function(){};
    stateListeners.push(listener);
    return function(){stateListeners=stateListeners.filter(function(x){return x!==listener;});};
  }
  /* EPISODE_VIEW_V1_BEGIN */
function createEpisodeViewV1(){
  function integer(v){return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;}
  function validKey(k,e){
    return /^(tmdb:(tv|movie):[1-9]\d{0,11}|imdb:tt\d{1,12}|kinopoisk:[1-9]\d{0,11})$/.test(k||'')&&
      /^(movie|s(?:0|[1-9]\d{0,2}):e[1-9]\d{0,3})$/.test(e||'')&&
      !(k.indexOf('tmdb:movie:')===0&&e!=='movie')&&!(k.indexOf('tmdb:tv:')===0&&e==='movie');
  }
  function fold(saved,events){
    var r=saved;
    for(var i=0;i<events.length;i++){
      var e=events[i],k=e.kind;
      if(k==='marked_unwatched'||k==='deleted')r={state:'reset',basis:'none',pending:true};
      else if(k==='marked_complete'||k==='completed'){
        var basis=k==='completed'?'playback':e.completion_basis==='inferred'?'inferred':'manual';
        if(r&&r.state==='completed'&&(r.basis==='manual'||basis==='inferred'&&r.basis!=='inferred'))basis=r.basis;
        r={state:'completed',basis:basis,pending:true};
      }else if(['started','progress','paused','stopped'].includes(k)){
        if(!r||r.state!=='completed')r={state:'in_progress',basis:'none',pending:true};
      }
    }
    return r;
  }
  function view(record,rows,sourceKey){
    var state=record&&record.state;
    var status=state==='completed'?(record.basis==='inferred'?'inferred':'done'):state==='in_progress'?'started':state==='reset'?'none':'unknown';
    var best=null,duplicate=false;
    // Positions are source-specific. Never take the maximum percentage or invent
    // a position for a manual/assumed completion. Display only a checked row.
    if(status==='started'&&!(record&&record.pending)){
      for(var i=0;i<rows.length;i++){
        var row=rows[i];
        if(!row||row.deleted||typeof row.source_key!=='string'||!row.source_key||
          (sourceKey&&row.source_key!==sourceKey)||!integer(row.position_seconds)||!integer(row.duration_seconds)||
          row.duration_seconds<=0||row.position_seconds>row.duration_seconds+30||
          !integer(row.updated_revision)||!['torrent','lampac','hdrezka','kinopub'].includes(row.source_kind))continue;
        if(!best||row.updated_revision>best.updated_revision){best=row;duplicate=false;}
        else if(row.updated_revision===best.updated_revision&&row.source_key!==best.source_key)duplicate=true;
      }
    }
    if(duplicate)best=null;
    return {status:status,state:state||'unknown',basis:record&&record.basis||'none',
      known:!!record,pending:!!(record&&record.pending),
      position_seconds:best?Math.min(best.position_seconds,best.duration_seconds):null,
      duration_seconds:best?best.duration_seconds:null,
      percent:status==='done'||status==='inferred'?100:best?Math.min(100,100*best.position_seconds/best.duration_seconds):null,
      source_kind:best?best.source_kind:null,source_key:best?best.source_key:null};
  }
  return Object.freeze({validKey:validKey,fold:fold,view:view});
}
  /* EPISODE_VIEW_V1_END */
  var episodeViewCore=createEpisodeViewV1();
  // Metadata verification is read-only and fenced to the current Sync account.
  // Provider IDs are never silently interpreted as TMDB IDs.
  function episodeTmdb(path,diagnostic,params){
    var owner=state.userId,device=state.deviceId,api=L.Api&&L.Api.sources&&L.Api.sources.tmdb;
    return new Promise(function(resolve,reject){
      function fail(code){if(diagnostic===true)reject(Error(code));else resolve(null);}
      if(STOPPED||!loaded||!state.auth||!owner||!device)return fail('scope_changed');
      if(!api||typeof api.get!=='function')return fail('tmdb_unavailable');
      var settled=false,t=setTimeout(function(){finish(null,'tmdb_timeout');},12000);
      function classify(r){
        var v=Number(r&&r.status),code=Number(r&&r.status_code);
        if(v===429||code===25)return 'tmdb_rate_limited';
        if(v===401||v===403||code===7||code===10||code===14||code===17)return 'tmdb_auth_rejected';
        if(v===0&&r&&typeof r.status!=='undefined')return 'tmdb_network_unavailable';
        if(v>=400||r&&r.success===false)return 'tmdb_http_error';
        return 'tmdb_failed';
      }
      function finish(r,reason){if(settled)return;settled=true;clearTimeout(t);
        if(STOPPED||!state.auth||state.userId!==owner||state.deviceId!==device)return fail('scope_changed');
        if(!r||typeof r!=='object'||Array.isArray(r)||r.success===false||Number(r.status)>=400)return fail(reason||classify(r));
        resolve(r);
      }
      try{api.get(path,params||{},function(r){finish(r);},function(e){finish(null,classify(e));});}catch(ignore){finish(null,'tmdb_failed');}
    });
  }
  async function verifyKinoPubCard(media,imdb){
    var m=typeof media==='string'&&media.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
    function external(x){var v=String(x==null?'':x).replace(/^tt/i,'');return /^\d{1,12}$/.test(v)&&Number(v)>0?String(Number(v)):'';}
    var id=external(imdb);if(!m||!id)return false;
    var row=await episodeTmdb(m[1]+'/'+m[2]+'?append_to_response=external_ids');
    return !!row&&String(row.id)===m[2]&&(!row.media_type||row.media_type===m[1])&&
      !!row.external_ids&&external(row.external_ids.imdb_id)===id;
  }
  async function verifyEpisodeNumbers(media,season,numbers){
    var m=typeof media==='string'&&media.match(/^tmdb:tv:([1-9]\d{0,11})$/);
    if(!m||!Number.isInteger(season)||season<0||season>999||!Array.isArray(numbers)||!numbers.length||numbers.length>1000||
      numbers.some(function(n){return !Number.isInteger(n)||n<1||n>9999;})||new Set(numbers).size!==numbers.length)return false;
    var row=await episodeTmdb('tv/'+m[1]+'/season/'+season);
    if(!row||row.season_number!==season||!Array.isArray(row.episodes)||row.episodes.length!==numbers.length)return false;
    var expected=row.episodes.map(function(e){return e&&e.season_number===season?e.episode_number:null;});
    return new Set(expected).size===expected.length&&expected.every(function(n){return numbers.indexOf(n)>=0;});
  }
  function getEpisodeView(card,episode,sourceKey) {
    if(STOPPED||!loaded||!state.auth)return null;
    var key=typeof card==='string'?card:mediaKey(card),ep=str(episode);
    if(!episodeViewCore.validKey(key,ep)||sourceKey!=null&&(typeof sourceKey!=='string'||sourceKey.length>1000))return null;
    var rows=(state.snapshot&&state.snapshot.source_progress||[]).filter(function(row){return row.media_key===key&&row.episode_key===ep;});
    return episodeViewCore.view(getEpisodeState(key,ep),rows,sourceKey||'');
  }
  function getEpisodeState(card,episode) {
    var key=typeof card==='string'?card:mediaKey(card);
    var ep=str(episode);
    if(!key || !/^(movie|s\d{1,3}:e\d{1,4})$/.test(ep))return null;
    var rows=state.snapshot && state.snapshot.watch_state || [], saved=null;
    for(var j=0;j<rows.length;j++){
      if(rows[j].media_key===key && rows[j].episode_key===ep){
        var row=rows[j];
        saved={state:row.deleted?'reset':row.state,
          basis:row.completion_basis || (row.state==='completed'?'legacy':'none'),
          revision:row.updated_revision};
        break;
      }
    }
    return episodeViewCore.fold(saved,state.outbox.filter(function(e){return e.media_key===key&&e.episode_key===ep;}));
  }
  function markEpisode(card,episode,watched,basis) {
    if(!loaded || !state.auth || !state.deviceId)return false;
    var key=typeof card==='string'?card:mediaKey(card),ep=str(episode);
    if(!/^(tmdb:(tv|movie):\d{1,12}|imdb:tt\d{1,12}|kinopoisk:\d{1,12})$/.test(key) ||
      !/^(movie|s\d{1,3}:e\d{1,4})$/.test(ep) ||
      (ep!=='movie' && Number((ep.match(/:e(\d+)$/)||[])[1])<1))return false;
    var event={schema:1,event_id:uuid(),device_id:state.deviceId,
      device_seq:++state.seq,base_revision:state.revision,
      kind:watched?'marked_complete':'marked_unwatched',
      media_key:key,episode_key:ep};
    if(watched)event.completion_basis=basis==='inferred'?'inferred':'manual';
    if(!event.event_id)return false;
    state.outbox.push(event);save();notifyState();scheduleSync();
    return true;
  }
  function importLegacyHistory() {
    if(!loaded || !state.auth)return note('Сначала войдите в Lampa Sync Pro');
    if(!L.Storage || typeof L.Storage.get!=='function')
      return note('Хранилище Lampa недоступно');
    var history;
    try{history=L.Storage.get('lampac_resume_history_v1',null);}
    catch(ignore){history=null;}
    if(typeof history==='string'){
      try{history=JSON.parse(history);}catch(ignore){history=null;}
    }
    if(!history || Number(history.schema)!==1 || !history.cards ||
      typeof history.cards!=='object' || Array.isArray(history.cards))
      return note('История «Продолжить просмотр» не найдена');
    var count=0, existing={};
    var snap=state.snapshot || {};
    (snap.resume_pointers||[]).forEach(function(x){existing[x.media_key]=true;});
    (snap.watch_state||[]).forEach(function(x){existing[x.media_key]=true;});
    state.outbox.forEach(function(x){existing[x.media_key]=true;});
    Object.keys(history.cards).slice(0,1000).forEach(function(k){
      if(count>=50)return;
      var entry=history.cards[k] || {}, aliases=entry.aliases || [];
      if(!Array.isArray(aliases))return;
      var media='';
      aliases.some(function(a){if(/^tmdb:\d{1,12}$/.test(a)){media='tmdb:tv:'+a.slice(5);return true;}return false;});
      if(!media)aliases.some(function(a){if(/^imdb:tt\d{1,12}$/.test(a)){media=a;return true;}return false;});
      if(!media)aliases.some(function(a){if(/^kinopoisk:\d{1,12}$/.test(a)){media=a;return true;}return false;});
      if(!media || existing[media])return;
      var modes=entry.modes || {}, candidates=[];
      ['torrent','online'].forEach(function(mode){
        var x=modes[mode];
        if(!x || !x.episode || Number(x.episode.episode)<1 || Number(x.episode.season)<0)return;
        candidates.push(x);
      });
      if(!candidates.length)return;
      candidates.sort(function(a,b){return number(b.updated_at)-number(a.updated_at);});
      var item=candidates[0], ep='s'+Math.floor(number(item.episode.season))+':e'+
        Math.floor(number(item.episode.episode));
      if(!/^s\d{1,3}:e\d{1,4}$/.test(ep))return;
      var recipe=null, kind='';
      if(item.mode==='torrent'){
        recipe=sourceFrom(item.torrent || {},{});
        kind='torrent';
      } else if(item.mode==='online'){
        var alias=aliases.filter(function(x){return /^tmdb:\d/.test(x);})[0] || '';
        recipe=nativeOnlineRecipe({lampac_resume:{mode:'online',online:item.online||{}}},
          {id:Number(alias.slice(5)) || 0});
        kind='lampac';
      }
      if(!recipe)return;
      var progress=item.progress || {},seconds=Math.floor(number(progress.time)),
        duration=Math.floor(number(progress.duration));
      if(seconds<0 || seconds>86400 || duration<0 || duration>86400)return;
      if(duration>0 && seconds>duration+30)seconds=duration;
      var ctx={media_key:media,episode_key:ep,source_kind:kind,recipe:recipe,
        session_id:uuid(),position:seconds,duration:duration};
      if(!ctx.session_id)return;
      newEvent(ctx,'started');
      if(number(progress.percent)>=90 && duration>=60 && seconds>0)
        newEvent(ctx,'completed');
      existing[media]=true;
      count++;
    });
    if(!count)return note('Новых записей для импорта нет');
    note('Добавлено в очередь '+count+' записей. История ARST сохранена');
  }
  function findCachedResume(key) {
    if (Object.prototype.hasOwnProperty.call(resumeOverrides,key)) return resumeOverrides[key];
    var snapshot = state.snapshot || {};
    var pointers = snapshot.resume_pointers || [], sources = snapshot.source_progress || [];
    var states = snapshot.watch_state || [];
    for (var i=0;i<pointers.length;i++) {
      var p = pointers[i];
      if (p.media_key!==key) continue;
      for (var j=0;j<sources.length;j++) {
        var s = sources[j];
        if (s.media_key===key && s.episode_key===p.episode_key && s.source_key===p.source_key && !s.deleted) {
          var kind='in_progress';
          for (var k=0;k<states.length;k++) {
            if (states[k].media_key===key && states[k].episode_key===p.episode_key) {
              kind=states[k].state; break;
            }
          }
          return {media_key:key, episode_key:p.episode_key, source_key:s.source_key,
            source_kind:s.source_kind, source_recipe:s.source_recipe,
            position_seconds:s.position_seconds, duration_seconds:s.duration_seconds,
            watched_state:kind, revision:p.updated_revision};
        }
      }
    }
    return null;
  }
  function resumeEpisodeShort(rec) {
    var m=str(rec && rec.episode_key).match(/^s(\d{1,3}):e(\d{1,4})$/);
    if(!m)return 'Фильм';
    return 'S'+('0'+Number(m[1])).slice(-2)+'E'+('0'+Number(m[2])).slice(-2);
  }
  function labelResume(rec) {
    var ep = rec.episode_key === 'movie' ? 'фильм' : str(rec.episode_key).replace(/^s(\d+):e(\d+)$/,'С$1E$2');
    var sec = Math.floor(number(rec.position_seconds));
    var time = Math.floor(sec/60) + ':' + ('0'+(sec%60)).slice(-2);
    return '☁ Продолжить'+(rec.source_kind==='hdrezka'?' · HDRezka':'')+' · ' + ep + ' · ' + (sec > 0 ? time : 'с начала');
  }
  function fullRoot(e) {
    if (e && e.body && typeof e.body.find==='function') return e.body;
    var activity = e && e.object && e.object.activity;
    if (activity && typeof activity.render==='function') {
      var value=activity.render();
      if (value && typeof value.find==='function') return value;
      return typeof win.$==='function' ? win.$(value) : null;
    }
    return null;
  }
  // UI-only busy state; playback and Supabase state never depend on this flag.
  var resumeLoading=null, resumeButtonViews=[];
  function paintResumeButton(button,busy) {
    if(!button)return;
    try {
      if(busy && typeof button.addClass==='function')button.addClass('lsp-resume-loading');
      else if(!busy && typeof button.removeClass==='function')button.removeClass('lsp-resume-loading');
      if(typeof button.attr==='function')button.attr('aria-busy',busy?'true':'false');
    }catch(ignore){}
  }
  function finishResumeLoading() {
    var job=resumeLoading;
    if(!job)return;
    resumeLoading=null;
    if(job.timer)clearTimeout(job.timer);
    (job.buttons||[]).forEach(function(button){paintResumeButton(button,false);});
  }
  function beginResumeLoading(key) {
    if(resumeLoading)return false;
    var job={key:key,account:state.userId,buttons:resumeButtonViews.slice(),timer:null};
    resumeLoading=job;
    job.buttons.forEach(function(button){paintResumeButton(button,true);});
    job.timer=setTimeout(function(){
      if(resumeLoading!==job)return;
      finishResumeLoading();
      cancelTorrentResume();
      cancelTorrentFocus();
      stopOnlineResume();
      note('Время ожидания списка серий истекло');
    },25000);
    return true;
  }
  function failResumeLoading(message) {
    finishResumeLoading();
    note(message);
  }
  // Lampa's Start.Buttons.onGroupButtons() asynchronously calls
  // onPriorityButton(), which PREPENDS a cloned source button every time
  // the screen is toggled. DOM prepend alone cannot keep Continue first.
  // Flex order survives later priority clones, and preserves other plugins.
  function enforceCardActionOrder(toolbar,action) {
    var css=
      '.full-start-new__buttons.lsp-has-resume > .view--lsp-resume,'+
      '.full-start__buttons.lsp-has-resume > .view--lsp-resume{order:-3 !important;}'+
      '.full-start-new__buttons.lsp-has-resume > .button--play,'+
      '.full-start__buttons.lsp-has-resume > .button--play{order:-2 !important;}'+
      '.full-start-new__buttons.lsp-has-resume > .button--priority,'+
      '.full-start__buttons.lsp-has-resume > .button--priority{order:-1 !important;}'+
      // Green primary action, but keep Lampa's white focus state legible.
      '.full-start-new__buttons.lsp-has-resume > .view--lsp-resume:not(.focus),'+
      '.full-start__buttons.lsp-has-resume > .view--lsp-resume:not(.focus)'+
      '{background-color:#168c58 !important;color:#fff !important;}'+
      '.full-start-new__buttons.lsp-has-resume > .view--lsp-resume.focus,'+
      '.full-start__buttons.lsp-has-resume > .view--lsp-resume.focus'+
      '{background-color:#fff !important;color:#117b4a !important;}'+
      '.full-start-new__buttons.lsp-has-resume > .view--lsp-resume > svg,'+
      '.full-start__buttons.lsp-has-resume > .view--lsp-resume > svg'+
      '{width:1.5em !important;height:1.5em !important;flex-shrink:0;}'+
      // Only the icon changes: the episode label and button width stay fixed.
      '.view--lsp-resume > svg.lsp-resume-spinner,'+
      '.view--lsp-resume-source > svg.lsp-resume-spinner{display:none !important;}'+
      '.view--lsp-resume.lsp-resume-loading > svg.lsp-resume-glyph,'+
      '.view--lsp-resume-source.lsp-resume-loading > svg.lsp-resume-glyph{display:none !important;}'+
      '.view--lsp-resume.lsp-resume-loading > svg.lsp-resume-spinner,'+
      '.view--lsp-resume-source.lsp-resume-loading > svg.lsp-resume-spinner'+
      '{display:block !important;animation:lsp-resume-spin .85s linear infinite;}'+
      '@keyframes lsp-resume-spin{to{transform:rotate(360deg);}}';
    var doc=win.document, el=null;
    if (doc && typeof doc.createElement==='function') {
      try {
        el=typeof doc.getElementById==='function' ?
          doc.getElementById('lsp-card-action-order') : null;
        if (!el) {
          el=doc.createElement('style');
          el.id='lsp-card-action-order';
          var holder=doc.head || doc.documentElement || doc.body;
          if (holder && typeof holder.appendChild==='function')holder.appendChild(el);
        }
        if(el && el.textContent!==css)el.textContent=css;
      }catch(ignore){}
    }
    // Inline order also supports nonstandard full-screen themes.
    function order(elements,value) {
      if(elements && elements.length && typeof elements.css==='function')
        elements.css('order',String(value));
    }
    order(action,-3);
    order(toolbar.find('.button--play'),-2);
    order(toolbar.find('.button--priority'),-1);
  }
  function updateFull(e) {
    if (!state.auth || !e || e.type!=='complite') return;
    var card = e.data && e.data.movie;
    var key=mediaKey(card);
    var root=fullRoot(e);
    if(resumeLoading && (resumeLoading.key!==key || resumeLoading.account!==state.userId)){
      finishResumeLoading();
      cancelTorrentResume();
      cancelTorrentFocus();
      stopOnlineResume();
    }
    if (!key || !root || typeof win.$!=='function') return;
    resumeButtonViews=[];
    // Both surfaces reuse the same cloud record, but live in distinct DOM
    // containers: the card toolbar and the native Play > Source picker.
    // Remove both before every update so Realtime refresh never duplicates them.
    root.find('.view--lsp-resume').remove();
    root.find('.view--lsp-resume-source').remove();
    var bars=root.find('.full-start-new__buttons, .full-start__buttons');
    if(bars && typeof bars.removeClass==='function')bars.removeClass('lsp-has-resume');
    var rec=findCachedResume(key);
    if(rec && rec.source_kind==='hdrezka'){
      var provider=win.LampaHDRezkaResume;
      rec=provider&&provider.version===1&&typeof provider.open==='function'?
        hdrezkaShadow.resumeRecord(key,rec):null;
    }
    if (!rec || (rec.source_kind!=='torrent' && rec.source_kind!=='lampac' && rec.source_kind!=='hdrezka')) {
      finishResumeLoading();
      return;
    }
    if(rec.source_kind==='torrent')prefetchTorrentResume(rec);
    var caption=labelResume(rec);
    function resumeAction() {
      if(!beginResumeLoading(key))return;
      try {
        if (rec.source_kind==='torrent') resumeTorrent(card,rec);
        else if(rec.source_kind==='lampac') resumeOnline(card,rec,e);
        else {
          var provider=win.LampaHDRezkaResume;
          var checked=hdrezkaShadow.resumeRecord(key,findCachedResume(key));
          if(checked&&(checked.source_key!==rec.source_key||checked.episode_key!==rec.episode_key))checked=null;
          if(!checked||!provider||provider.version!==1||typeof provider.open!=='function'||
              !provider.open(card,checked,e.object||{}))
            return failResumeLoading('HDRezka: продолжение не подтверждено');
          finishResumeLoading();
        }
      }catch(ignore){failResumeLoading('Не удалось открыть список серий');}
    }
    function createResumeButton(className) {
      var showEpisode=className==='view--lsp-resume';
      var button=win.$('<div class="full-start__button selector '+className+'" role="button">'+
        '<svg class="lsp-resume-glyph" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.7" '+
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
        '<path d="M6.5 11.2A11.5 11.5 0 1 1 4.5 19"/>'+
        '<path d="M5 4.5v8.5h8.5"/>'+
        '<path d="m13 11 9 5-9 5z" fill="currentColor" stroke="none"/>'+
        '</svg>'+
        '<svg class="lsp-resume-spinner" viewBox="0 0 32 32" fill="none" aria-hidden="true">'+
        '<circle cx="16" cy="16" r="11" stroke="currentColor" stroke-width="3.3" opacity=".25"/>'+
        '<path d="M16 5a11 11 0 0 1 11 11" stroke="currentColor" stroke-width="3.3" '+
        'stroke-linecap="round"/>'+
        '</svg>'+(showEpisode ?
        '<strong class="lsp-resume-episode" '+
        'style="font-size:.8em;font-weight:600;white-space:nowrap;margin-left:.4em"></strong>' : '')+
        '<span></span></div>');
      if(showEpisode)button.find('.lsp-resume-episode').text(resumeEpisodeShort(rec));
      button.find('span').text(caption);
      button.attr('title',caption).attr('aria-label',caption);
      resumeButtonViews.push(button);
      if(resumeLoading && resumeLoading.key===key && resumeLoading.account===state.userId){
        resumeLoading.buttons.push(button);
        paintResumeButton(button,true);
      }
      button.on('hover:enter',resumeAction);
      return button;
    }
    // Keep Continue first even after Lampa re-prepends a pinned source.
    // Other extensions retain their own handlers and relative order.
    var toolbar=root.find('.full-start-new__buttons').last();
    if (!toolbar.length) toolbar=root.find('.full-start__buttons').last();
    if (toolbar.length) {
      if(typeof toolbar.addClass==='function')toolbar.addClass('lsp-has-resume');
      var action=createResumeButton('view--lsp-resume');
      toolbar.prepend(action);
      enforceCardActionOrder(toolbar,action);
    }
    // Second entry in Lampa's native source picker. The picker enumerates
    // direct children of hidden .buttons--container; this must be inserted
    // immediately after the Torrent source, not inside the visible toolbar.
    var torrent=root.find('.buttons--container > .view--torrent').last();
    if (torrent.length) torrent.after(createResumeButton('view--lsp-resume-source'));
    else {
      var sources=root.find('.buttons--container').last();
      if (sources.length) sources.prepend(createResumeButton('view--lsp-resume-source'));
    }
  }
  function visibleCard(e) {
    if (!e || e.type!=='complite') return;
    currentFull=e;
    updateFull(e);
    var card=e.data && e.data.movie;
    var key=mediaKey(card);
    if (!key || !state.auth || networkBusy) return;
    var owner=state.userId;
    rpc('lsp_get_resume',{p_media_key:key},function(err,rec) {
      if (err || STOPPED || owner!==state.userId || currentFull!==e) return;
      resumeOverrides[key]=rec || null;
      updateFull(e);
    });
  }
  function stopOnlineResume() {
    if(onlineResumeTimer){clearInterval(onlineResumeTimer);onlineResumeTimer=null;}
  }
  function onlinePrefs(card,recipe) {
    if(!L.Storage || typeof L.Storage.get!=='function' ||
      typeof L.Storage.set!=='function')return false;
    var b=str(recipe && recipe.balanser);
    if(!/^[A-Za-z0-9_.-]{1,64}$/.test(b) || !card || card.id==null)return false;
    function object(key) {
      var item=L.Storage.get(key,{}) || {};
      if(typeof item==='string'){try{item=JSON.parse(item);}catch(ignore){item={};}}
      return item && typeof item==='object' && !Array.isArray(item) ? item : {};
    }
    try{
      var last=object('online_last_balanser');
      last[card.id]=b;
      L.Storage.set('online_last_balanser',last);
      L.Storage.set('online_balanser',b);
      L.Storage.set('active_balanser',b);
      var key='online_choice_'+b, choices=object(key), prev=choices[card.id] || {};
      choices[card.id]={
        season:Math.max(0,Math.floor(number(recipe.season_index))),
        voice:Math.max(0,Math.floor(number(recipe.voice_index))),
        voice_id:str(recipe.voice_id),voice_name:str(recipe.voice_name),
        episodes_view:prev.episodes_view || {},movie_view:prev.movie_view || ''
      };
      L.Storage.set(key,choices);
      return true;
    }catch(ignore){return false;}
  }
  function resumeOnline(card,rec,fullEvent) {
    if(!rec || rec.source_kind!=='lampac' || !onlinePrefs(card,rec.source_recipe))
      return failResumeLoading('Онлайн-источник недоступен для восстановления');
    var root=fullRoot(fullEvent);
    if(!root)return failResumeLoading('Не удалось открыть онлайн-раздел');
    var action=root.find('.view--online').last();
    if(!action || !action.length || typeof action.trigger!=='function')
      return failResumeLoading('Онлайн-раздел недоступен');
    stopOnlineResume();
    var match=str(rec.episode_key).match(/^s(\d+):e(\d+)$/);
    if(!match) {action.trigger('hover:enter');finishResumeLoading();return;}
    var desired=Number(match[2]),season=Number(match[1]),completed=rec.watched_state==='completed';
    var launched=false,startedAt=Date.now();
    function scan() {
      if(STOPPED || launched || Date.now()-startedAt>18000){
        stopOnlineResume();
        if(!launched && !STOPPED)failResumeLoading('Не удалось найти серию. Выберите её вручную');
        return;
      }
      if(!L.Activity || typeof L.Activity.active!=='function' || typeof win.$!=='function')return;
      var current=L.Activity.active() || {};
      if(current.component!=='lampac' || !current.activity ||
        typeof current.activity.render!=='function')return;
      var shown=current.movie || current.card ||
        current.activity.movie || current.activity.card;
      if(shown && mediaKey(shown) && mediaKey(card) && mediaKey(shown)!==mediaKey(card))
        return; // Never resume an unrelated show's episode from a stale online view.
      var panel=current.activity.render();
      if(!panel || typeof panel.find!=='function')panel=win.$(panel);
      if(!panel || typeof panel.find!=='function')return;
      var episodes=panel.find('.online-prestige--full');
      if(!episodes || !episodes.length || typeof episodes.each!=='function')return;
      var selected=null,next=null;
      episodes.each(function(i,node){
        var item=win.$(node);
        var text=str(item.find('.online-prestige__episode-number').text());
        var parsed=Number(text);
        if(parsed!==desired && (!completed || parsed!==desired+1))return;
        if(parsed===desired)selected=item;
        if(parsed===desired+1)next=item;
      });
      if(completed && next)selected=next;
      if(!selected || typeof selected.trigger!=='function')return;
      var hash=selected.find('.time-line').attr('data-hash');
      var seconds=completed && next ? 0 : Math.floor(number(rec.position_seconds));
      var duration=Math.floor(number(rec.duration_seconds));
      // Only seed a verified playlist hash; never overwrite an unrelated Timeline.
      if(hash && seconds>0 && L.Timeline && typeof L.Timeline.update==='function'){
        try{L.Timeline.update({hash:hash,time:seconds,duration:duration,
          percent:duration>0?Math.min(100,seconds/duration*100):0});}catch(ignore){}
      }
      launched=true;stopOnlineResume();
      try{selected.trigger('hover:enter');finishResumeLoading();}
      catch(ignore){failResumeLoading('Не удалось открыть серию');}
    }
    // This short-lived scan watches the provider UI after a user click.
    // It is not a network poll or a cloud synchronization interval.
    onlineResumeTimer=setInterval(scan,180);
    try{action.trigger('hover:enter');scan();}
    catch(ignore){stopOnlineResume();failResumeLoading('Онлайн-раздел не открылся');}
  }
  function normalPath(v) { return str(v).replace(/\\/g,'/').replace(/^\/+/,'').toLowerCase(); }
  function torFiles(hash,cb) {
    if (!L.Torserver || typeof L.Torserver.files!=='function') return cb(new Error('torrserver_unavailable'));
    var fired=false, timer=setTimeout(function(){ if(!fired){fired=true;cb(new Error('timeout'));}},5000);
    function done(err,res){if(fired)return;fired=true;clearTimeout(timer);cb(err,res);}
    try {
      L.Torserver.files(hash,function(res) {
        if (!res || !(Array.isArray(res.file_stats) || Array.isArray(res.files))) return done(new Error('torrent_missing'));
        done(null,res);
      },function(){done(new Error('torrent_missing'));});
    } catch(e){done(e);}
  }
  function torHash(hash,recipe,cb) {
    if (!L.Torserver || typeof L.Torserver.hash!=='function') return cb(new Error('torrent_missing'));
    var fired=false, timer=setTimeout(function(){if(!fired){fired=true;cb(new Error('timeout'));}},15000);
    function done(err){if(fired)return;fired=true;clearTimeout(timer);cb(err);}
    try {
      L.Torserver.hash({title:str(recipe.torrent_title),link:'magnet:?xt=urn:btih:'+hash,
        poster:'',data:{lampa:true}},function(){done(null);},function(){done(new Error('torrent_unavailable'));});
    } catch(e){done(e);}
  }
  function cancelTorrentResume() {
    if (!torrentResumeJob) return;
    torrentResumeJob.cancelled = true;
    if (torrentResumeJob.timer) clearTimeout(torrentResumeJob.timer);
    torrentResumeJob = null;
  }
  function cancelTorrentFocus() {
    var job=torrentFocusJob;
    if(!job)return;
    torrentFocusJob=null;
    if(job.timer)clearTimeout(job.timer);
    if(job.deadline)clearTimeout(job.deadline);
    if(L.Listener && typeof L.Listener.remove==='function')
      L.Listener.remove('torrent_file',job.handler);
    if(L.Modal && L.Modal.listener && typeof L.Modal.listener.remove==='function' && job.modalHandler)
      L.Modal.listener.remove('update',job.modalHandler);
  }
  function openNativeTorrentFiles(card,rec,hash) {
    if(!L.Torrent || typeof L.Torrent.open!=='function' ||
      !L.Listener || typeof L.Listener.follow!=='function')return false;
    cancelTorrentFocus();
    var recipe=rec.source_recipe || {},key=mediaKey(card);
    var job={account:state.userId,timer:null,deadline:null,handler:null,item:null,
      attempts:0};
    torrentFocusJob=job;
    function valid() {
      return !STOPPED && torrentFocusJob===job && state.userId===job.account;
    }
    function focus() {
      if(!valid() || !job.item)return;
      var sc=L.Modal && L.Modal.scroll && L.Modal.scroll();
      var viewport=sc && sc.render && sc.render();
      var node=job.item[0];
      var el=viewport && viewport[0];
      var controller=L.Controller && L.Controller.enabled &&
        L.Controller.enabled();
      // The native torrent list emits "render" before Modal.update. Retry
      // just the UI focus, not file downloads, until the row is attached.
      if(!node || !el || (typeof el.contains==='function' && !el.contains(node)) ||
        (controller && controller.name!=='modal')) {
        if(job.attempts++<8)
          job.timer=setTimeout(focus,90);
        else cancelTorrentFocus();
        return;
      }
      try {
        L.Controller.collectionFocus(job.item,viewport);
        if(sc && typeof sc.update==='function')sc.update(job.item,true);
      }catch(ignore){}
      finishResumeLoading();
      cancelTorrentFocus();
    }
    job.handler=function(e) {
      if(!valid()||!e)return;
      if(e.type==='list_close' || e.type==='onenter') {
        finishResumeLoading();
        cancelTorrentFocus();return;
      }
      if(e.type!=='render' || !e.element || !e.item)return;
      var element=e.element;
      if(str(element.torrent_hash).toUpperCase()!==hash)return;
      if(e.params && e.params.movie && key &&
        mediaKey(e.params.movie) && mediaKey(e.params.movie)!==key)return;
      var samePath=normalPath(element.path)===normalPath(recipe.file_path);
      var sameIndex=Number(element.id)===Number(recipe.file_index);
      var match=(samePath && sameIndex) || samePath;
      if(!match) {
        var matchEpisode=str(rec.episode_key).match(/^s(\d+):e(\d+)$/);
        match=!!matchEpisode &&
          Number(element.season)===Number(matchEpisode[1]) &&
          Number(element.episode)===Number(matchEpisode[2]);
      }
      if(!match || job.item)return;
      // The native picker builds a fresh player item from local Timeline.
      // Transfer a verified cloud checkpoint to that item only, without
      // overwriting global Lampa Timeline, NUM, CUB or Trakt.
      if(element.timeline) {
        var second=Math.max(0,Math.floor(number(rec.position_seconds)));
        var duration=Math.max(0,Math.floor(number(rec.duration_seconds)));
        var complete=rec.watched_state==='completed' ||
          (duration>0 && second>=duration*0.9);
        if(complete) {
          // Replaying the already watched row should start from the beginning.
          element.timeline.time=0;
        } else if(second>0) {
          element.timeline.time=Math.max(number(element.timeline.time),second);
          element.timeline.duration=Math.max(number(element.timeline.duration),duration);
          element.timeline.percent=element.timeline.duration>0 ?
            Math.min(100,100*element.timeline.time/element.timeline.duration):0;
        }
      }
      job.item=e.item;
      job.timer=setTimeout(focus,80);
    };
    L.Listener.follow('torrent_file',job.handler);
    if(L.Modal && L.Modal.listener && typeof L.Modal.listener.follow==='function'){
      job.modalHandler=function(event){
        if(!valid()||!event||!event.new_html)return;
        if(typeof event.new_html.hasClass==='function' &&
          event.new_html.hasClass('torrent-files'))finishResumeLoading();
      };
      L.Modal.listener.follow('update',job.modalHandler);
    }
    job.deadline=setTimeout(cancelTorrentFocus,45000);
    try{
      L.Torrent.open(hash,card);
      return true;
    }catch(ignore){cancelTorrentFocus();return false;}
  }
  // Fast native-style file picker. The standard Lampa Torrent.open() executes
  // its first Torserver.files() call only after a 2000ms interval, even when
  // we already fetched file_stats. Reuse the validated response and emit
  // the same torrent_file + modal update events that NUM Series Pro expects.
  // Cache only one currently visible card's metadata, in RAM, never disk.
  // Lampa Torserver.files is the costly first network roundtrip; prefetch
  // starts on a card with an actual authenticated cloud resume record.
  function torrentCacheKey(hash) {
    if(!state.userId || !L.Torserver || typeof L.Torserver.url!=='function')return '';
    var url='';
    try{url=str(L.Torserver.url());}catch(ignore){}
    return url ? state.userId+'|'+url+'|'+str(hash).toUpperCase() : '';
  }
  function cachedTorrentResponse(hash) {
    var key=torrentCacheKey(hash), entry=resumeFilesCache;
    if(!key || !entry || entry.key!==key || Date.now()-entry.at>90000)return null;
    return entry.response;
  }
  function abandonTorrentPrefetch() {
    var job=resumePrefetchJob;
    if(!job)return;
    resumePrefetchJob=null;
    job.cancelled=true;
    if(job.timer)clearTimeout(job.timer);
    // Callback waiters belong to the active user click; do not silently drop.
    if(job.waiters && job.waiters.length)job.waiters.forEach(function(cb){
      try{cb(new Error('prefetch_cancelled'));}catch(ignore){}
    });
  }
  function prefetchTorrentResume(rec) {
    if(STOPPED || !rec || rec.source_kind!=='torrent' ||
      !L.Torserver || typeof L.Torserver.files!=='function')return;
    var hash=str(rec.source_recipe && rec.source_recipe.infohash).toUpperCase();
    if(!/^([0-9A-F]{40}|[A-Z2-7]{32})$/.test(hash))return;
    var key=torrentCacheKey(hash);
    if(!key || cachedTorrentResponse(hash))return;
    if(resumePrefetchJob && resumePrefetchJob.key===key)return;
    if(resumePrefetchJob)abandonTorrentPrefetch();
    var job={key:key,hash:hash,started:false,cancelled:false,timer:null,waiters:[]};
    resumePrefetchJob=job;
    function start() {
      if(STOPPED || job.cancelled || resumePrefetchJob!==job)return;
      job.timer=null;job.started=true;
      torFiles(hash,function(err,response) {
        if(job.cancelled || STOPPED || resumePrefetchJob!==job)return;
        resumePrefetchJob=null;
        var rows=response && (response.file_stats || response.files);
        if(!err && Array.isArray(rows) && rows.length && torrentCacheKey(hash)===key)
          resumeFilesCache={key:key,at:Date.now(),response:response};
        job.waiters.forEach(function(cb){try{cb(err,response);}catch(ignore){}});
      });
    }
    job.start=start;
    job.timer=setTimeout(start,180);
  }
  function readCachedTorrentFiles(hash,callback) {
    var response=cachedTorrentResponse(hash);
    if(response)return callback(null,response);
    var key=torrentCacheKey(hash),job=resumePrefetchJob;
    if(key && job && !job.cancelled && job.key===key) {
      job.waiters.push(callback);
      if(!job.started && typeof job.start==='function') {
        if(job.timer)clearTimeout(job.timer);
        job.start();
      }
      return;
    }
    torFiles(hash,callback);
  }
  // This fast picker bypasses Lampa.Torrent.open(), including its native
  // Favorite.add('history') hook. Keep CUB history in Lampa's own API only;
  // never mirror it into Supabase or write placeholder cards.
  function recordNativeHistory(card) {
    if (!card || !/^\d{1,12}$/.test(str(card.id)) ||
        !L.Favorite || typeof L.Favorite.add!=='function') return false;
    var choices=[card.name,card.title,card.original_name,card.original_title];
    var title='';
    for (var i=0;i<choices.length;i++) {
      var label=str(choices[i]);
      if (label && !/^(unknown|undefined|null)$/i.test(label)) {
        title=label;break;
      }
    }
    if (!title) return false;
    var display=str(card.name || card.title);
    var clean=card;
    if (!display || /^(unknown|undefined|null)$/i.test(display)) {
      clean={};
      Object.keys(card).forEach(function(key){clean[key]=card[key];});
      if (card.original_name || card.first_air_date || card.number_of_seasons)
        clean.name=title;
      else clean.title=title;
    }
    try {L.Favorite.add('history',clean,100);return true;}
    catch(ignore){return false;}
  }

  // Keep the fast file picker; only gate its Player.play() behind the
  // same TorrServer preload/stat handshake used by native Lampa.
  var fastTorrentPreloadJob=null;
  function cancelFastTorrentPreload(){
    if(fastTorrentPreloadJob)fastTorrentPreloadJob.cancel();
  }
  function preloadFastTorrentStream(data,onReady,onError){
    function fail(code){if(typeof onError==='function')onError(code);}
    var url=str(data && data.url);
    var hash=str(data && data.torrent_hash);
    var id=Number(data && data.id);
    if(STOPPED || !/^https?:\/\//i.test(url) ||
       !/^([0-9a-f]{40}|[a-z2-7]{32})$/i.test(hash) ||
       !isFinite(id) || id<0 || Math.floor(id)!==id){
      fail('invalid_file');return;
    }
    var preloadEnabled=false;
    try{preloadEnabled=!!(L.Storage && L.Storage.field &&
      L.Storage.field('torrserver_preload'));}catch(ignore){}
    var needsPreload=preloadEnabled && /[?&]preload(?:&|$)/.test(url);
    // TorrServer's GStreamer/HLS URL and disabled preload use native play.
    if(!needsPreload){onReady();return;}
    var server='';
    try{server=str(L.Torserver && L.Torserver.url &&
      L.Torserver.url()).replace(/\/+$/,'');}catch(ignore){}
    var link=/[?&]link=([^&]+)/.exec(url);
    var index=/[?&]index=(\d+)(?:&|$)/.exec(url);
    if(!server || url.indexOf(server+'/')!==0 || !link || !index ||
       Number(index[1])!==id ||
       decodeURIComponent(link[1]).toUpperCase()!==hash.toUpperCase()){
      fail('server_or_file_changed');return;
    }
    if(typeof L.Reguest!=='function' || !L.Loading ||
       typeof L.Loading.start!=='function' ||
       typeof L.Loading.stop!=='function' ||
       typeof L.Loading.setProgress!=='function'){
      fail('preload_unavailable');return;
    }
    cancelFastTorrentPreload();
    var network;
    try{network=new L.Reguest();}catch(ignore){fail('preload_unavailable');return;}
    var start=Date.now(), lastChange=start, lastBytes=0, errors=0;
    var first=true, timer=null, job={done:false};
    function isSameServer(){
      if(STOPPED)return false;
      try{return str(L.Torserver.url()).replace(/\/+$/,'')===server &&
        !!L.Storage.field('torrserver_preload');}
      catch(ignore){return false;}
    }
    function finish(reason){
      if(job.done)return;
      job.done=true;
      if(fastTorrentPreloadJob===job)fastTorrentPreloadJob=null;
      if(timer!==null){clearTimeout(timer);timer=null;}
      try{if(network && network.clear)network.clear();}catch(ignore){}
      try{L.Loading.stop();}catch(ignore){}
      if(!reason)onReady();
      else fail(reason);
    }
    job.cancel=function(){finish('cancelled');};
    fastTorrentPreloadJob=job;
    try{L.Loading.start(job.cancel,'',{media:data});}
    catch(ignore){finish('preload_unavailable');return;}
    function next(){
      if(job.done)return;
      var now=Date.now();
      if(now-start>60000 || now-lastChange>30000){
        finish('timeout');return;
      }
      timer=setTimeout(poll,1000);
    }
    function poll(){
      if(job.done)return;
      if(!isSameServer()){finish('server_or_file_changed');return;}
      if(Date.now()-start>60000){finish('timeout');return;}
      var requestUrl=first?url:url.replace(/([?&])preload(?=&|$)/,'$1stat');
      first=false;
      try{
        network.timeout(3500);
        network.silent(requestUrl,function(response){
          if(job.done)return;
          if(!isSameServer()){finish('server_or_file_changed');return;}
          errors=0;
          var pb=Number(response && response.preloaded_bytes);
          var ps=Number(response && response.preload_size);
          var speed=Number(response && response.download_speed);
          var validSize=isFinite(ps)&&ps>0&&isFinite(pb)&&pb>=0;
          var percent=validSize?Math.max(0,Math.min(100,pb*100/ps)):0;
          if(validSize && percent>=95){finish('');return;}
          if(validSize && pb>lastBytes){lastBytes=pb;lastChange=Date.now();}
          var speedText='0';
          try{if(isFinite(speed)&&speed>0&&L.Utils&&L.Utils.bytesToSize)
            speedText=L.Utils.bytesToSize(speed*8,true);}catch(ignore){}
          try{L.Loading.setProgress(percent,{
            speed:speedText,
            active_peers:Math.max(0,parseInt(response && response.active_peers,10)||0),
            total_peers:Math.max(0,parseInt(response && response.total_peers,10)||0)
          });}catch(ignore){}
          next();
        },function(){
          if(job.done)return;
          errors++;
          if(errors>=3)finish('request_failed');
          else next();
        });
      }catch(ignore){finish('request_failed');}
    }
    poll();
  }

  function openFastTorrentFiles(card,rec,hash,files) {
    if (!files || files.length<2 ||
      !L.Modal || typeof L.Modal.open!=='function' ||
      typeof L.Modal.update!=='function' ||
      !L.Template || typeof L.Template.get!=='function' ||
      !L.Controller || typeof L.Controller.collectionFocus!=='function' ||
      !L.Listener || typeof L.Listener.send!=='function' ||
      !L.Timeline || typeof L.Timeline.view!=='function' ||
      typeof win.$!=='function')return false;
    var entries=files.slice(),contents=win.$('<div class="torrent-files"></div>');
    if(!contents || typeof contents.append!=='function')return false;
    // Matches Lampa's natural order, so S01E09 precedes S01E10.
    entries.sort(function(a,b) {
      function normalized(f) {
        return str(f.path).replace(/\d+/g,function(x){
          return x.length>4?x:('0000'+x).slice(-4);
        });
      }
      return normalized(a).localeCompare(normalized(b));
    });
    var params={movie:card,files:entries},playlist=[],rows=[],modalOpened=false;
    var enrichmentClosed=false,activeLaunch=null,lastReadyPreload=null;
    var recipe=rec.source_recipe || {},checkpoint=str(rec.episode_key).match(/^s(\d+):e(\d+)$/);
    var desiredIndex=Number(recipe.file_index),desiredPath=normalPath(recipe.file_path);
    var watched=rec.watched_state==='completed';
    function isResumeFile(file) {
      if(normalPath(file.path)===desiredPath && file.path) {
        return Number(file.id)===desiredIndex ? 2 : 1;
      }
      return checkpoint && Number(file.season)===Number(checkpoint[1]) &&
        Number(file.episode)===Number(checkpoint[2]) ? 1 : 0;
    }
    try {
      // Build the native torrent-serial/torrent-file templates first; if this
      // WebView does not support a required API, fall back without opening UI.
      entries.forEach(function(file) {
        var original=str(file.path);
        if(!original)return;
        var ext=(original.split('.').pop() || '').toLowerCase(),parsed={};
        try{parsed=L.Torserver.parse({movie:card,files:entries,
          filename:file.path_human||original,path:original}) || {};}catch(ignore){}
        var episode=number(parsed.episode),season=number(parsed.season);
        var localRoad=L.Timeline.view(parsed.hash || original,
          typeof L.Timeline.link==='function' && episode>0 ?
          L.Timeline.link(card,season,episode):null) || {};
        var itemData={};Object.keys(file).forEach(function(k){itemData[k]=file[k];});
        itemData.card=card;
        itemData.torrent_hash=hash;
        itemData.season=season;
        itemData.episode=episode;
        itemData.title=file.path_human || original;
        itemData.fname=itemData.title;
        itemData.first_title=card.name||card.title||'';
        itemData.img='./img/img_broken.svg';
        itemData.air_date='--';
        itemData.exe=ext;
        itemData.size=L.Utils && typeof L.Utils.bytesToSize==='function' ?
          L.Utils.bytesToSize(number(file.length)) : '';
        itemData.url=L.Torserver.stream(file.path,hash,file.id);
        itemData.timeline=localRoad;
        itemData.subtitle=episode>0?'Серия: '+episode:'';
        itemData.viewed=function(time) {
          try{
            if(L.Storage && typeof L.Storage.field==='function' &&
              L.Storage.field('torrserver_tracktimecode') &&
              L.Torserver && typeof L.Torserver.viewedSet==='function')
              L.Torserver.viewedSet(hash,file.id,time);
          }catch(ignore){}
        };
        var matchScore=isResumeFile(itemData);
        var road=itemData.timeline;
        if(matchScore && rec.position_seconds>0 && !watched &&
          road && typeof road==='object') {
          var seconds=Math.max(0,number(rec.position_seconds));
          var duration=Math.max(0,number(rec.duration_seconds));
          road.time=Math.max(number(road.time),seconds);
          road.duration=Math.max(number(road.duration),duration);
          if(road.duration>0)road.percent=Math.min(100,road.time/road.duration*100);
        }
        if(matchScore && watched && road && typeof road==='object')
          road.time=0;
        var serial=episode>0;
        var row=L.Template.get(serial?'torrent_file_serial':'torrent_file',itemData);
        if(!row || !row.length || typeof row.on!=='function' ||
          typeof row.append!=='function')throw new Error('template_unavailable');
        if(typeof L.Timeline.render==='function') {
          var timelineMarkup=L.Timeline.render(road);
          if(timelineMarkup) {
            if(serial)row.find('.torrent-serial__content').append(timelineMarkup);
            else row.append(timelineMarkup);
          }
        }
        if(typeof row.attr==='function')row.attr('data-lsp-fast-file','1');
        rows.push({item:row,file:itemData,score:matchScore});
        contents.append(row);
      });
      if(!rows.length)return false;
      var saved=null;
      rows.forEach(function(x) {
        if(x.score>0 && (!saved || x.score>saved.score))saved=x;
      });
      // Do not open the modal until every template is valid.
      var empty=win.$('<div class="torrent-files"></div>');
      L.Modal.open({title:'Файлы торрента',html:empty,size:'large',mask:true,
        onBack:function(){
          cancelFastTorrentPreload();activeLaunch=null;
          finishResumeLoading();
          enrichmentClosed=true;
          L.Modal.close();
          L.Listener.send('torrent_file',{type:'list_close'});
        }});
      modalOpened=true;
      L.Listener.send('torrent_file',{type:'list_open',items:entries,params:params});
      // Match native Lampa: playlist entries are shallow copies, never the
      // same objects that receive .playlist. Otherwise every entry points
      // back to its own array and external players fail to serialize the
      // playback item (circular JSON structure on iOS/macOS).
      rows.forEach(function(x) {
        var entry={};
        Object.keys(x.file).forEach(function(key) {
          if(key!=='playlist')entry[key]=x.file[key];
        });
        playlist.push(entry);
      });
      rows.forEach(function(x) {
        var row=x.item,el=x.file;
        el.playlist=playlist;
        row.on('hover:enter',function(){
          if(STOPPED)return;
          if(L.Modal && typeof L.Modal.opened==='function' &&
             L.Modal.opened()===false)return;
          if(lastReadyPreload && lastReadyPreload.file===el &&
             Date.now()-lastReadyPreload.at<1500)return;
          if(activeLaunch && activeLaunch.file===el)return;
          if(activeLaunch)cancelFastTorrentPreload();
          var launch={file:el};
          activeLaunch=launch;
          preloadFastTorrentStream(el,function(){
            if(STOPPED || activeLaunch!==launch)return;
            activeLaunch=null;
            var usedPreload=false;
            try{usedPreload=!!(L.Storage.field('torrserver_preload') &&
              /[?&]preload(?:&|$)/.test(el.url));}catch(ignore){}
            if(usedPreload)lastReadyPreload={file:el,at:Date.now()};
            enrichmentClosed=true;
            staged={file:el,card:card,at:Date.now()};
            var phase='history';
            try{
              // Preload never marks watched: native history is recorded only
              // after the selected stream is ready for the actual player.
              recordNativeHistory(card);
              phase='play';
              L.Player.play(el);
              phase='callback';
              if(typeof L.Player.callback==='function')
                L.Player.callback(function(){L.Controller.toggle('modal');});
              phase='playlist';
              L.Player.playlist(playlist);
              phase='event';
              L.Listener.send('torrent_file',{type:'onenter',element:el,item:row,
                items:entries,params:params});
            }catch(error){
              enrichmentClosed=false;
              try{if(win.console && win.console.warn)
                win.console.warn('[Lampa Sync Pro] Episode launch failed:',
                  error && error.name || 'error');}catch(ignore){}
              note('Не удалось открыть выбранную серию ('+phase+')');
            }
          },function(reason){
            if(activeLaunch!==launch)return;
            activeLaunch=null;
            if(reason==='cancelled')return;
            var messages={
              invalid_file:'Некорректный файл торрента',
              server_or_file_changed:'TorrServer изменился или файл недоступен',
              preload_unavailable:'Предзагрузка недоступна в этой сборке Lampa',
              timeout:'TorrServer не подготовил поток за отведённое время',
              request_failed:'Ошибка связи с TorrServer во время подготовки'
            };
            note(messages[reason] || 'Не удалось подготовить поток TorrServer');
          });
        });
        row.on('hover:focus',function(){
          L.Listener.send('torrent_file',{type:'onfocus',element:el,item:row,
            items:entries,params:params});
        });
        row.on('visible',function(){
          try{
            var img=row.find('img');
            if(img && img.length){
              if(img[0])img[0].onload=function(){img.addClass('loaded');};
              img.attr('src',img.attr('data-src') || el.img);
            }
          }catch(ignore){}
        });
        // Preserve NUM's IINA / player options by forwarding long-press.
        row.on('hover:long',function(){
          if(!L.Select || typeof L.Select.show!=='function')return;
          var menu=[
            {title:'Сбросить прогресс',timeclear:true},
            {title:'Отметить просмотренным',timefull:true}
          ];
          L.Listener.send('torrent_file',{type:'onlong',element:el,item:row,
            items:entries,params:params,menu:menu});
          L.Select.show({title:'Действия',items:menu,onSelect:function(chosen){
            if(chosen.timeclear || chosen.timefull) {
              el.timeline.percent=chosen.timefull?100:0;
              el.timeline.time=chosen.timefull?number(el.timeline.duration):0;
              if(typeof L.Timeline.update==='function')L.Timeline.update(el.timeline);
              if(chosen.timeclear && typeof el.viewed==='function')el.viewed(0);
            }
            if(chosen.onSelect)chosen.onSelect();
            if(L.Controller && typeof L.Controller.toggle==='function')
              L.Controller.toggle('modal');
          }});
        });
        L.Listener.send('torrent_file',{type:'render',element:el,item:row,
          items:entries,params:params});
      });
      L.Modal.update(contents);
      finishResumeLoading();
      // Stock Lampa calls Api.seasons() before building the list, which blocks
      // its first paint on network/cache. We render immediately and hydrate
      // episode stills, proper titles and air dates after the API responds.
      if(L.Api && typeof L.Api.seasons==='function') {
        var seasons=[];
        rows.forEach(function(x){
          var season=Math.floor(number(x.file.season));
          if(x.file.episode>0 && season>=0 && seasons.indexOf(season)<0)
            seasons.push(season);
        });
        if(seasons.length && card && card.id) {
          try{
            L.Api.seasons(card,seasons,function(metadata){
              if(enrichmentClosed || STOPPED || !metadata)return;
              if(L.Modal && typeof L.Modal.opened==='function' &&
                L.Modal.opened()===false)return;
              rows.forEach(function(x) {
                var file=x.file,season=metadata[file.season],
                  episode=season && Array.isArray(season.episodes) ?
                    season.episodes.filter(function(ep){
                      return Number(ep.episode_number)===Number(file.episode);
                    })[0] : null;
                if(!episode)return;
                if(episode.name) {
                  file.title=file.episode+' / '+episode.name;
                  file.fname=episode.name;
                  var title=x.item.find('.torrent-serial__title');
                  if(title && typeof title.text==='function')title.text(episode.name);
                }
                if(episode.air_date) {
                  var air=episode.air_date;
                  try{
                    if(L.Utils && typeof L.Utils.parseTime==='function')
                      air=L.Utils.parseTime(episode.air_date).full || air;
                  }catch(ignore){}
                  file.air_date=air;
                  var date=x.item.find('.torrent-serial__line span').last();
                  // Stock Lampa uses "Сезон - N | Выход - DD.MM.YYYY".
                  if(date && typeof date.text==='function')
                    date.text('Выход - '+air);
                }
                if(number(episode.runtime)>0 && file.timeline &&
                  !number(file.timeline.duration)) {
                  file.timeline.duration=number(episode.runtime)*60;
                  if(file.timeline.time>0)file.timeline.percent=Math.min(100,
                    Math.round(file.timeline.time/file.timeline.duration*100));
                }
                var still=episode.still_path || episode.img;
                if(still) {
                  var imageUrl=still;
                  if(episode.still_path && L.Api && typeof L.Api.img==='function')
                    imageUrl=L.Api.img(episode.still_path);
                  if(typeof imageUrl==='string' && imageUrl.length && 
                    !/^(javascript|data):/i.test(imageUrl)) {
                    file.img=imageUrl;
                    file.thumbnail=imageUrl;
                    var img=x.item.find('img');
                    if(img && img.length && typeof img.attr==='function'){
                      // Keep Lampa's lazy image behavior: don't download every
                      // still for 100-episode seasons before scrolling.
                      var alreadyVisible=!!img.attr('src');
                      img.attr('data-src',imageUrl);
                      // If visible already (the placeholder loaded first),
                      // replace its src immediately, without scrolling.
                      if(alreadyVisible)img.attr('src',imageUrl);
                    }
                  }
                }
              });
            });
          }catch(ignore){}
        }
      }
      // After NUM synchronously injects season tabs, focus the saved episode.
      if(saved && L.Modal.scroll && L.Modal.scroll()) {
        try{
          var scroll=L.Modal.scroll(),viewport=scroll.render();
          L.Controller.collectionFocus(saved.item,viewport);
          if(typeof scroll.update==='function')scroll.update(saved.item,true);
        }catch(ignore){}
      }
      return true;
    }catch(e){
      // Never leave a blank fast picker on an exceptional WebView: close our
      // own modal before falling back to the original Lampa selector.
      if(modalOpened){
        cancelFastTorrentPreload();activeLaunch=null;
        enrichmentClosed=true;
        try{L.Modal.close();}catch(ignore){}
        try{L.Listener.send('torrent_file',{type:'list_close'});}catch(ignore){}
      }
      return false;
    }
  }
  function nativeTorrentSelectorAllowed() {
    // Native Torrent.open() on Android with external torrent-client mode
    // calls Android.playHash(), bypassing the file picker entirely.
    if(L.Platform && typeof L.Platform.is==='function' &&
      L.Platform.is('android')) {
      try{
        if(!L.Storage || !L.Storage.field ||
          !L.Storage.field('internal_torrclient'))return false;
      }catch(ignore){return false;}
    }
    return !!(L.Torrent && typeof L.Torrent.open==='function' &&
      L.Modal && L.Controller && typeof L.Controller.collectionFocus==='function');
  }
  function resumeTorrent(card,rec) {
    if (!rec || rec.source_kind!=='torrent') return failResumeLoading('Источник пока не поддерживается');
    var recipe=rec.source_recipe || {}, hash=str(recipe.infohash).toUpperCase();
    if (!/^([0-9A-F]{40}|[A-Z2-7]{32})$/.test(hash) ||
      !L.Torserver || !L.Torserver.files || !L.Torserver.stream || !L.Torserver.parse ||
      !L.Timeline || !L.Timeline.view || !L.Player || !L.Player.play || !L.Player.playlist) {
      return failResumeLoading('Плеер или TorrServer не поддерживает восстановление');
    }
    // TorrServer /torrents may accept a magnet before its file_stats are ready.
    // A second user click used to work because it allowed time for metadata.
    // Keep exactly one in-flight recovery; delays are bounded and cancellable.
    if (torrentResumeJob) {
      if (Date.now()-torrentResumeJob.startedAt<12000) return;
      cancelTorrentResume();
    }
    var job={startedAt:Date.now(),account:state.userId,cancelled:false,timer:null};
    torrentResumeJob=job;
    function alive(){return !STOPPED && !job.cancelled && torrentResumeJob===job &&
      job.account===state.userId;}
    function finishJob(){
      if (!alive()) return false;
      if (job.timer) {clearTimeout(job.timer);job.timer=null;}
      torrentResumeJob=null;
      job.cancelled=true;
      return true;
    }
    function delay(ms,fn) {
      if (!alive()) return;
      if (job.timer) clearTimeout(job.timer);
      job.timer=setTimeout(function(){
        job.timer=null;
        if (alive()) fn();
      },ms);
    }
    // Two reads of an already cached torrent before attempting hash-only add.
    function readFiles(afterAdd,attempt) {
      if (!alive()) return;
      readCachedTorrentFiles(hash,function(err,response){
        if (!alive()) return; // Ignore late callbacks after a new request/logout.
        var items=response && (response.file_stats || response.files);
        if (!err && Array.isArray(items) && items.length) {
          if (finishJob()) launch(response);
          return;
        }
        if (!afterAdd) {
          if (attempt===0) return delay(550,function(){readFiles(false,1);});
          // Adding may fail when the hash already exists. Retry reads regardless.
          return torHash(hash,recipe,function(){
            delay(500,function(){readFiles(true,0);});
          });
        }
        var intervals=[700,1200,2200,3400];
        if (attempt<intervals.length)
          return delay(intervals[attempt],function(){readFiles(true,attempt+1);});
        if (finishJob()) failResumeLoading('Не удалось загрузить файлы торрента. Проверьте TorrServer');
      });
    }
    readFiles(false,0);
    function launch(response) {
      var files=(response.file_stats || response.files || []).slice();
      var formats=/\.(mkv|mp4|avi|mov|m4v|ts|m2ts|wmv|mpg|mpeg|vob)$/i;
      files=files.filter(function(file){return formats.test(str(file.path));});
      if(!files.length)return failResumeLoading('В раздаче нет видеофайлов');
      // Native Lampa renders exactly the same file cards as the Torrent
      // section; a saved episode is focused when torrent_file:render arrives.
      // The one-file case uses Select because native Lampa autoplays it after
      // ten seconds, contrary to the user's explicit episode-picker intent.
      // Fast path reuses file_stats from the successful first TorrServer
      // request. It avoids Lampa.Torrent.open() re-fetch + 2000ms timer.
      if(files.length>1 && openFastTorrentFiles(card,rec,hash,files))return;
      // Compatibility path on older Lampa builds without Modal/Template.
      if(files.length>1 && nativeTorrentSelectorAllowed() &&
        openNativeTorrentFiles(card,rec,hash))return;

      if(!L.Select || typeof L.Select.show!=='function')
        return failResumeLoading('Список файлов недоступен в этой версии Lampa');
      files.sort(function(a,b){return normalPath(a.path).localeCompare(normalPath(b.path));});
      var playlist=[],selected=null;
      files.forEach(function(file){
        try{
          var parsed=L.Torserver.parse({movie:card,files:files,
            filename:file.path_human||file.path,path:file.path});
          if(!parsed || !parsed.hash)return;
          var road=L.Timeline.view(parsed.hash,{card:card,
            season:parsed.season,episode:parsed.episode})||{};
          if(typeof road.handler!=='function')return;
          var item={card:card,id:file.id,path:file.path,torrent_hash:hash,
            season:parsed.season,episode:parsed.episode,
            url:L.Torserver.stream(file.path,hash,file.id),
            timeline:{hash:parsed.hash,handler:road.handler,
              time:number(road.time),duration:number(road.duration),
              percent:number(road.percent)}};
          playlist.push(item);
          var pathMatches=normalPath(file.path)===normalPath(recipe.file_path);
          if(pathMatches && (Number(file.id)===Number(recipe.file_index)||!selected))
            selected=item;
        }catch(ignore){}
      });
      if(!playlist.length)return failResumeLoading('Не удалось разобрать список файлов');
      if(!selected) {
        var match=str(rec.episode_key).match(/^s(\d+):e(\d+)$/);
        for(var i=0;match && i<playlist.length;i++){
          if(number(playlist[i].season)===Number(match[1]) &&
            number(playlist[i].episode)===Number(match[2])) {
            selected=playlist[i];break;
          }
        }
      }
      var options=playlist.map(function(file){
        var label=number(file.episode)>0 ?
          'С'+number(file.season)+' · Е'+number(file.episode) : str(file.path).split('/').pop();
        return {
          title:label,
          subtitle:str(file.path).split('/').pop(),
          selected:file===selected,
          onSelect:function(){
            var sec=0,dur=0;
            if(file===selected) {
              sec=number(rec.position_seconds);
              dur=number(rec.duration_seconds);
              if(rec.watched_state==='completed' ||
                (dur>0 && sec>=dur*0.9))sec=0;
            }
            file.timeline.time=Math.max(0,Math.round(sec));
            file.timeline.duration=Math.max(0,Math.round(dur))||file.timeline.duration;
            file.timeline.percent=file.timeline.duration ?
              Math.min(100,100*file.timeline.time/file.timeline.duration):0;
            staged={file:file,card:card,at:Date.now()};
            try {
              var opts={};Object.keys(file).forEach(function(k){opts[k]=file[k];});
              opts.playlist=playlist;opts.return_result=true;
              L.Player.play(opts);L.Player.playlist(playlist);
            }catch(ignore){note('Не удалось открыть плеер');}
          }
        };
      });
      L.Select.show({title:'Файлы торрента',items:options});
      finishResumeLoading();
    }
  }
  function status() {
    return {version:VERSION,ready:loaded,authenticated:!!state.auth,
      email:state.auth && state.auth.email || '',revision:state.revision,
      queued:state.outbox.length,hdrezkaQuarantined:hdrezkaQuarantine.length,device:state.deviceId,storage:storageMode,
      hdrezkaPilot:hdrezkaShadow.pilotEnabled(),hdrezkaActive:hdrezkaShadow.activeCloud(),
      capture:option('capture',true),autoNextComplete:option('auto_next_complete',true),
      platform:detectedPlatform(),player:devicePlayer(),
      busy:networkBusy,torrserver:torrStatus,
      realtime:rtState,lastRealtimeAt:rtLastEventAt,lastSyncAt:lastSuccessfulSync};
  }
  // Native Lampa and My Store recognize plugin source by the real Lampa. API usage.
  // Only update metadata of this own installation; never change other plugins.
  function registerIdentity() {
    if (!Lampa.Plugins || typeof Lampa.Plugins.get !== 'function') return;
    try {
      var installed = Lampa.Plugins.get() || [];
      var changed = false;
      for (var i = 0; i < installed.length; i++) {
        var item = installed[i];
        if (!item || !item.url) continue;
        var url = String(item.url);
        var githubRaw = /^https:\/\/raw\.githubusercontent\.com\/Alexgood321\/lampa-sync-pro\/[^/]+\/lampa-sync-pro\.js(?:[?#].*)?$/i.test(url);
        var jsdelivr = /^https:\/\/cdn\.jsdelivr\.net\/gh\/Alexgood321\/lampa-sync-pro@[^/]+\/lampa-sync-pro\.js(?:[?#].*)?$/i.test(url);
        var pages = /^https:\/\/Alexgood321\.github\.io\/lampa-sync-pro\/lampa-sync-pro\.js(?:[?#].*)?$/i.test(url);
        if (!githubRaw && !jsdelivr && !pages) continue;
        if (item.name !== 'Lampa Sync Pro') {
          item.name = 'Lampa Sync Pro'; changed = true;
        }
        if (item.author !== 'Alexgood321') {
          item.author = 'Alexgood321'; changed = true;
        }
        if (item.descr !== 'Синхронизация просмотра между устройствами (тестовая версия)') {
          item.descr = 'Синхронизация просмотра между устройствами (тестовая версия)';
          changed = true;
        }
      }
      if (changed && typeof Lampa.Plugins.save === 'function') Lampa.Plugins.save();
    } catch (e) {
      // Plugin metadata is optional; sync functionality must remain available.
    }
  }

  // Universal Sync fixed-account observation pilot. Source polling is opt-in.
  // CUB is authoritative; no separate plugin, playback changes or CUB writes.
  // The cloud delivery RPC is deliberately not called until its production
  // schema and binding have been approved/deployed. Local observations are
  // never treated as confirmed mappings or replayed as a bulk import.
  var universalFavorites=(function(){
    var KEY='lsp_universal_favorites_observation_v1',running=false,timer=null,last='off',lastAt=0,showWhenDone=false,startedAt=0,sourceJob=null;
    var INTERVAL=10*60*1000,SOURCE_LIMIT=180000,CUB_LIMIT=20000,RETRY_BUSY=15000,RETRY_CONTEXT=60000,HISTORY_INTERVAL=300000;
    function bounded(job,ms,code){
      return new Promise(function(resolve,reject){
        var settled=false,t=setTimeout(function(){if(!settled){settled=true;reject(Error(code));}},ms);
        Promise.resolve(job).then(function(v){if(!settled){settled=true;clearTimeout(t);resolve(v);}},function(e){if(!settled){settled=true;clearTimeout(t);reject(e);}});
      });
    }
    function context(){
      var a=win.LampaHDRezkaUniversal,p=L.Account&&L.Account.Permit;
      if(STOPPED||!state.auth||!validUUID(state.userId)||!validUUID(state.deviceId)||
          !a||a.version!==1||typeof a.context!=='function'||typeof a.scan!=='function'||
          !p||!p.sync||!p.user||!p.profile||!p.token||!L.Account.Api||typeof L.Account.Api.load!=='function')return null;
      var c=a.context(),uid=String(p.user.id||''),profile=String(p.profile.id==null?'':p.profile.id);
      if(!c||typeof c.scope!=='string'||!c.scope||c.scope.length>1024||
          !/^[A-Za-z0-9_-]{1,80}$/.test(uid)||!/^[A-Za-z0-9_-]{1,80}$/.test(profile))return null;
      return {owner:state.userId,device:state.deviceId,cubUser:uid,cubProfile:profile,sourceScope:c.scope,
        session:p.token,adapter:a};
    }
    function binding(c){return [c.owner,c.device,c.cubUser,c.cubProfile,c.sourceScope];}
    function same(c){
      var n=context();
      return !!n&&n.session===c.session&&n.adapter===c.adapter&&JSON.stringify(binding(n))===JSON.stringify(binding(c));
    }
    function read(){
      var raw=win.localStorage.getItem(KEY);
      if(raw===null)return null;
      var d=JSON.parse(raw);
      if(!d||d.v!==1||!Array.isArray(d.binding)||d.binding.length!==5||typeof d.enabled!=='boolean'||
          !Array.isArray(d.members)||d.members.length>20000||!Array.isArray(d.pending)||d.pending.length>20000||
          typeof d.baseline!=='boolean'||!Number.isSafeInteger(d.revision)||d.revision<0)throw Error('journal_invalid');
      var seen=Object.create(null),pending=Object.create(null);
      d.members.forEach(function(id){
        if(typeof id!=='string'||!/^[1-9]\d{0,11}$/.test(id)||seen[id])throw Error('journal_invalid');seen[id]=true;
      });
      d.pending.forEach(function(x){
        if(!x||!seen[x.sourceId]||pending[x.sourceId]||typeof x.title!=='string'||x.title.length>200||
            typeof x.year!=='string'||typeof x.kind!=='string')throw Error('journal_invalid');
        pending[x.sourceId]=true;
      });
      return d;
    }
    function saveJournal(d){
      var raw=JSON.stringify(d);
      if(raw.length>4000000)throw Error('journal_limit');
      win.localStorage.setItem(KEY,raw);
      if(win.localStorage.getItem(KEY)!==raw)throw Error('journal_write_failed');
    }
    function clearTimer(){if(timer)clearTimeout(timer);timer=null;}
    function schedule(delay){
      clearTimer();
      if(STOPPED)return;
      var d;try{d=read();}catch(ignore){last='journal_invalid';return;}
      if(d&&d.enabled)timer=setTimeout(function(){timer=null;scan(false);},delay==null?INTERVAL:delay);
      // Ensure the independent history timer exists; never reset its deadline
      // merely because the favorites scan completed or failed.
      ensureHistorySchedule();
    }
    function errorCode(e){
      var s=String(e&&e.message||'source_error');
      return /^[a-z_]{1,60}$/.test(s)?s:'source_error';
    }

    // Exact parity with the tested pure delivery and readback adapters.
    /* UNIVERSAL_READ_BEGIN */
function createReadAdapters(){
 "use strict";
 const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
 const n=(x,max=Number.MAX_SAFE_INTEGER)=>{if(typeof x==="string"&&/^(0|[1-9]\d{0,15})$/.test(x))x=Number(x);return Number.isSafeInteger(x)&&x>=0&&x<=max?x:null;};
 const pos=x=>{const v=n(x);return v!==null&&v>0?v:null;};
 const fail=code=>{throw Error(code);};
 function parse(raw){
   if(typeof raw==="string"){if(raw.length>4000000)fail("response_limit");try{raw=JSON.parse(raw.replace(/^\uFEFF/,""));}catch(_){fail("invalid_json");}}
   if(!obj(raw)||raw.success===false||raw.secuses===false)fail("invalid_response");
   return raw;
 }
 function kp(raw){const r=parse(raw);if(n(r.status)!==200)fail("provider_rejected");return r;}
 function page(raw,list,wanted,knownCount=null){
   const r=kp(raw),p=r.pagination;
   if(!Array.isArray(r[list])||!obj(p))fail("pagination_unverified");
   const reported=n(p.total,20000),current=pos(p.current),size=pos(p.perpage);
   // Folder lists have an independently declared cardinality. Some versions
   // of the bookmark endpoint omit total_items. Do not invent a history count.
   const supplied=p.total_items!==undefined&&p.total_items!==null;
   const count=supplied?n(p.total_items,20000):knownCount;
   if(reported===null||current!==wanted||!size||size>1000||count===null||
      (knownCount!==null&&count!==knownCount))fail("pagination_invalid");
   const total=Math.ceil(count/size);
   // Accept total as page count or item count only when independently
   // corroborated by the count and exact per-page cardinality.
   if((reported!==total&&reported!==count&&!(count===0&&reported===1))||wanted>Math.max(1,total))fail("pagination_invalid");
   const expected=count===0?0:Math.min(size,count-(wanted-1)*size);
   if(r[list].length!==expected)fail("page_incomplete");
   return {rows:r[list],total,current,size,count,reported};
 }
 function kpItem(row){
   if(!obj(row)||!pos(row.id)||typeof row.type!=="string"||!row.type||row.type.length>40)fail("item_invalid");
   // Provider ID, never a TMDB ID; unsupported types remain unmapped.
   return {sourceId:String(pos(row.id)),providerType:row.type,mediaKey:null,mappingEvidence:"pending"};
 }
 function kpHistory(row){
   if(!obj(row)||!obj(row.item)||!obj(row.media)||!pos(row.media.id))fail("history_invalid");
   const item=kpItem(row.item);
   const counter=pos(row.counter),first=pos(row.first_seen),last=pos(row.last_seen);
   if(typeof row.deleted!=="boolean"||!counter||!first||!last||last<first)fail("history_identity_invalid");
   const episode=pos(row.media.number),season=n(row.media.snumber,10000);
   const time=n(row.time,86400),duration=n(row.media.duration,86400);
   return {...item,mediaId:String(pos(row.media.id)),counter,firstSeen:first,lastSeen:last,deleted:row.deleted,
     providerSeason:season,providerEpisode:episode,observedTime:time,observedDuration:duration,
     // History.time is not yet a verified playback checkpoint or completion.
     confirmedCheckpoint:false,eventIdentity:null};
 }
 // Card membership is different evidence from a playback checkpoint.
 // Preserve the strict history reader for future episode/timeline ingestion.
 function kpCardItem(row){
   if(!obj(row)||!pos(row.id)||! /^[1-9]\d{0,11}$/.test(String(pos(row.id))))return {sourceId:null,providerType:null,quarantined:true,reason:"item_identity_missing"};
   const t=typeof row.type==="string"&&/^[a-zA-Z0-9_-]{1,40}$/.test(row.type)?row.type.toLowerCase():"unknown";
   return {sourceId:String(pos(row.id)),providerType:t,mediaKey:null,mappingEvidence:"pending"};
 }
 function kpCardHistory(row){
   const item=kpCardItem(obj(row)?row.item:null);
   if(item.quarantined)return {...item,deleted:null,lastSeen:null};
   const flag=row.deleted;
   const deleted=flag===true||flag===1||flag==="1"||flag==="true"?true:
     flag===false||flag===0||flag==="0"||flag==="false"||!Object.prototype.hasOwnProperty.call(row,"deleted")?false:null;
   const first=pos(row.first_seen),last=pos(row.last_seen);
   const lastSeen=last&&last<=999999999999&&(!first||last>=first)?last:null;
   const media=obj(row.media)?row.media:{};
   // Missing/zero counter, first_seen, media ID and timing are not needed
   // for membership. Unknown explicit deletion markers are quarantined.
   return {...item,deleted,lastSeen,firstSeen:first,mediaId:pos(media.id)?String(pos(media.id)):null,
     counter:n(row.counter),providerSeason:n(media.snumber,10000),providerEpisode:pos(media.number),
     observedTime:n(row.time,86400),observedDuration:n(media.duration,86400),confirmedCheckpoint:false,eventIdentity:null,
     ...(deleted===null?{quarantined:true,reason:"deletion_marker_unknown"}:{})};
 }
 function folderList(raw){
   const r=kp(raw);if(!Array.isArray(r.items)||r.items.length>500)fail("folders_invalid");
   const seen=new Set(),out=[];
   for(const f of r.items){if(!obj(f)||!pos(f.id)||n(f.count,20000)===null||n(f.updated)===null)fail("folder_invalid");
     const id=String(pos(f.id));if(seen.has(id))fail("duplicate_folder");seen.add(id);out.push({id,count:n(f.count),updated:n(f.updated)});}
   return out.sort((a,b)=>a.id.localeCompare(b.id));
 }
 function guard(get,context,limit){
   if(typeof get!=="function"||typeof context!=="function")fail("transport_missing");
   const initial=context();if(!initial||typeof initial.scope!=="string"||!initial.scope||typeof initial.session!=="string"||!initial.session)fail("not_authorized");
   let calls=0;
   function check(){const c=context();if(!c||c.scope!==initial.scope||c.session!==initial.session)fail("scope_changed");}
   async function read(path,params){check();if(++calls>limit)fail("request_budget");let r;try{r=await get(path,params||{});}catch(_){fail("request_failed");}check();return r;}
   return {read,check,calls:()=>calls};
 }
 async function collectPages(read,path,list,normalize,opts={}){
   const max=opts.maxPages||20, perpage=opts.perpage||50;
   let first=null,all=[],seen=new Set(),signatures=[];
   function unique(rows){return rows.map(normalize);}
   function key(x){return list==="history"?JSON.stringify([x.sourceId,x.mediaId,x.firstSeen,x.lastSeen,x.counter]):x.sourceId;}
   for(let i=1;i<=max;i++){
     const p=page(await read(path,{page:i,perpage}),list,i,opts.knownCount==null?null:opts.knownCount);
     if(!first){first=p;if(p.total>max||p.count>2000)fail("scan_limit");}
     if(first.total!==p.total||first.count!==p.count||first.size!==p.size||first.reported!==p.reported)fail("scan_changed");
     const normalized=unique(p.rows);
     signatures.push(JSON.stringify(normalized));
     for(const x of normalized){const k=key(x);if(!opts.cardOnly&&seen.has(k))fail("duplicate_page_row");seen.add(k);all.push(x);}
     if(i===Math.max(1,p.total)){
       if(all.length!==p.count)fail("scan_incomplete");
       // Card-only imports can legitimately contain multiple history rows
       // for the same work. Re-read every page, including the final page.
       for(let j=1;j<=(opts.cardOnly?Math.max(1,p.total):1);j++){
         const again=page(await read(path,{page:j,perpage}),list,j,opts.knownCount==null?null:opts.knownCount);
         if(again.total!==first.total||again.count!==first.count||again.size!==first.size||again.reported!==first.reported||
            JSON.stringify(unique(again.rows))!==signatures[j-1])fail("scan_changed");
       }
       return all;
     }
   }
   fail("scan_limit");
 }
 async function kinoPubRead({get,context,selectedFolders=[],history=true,maxPages=20,historyMode="strict"}){
   if(!Array.isArray(selectedFolders)||selectedFolders.length>10||new Set(selectedFolders).size!==selectedFolders.length||
      selectedFolders.some(x=>typeof x!=="string"||!pos(x))||!Number.isInteger(maxPages)||maxPages<1||maxPages>20)fail("scan_options");
   if(!["strict","cards"].includes(historyMode))fail("scan_options");
   const cardOnly=historyMode==="cards",normalizeItem=cardOnly?kpCardItem:kpItem;
   const g=guard(get,context,cardOnly?500:80);
   const before=kp(await g.read("user")).user;
   if(!obj(before)||typeof before.username!=="string"||!before.username.trim()||before.username.length>250)fail("account_unverified");
   const folders=folderList(await g.read("bookmarks")),memberships=[];
   for(const id of selectedFolders){
     const f=folders.find(x=>x.id===id);if(!f)fail("folder_missing");
     if(f.count>2000)fail("scan_limit");
     const path="bookmarks/"+id,raw=kp(await g.read(path,{page:1,perpage:50}));
     if(!obj(raw.folder)||String(pos(raw.folder.id))!==id||!Array.isArray(raw.items))fail("folder_mismatch");
     let rows;
     if(obj(raw.pagination)&&raw.items.length!==f.count){
       rows=await collectPages(async(p,q)=>{const r=kp(await g.read(p,q));if(!obj(r.folder)||String(pos(r.folder.id))!==id)fail("folder_mismatch");return r;},path,"items",normalizeItem,{maxPages,knownCount:f.count,cardOnly});
     }else{
       // Documentation also describes an unpaginated folder result. Count and a
       // second read are required; never infer completeness from a short page.
       rows=raw.items.map(normalizeItem);
       const second=kp(await g.read(path,{page:1,perpage:50}));
       if(!obj(second.folder)||String(pos(second.folder.id))!==id||!Array.isArray(second.items)||
          JSON.stringify(second.items.map(normalizeItem))!==JSON.stringify(rows))fail("scan_changed");
     }
     if(rows.length!==f.count||!cardOnly&&new Set(rows.map(x=>x.sourceId)).size!==rows.length)fail("folder_incomplete");
     for(const item of rows)memberships.push({folderId:id,...item});
   }
   const observations=history?await collectPages(g.read,"history","history",cardOnly?kpCardHistory:kpHistory,{maxPages,cardOnly}):[];
   if(JSON.stringify(folderList(await g.read("bookmarks")))!==JSON.stringify(folders))fail("scan_changed");
   const after=kp(await g.read("user")).user;
   if(!obj(after)||before.username!==after.username||before.reg_date!==after.reg_date)fail("scope_changed");
   g.check();
   // No username, token, raw provider body, media URL, or inferred history event.
   return {status:"observed",accountStableDuringRead:true,folders,memberships,history:observations,historyMode,requests:g.calls(),
     authoritativeSnapshot:false,productionWrite:false};
 }
 function hdFavoritesPage(input){
   // Contract for HDRezka's own DOM adapter. No HTML/network code here; the
   // caller must prove authenticated account and raw cardinality independently.
   if(!obj(input)||input.authenticated!==true||input.accountVerified!==true||input.collectionMarker!==true||
      typeof input.categoryId!=="string"||!pos(input.categoryId)||!pos(input.page)||
      n(input.expectedCount,20000)===null||typeof input.next!=="boolean"||
      !Array.isArray(input.items)||n(input.rawCount,20000)!==input.items.length)fail("hd_page_unverified");
   const rows=input.items.map(x=>{
     if(!obj(x)||!pos(x.filmId)||x.filmIdVerified!==true)fail("hd_identity_unverified");
     return {sourceId:String(pos(x.filmId)),mediaKey:null,mappingEvidence:"pending"};
   });
   if(new Set(rows.map(x=>x.sourceId)).size!==rows.length)fail("duplicate_page_row");
   return {categoryId:input.categoryId,page:pos(input.page),expectedCount:n(input.expectedCount),next:input.next,rows};
 }
 function hdContinue(input){
   if(!obj(input)||input.authenticated!==true||input.accountVerified!==true||input.resumeMarker!==true||
      !Array.isArray(input.items)||n(input.rawCount,20000)!==input.items.length)fail("hd_resume_unverified");
   return input.items.map(x=>{
     if(!obj(x)||!pos(x.filmId)||x.filmIdVerified!==true||typeof x.watched!=="boolean")fail("hd_identity_unverified");
     // Display labels are not provider IDs or verified TMDB episode mapping.
     return {sourceId:String(pos(x.filmId)),seasonLabel:pos(x.seasonLabel),episodeLabel:pos(x.episodeLabel),
       observedWatchedMarker:x.watched,observedTime:null,confirmedCheckpoint:false,eventIdentity:null};
   });
 }
 function cubDump(raw){
   const r=parse(raw);const version=n(r.version);
   if(version===null||!Array.isArray(r.bookmarks)||r.bookmarks.length>10000)fail("cub_dump_invalid");
   return {version,rows:r.bookmarks};
 }
 // Lampa Card extends series with movie-shaped aliases (title,
 // original_title, release_date). Utils.clearCard persists both sets.
 // Only remove aliases proved equal to the canonical series fields.
 // Do not mutate caller-owned cards or guess a provider namespace.
 function normalizeCardShape(input){
   if(!obj(input))return {card:null,kind:"",conflict:true,mirrored:false};
   const card={...input},has=x=>typeof x==="string"&&x.trim().length>0;
   const equal=(a,b)=>has(a)&&has(b)&&a.normalize("NFKC").trim()===b.normalize("NFKC").trim();
   const explicit=[card.media_type,card.type].filter(x=>["tv","movie"].includes(x));
   const wrong=()=>({card:null,kind:"",conflict:true,mirrored:false});
   if(explicit.length===2&&explicit[0]!==explicit[1])return wrong();
   if(card.media_type&& !["tv","movie"].includes(card.media_type))return wrong();
   const hasTv=has(card.original_name)||has(card.first_air_date)||explicit.includes("tv");
   let mirrored=false;
   if(hasTv){
     if(explicit.includes("movie"))return wrong();
     for(const [alias,canonical] of [["original_title","original_name"],["release_date","first_air_date"],["title","name"]]){
       if(!has(card[alias]))continue;
       if(equal(card[alias],card[canonical])){delete card[alias];mirrored=true;continue;}
       if(alias==="title"&&!has(card[canonical]))continue;
       return wrong();
     }
     return {card,kind:has(card.original_name)?"tv":"",conflict:false,mirrored};
   }
   if(has(card.name))return wrong();
   return {card,kind:has(card.original_title)?"movie":"",conflict:false,mirrored};
 }
 function targetReadback(raw,mediaKey,group,expected,options){
   const m=typeof mediaKey==="string"&&mediaKey.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
   if(!m||!["book","wath","history","like"].includes(group))return {state:"unknown"};
   let d;try{d=cubDump(raw);}catch(_){return {state:"unknown"};}
   let matches=0;
   const conflict=(reason,detail)=>({state:"conflict",version:d.version,reason,...(detail?{detail}:{} )});
   const norm=x=>typeof x==="string"?x.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\p{N}]/gu,""):"";
   const canonical=normalizeCardShape(expected);
   if(!canonical.conflict&&canonical.card)expected=canonical.card;
   const legacy=(group==="history"||group==="book"&&options&&options.legacyBook===true)&&!canonical.conflict&&obj(expected)&&String(expected.id)===m[2]&&expected.source==="tmdb";
   const tv=m[1]==="tv",orig=tv?"original_name":"original_title",local=tv?"name":"title",date=tv?"first_air_date":"release_date";
   function legacyDetail(card){
     if(!legacy||!obj(card)||![undefined,null,"","tmdb","cub"].includes(card.source))return "readback_conflict_legacy";
     const other=tv?"original_title":"original_name",otherDate=tv?"release_date":"first_air_date";
     if(card[other]||card[otherDate]||card.media_type&&card.media_type!==m[1]||card.type&&["movie","tv"].includes(card.type)&&card.type!==m[1])return "readback_conflict_legacy_kind";
     const year=String(card[date]||"").slice(0,4),wanted=String(expected[date]||"").slice(0,4);
     const oldOriginal=norm(card[orig]),wantedOriginal=norm(expected[orig]),oldLocal=norm(card[local]),wantedLocal=norm(expected[local]);
     const exactOriginal=oldOriginal.length>=3&&oldOriginal===wantedOriginal;
     const exactLocal=oldLocal.length>=3&&oldLocal===wantedLocal;
     const known=["tmdb","cub"].includes(card.source);
     if(!/^(18|19|20)\d{2}$/.test(year)||! /^(18|19|20)\d{2}$/.test(wanted)){
       // Only an explicitly typed known namespace plus two distinct exact
       // titles can recover a missing date. Never assume a date for unknown source.
       if(!card[date]&&known&&exactOriginal&&exactLocal&&wantedOriginal!==wantedLocal&&
         (card.media_type===m[1]||card.type===m[1]))return "";
       return "readback_conflict_legacy_year_missing";
     }
     if(year!==wanted)return "readback_conflict_legacy_year";
     if(oldOriginal)return exactOriginal?"":"readback_conflict_legacy_original";
     if(known&&exactLocal)return "";
     return oldLocal?"readback_conflict_legacy_local":"readback_conflict_legacy_title_missing";
   }
   for(const row of d.rows){
     if(!obj(row)||typeof row.type!=="string"||!row.type||!["string","number"].includes(typeof row.card_id)||!String(row.card_id).trim())return {state:"unknown"};
     let card=row.data;
     if(typeof card==="string"){try{card=JSON.parse(card);}catch(_){card=null;}}
     function alias(x){if(!["string","number"].includes(typeof x)||!String(x).trim())return "";const v=Number(x);return Number.isSafeInteger(v)&&v>0?String(v):"";}
     const id=String(row.card_id),embedded=alias(card&&card.id);
     if(id!==m[2]&&alias(row.card_id)!==m[2]&&embedded!==m[2]){
       if(!/^[1-9]\d{0,11}$/.test(id)&&(!obj(card)||!["string","number"].includes(typeof card.id)||!String(card.id).trim()))return {state:"unknown"};
       continue;
     }
     if(id!==m[2]||!obj(card)||String(card.id)!==m[2])return conflict("readback_conflict_alias");
     const shape=normalizeCardShape(card);
     if(shape.conflict)return conflict("readback_conflict_type","readback_conflict_legacy_kind");
     card=shape.card;
     const kind=shape.kind;
     if(kind&&kind!==m[1])return conflict("readback_conflict_type");
     if(shape.mirrored&&legacy){
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_legacy",why);
     }
     if(!["tmdb","cub"].includes(card.source)){
       if(![undefined,null,""].includes(card.source))return conflict("readback_conflict_source");
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_legacy",why);
     }else if(kind!==m[1]){
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_type",why);
     }
     if(legacy&&(card.media_type&&card.media_type!==m[1]||card.type&&["movie","tv"].includes(card.type)&&card.type!==m[1]))return conflict("readback_conflict_type");
     if(row.type===group)matches++;
   }
   return matches>1?conflict("readback_conflict_duplicate"):{state:matches===1?"present":"absent",version:d.version};
 }
 async function cubProbe({get,context,cardKey=null,timeline=false}){
   if(cardKey!==null&&(typeof cardKey!=="string"||!/^(movie|tv)_[1-9]\d{0,11}$/.test(cardKey)))fail("card_key_invalid");
   const g=guard(get,context,4);
   const d=cubDump(await g.read("bookmarks/dump",{dataType:"text"}));
   const groups={book:0,wath:0,history:0,like:0,other:0};
   for(const row of d.rows){if(!obj(row)||typeof row.type!=="string")fail("cub_row_invalid");groups[Object.prototype.hasOwnProperty.call(groups,row.type)?row.type:"other"]++;}
   const h=parse(await g.read("history/list?page=1&group=card"));
   if(!Array.isArray(h.history)||h.history.length>1000)fail("cub_history_invalid");
   let episodeRows=0,timeRows=0;
   for(const row of h.history){if(!obj(row))fail("cub_history_row");if(pos(row.season)&&pos(row.episode))episodeRows++;if(row.watched_at!==undefined&&row.watched_at!==null)timeRows++;}
   let cardHistory=null,timelineCount=null;
   if(cardKey){const r=parse(await g.read("history/card?card_id="+cardKey));if(!Array.isArray(r.history)||r.history.length>1000)fail("cub_card_history_invalid");cardHistory=r.history.length;}
   if(timeline){const r=parse(await g.read("timeline/dump",{dataType:"text"}));if(!obj(r.timelines)||Object.keys(r.timelines).length>20000)fail("cub_timeline_invalid");timelineCount=Object.keys(r.timelines).length;}
   g.check();
   return {version:d.version,bookmarks:d.rows.length,groups,historyFirstPage:h.history.length,historyTotal:n(h.total),historyEpisodeRows:episodeRows,historyDateRows:timeRows,cardHistory,timelineCount,productionWrite:false};
 }
 return Object.freeze({kinoPubRead,hdFavoritesPage,hdContinue,normalizeCardShape,targetReadback,cubProbe});
}
    /* UNIVERSAL_READ_END */
    /* UNIVERSAL_DELIVERY_BEGIN */
function createExecutor(readback,normalize){
 "use strict";
 const bounded=(v,max=128)=>typeof v==="string"&&v.length>0&&v.length<=max&&/^[A-Za-z0-9_.:-]+$/.test(v);
 const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
 const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
 const text=(x,max)=>typeof x==="string"&&x.trim().length>0&&x.length<=max;
 function sanitize(card,media){
   const m=typeof media==="string"&&media.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
   if(!m||!obj(card)||card.source!=="tmdb"||String(card.id)!==m[2])return null;
   const shape=normalize(card);
   if(shape.conflict||shape.kind!==m[1])return null;
   card=shape.card;
   const tv=m[1]==="tv",primary=tv?"name":"title",original=tv?"original_name":"original_title",date=tv?"first_air_date":"release_date";
   if(!text(card[primary],250)||!text(card[original],250)||!text(card[date],10)||!/^\d{4}-\d{2}-\d{2}$/.test(card[date])||
       (tv?card.original_title:card.original_name))return null;
   const out={id:Number(m[2]),source:"tmdb",[primary]:card[primary],[original]:card[original],[date]:card[date]};
   for(const k of ["poster_path","backdrop_path"]){if(typeof card[k]==="string"&&/^\/[A-Za-z0-9_.-]{1,200}$/.test(card[k]))out[k]=card[k];}
   return out;
 }
 async function deliver({queue,cub,context,binding,card,media,group="book",worker,enabled=false,capabilityVerified=false,legacyHistoryVerified=false,legacyBookVerified=false}){
   // Isolated pilot only. Actual caller must prove binding/mapping and validate
   // the capabilities on this profile. No automatic history or reverse writer.
   if(enabled!==true||capabilityVerified!==true||(group!=="book"&&!(group==="history"&&legacyHistoryVerified===true)))return {status:"disabled",posted:false};
   if(!obj(binding)||!uuid(binding.owner)||!bounded(binding.target)||!bounded(binding.cubAccount)||!bounded(binding.cubProfile)||!uuid(worker)||
      typeof queue!=="function"||!obj(cub)||typeof cub.dump!=="function"||typeof cub.add!=="function"||typeof context!=="function")
     return {status:"invalid_binding",posted:false};
   const safe=sanitize(card,media);if(!safe)return {status:"invalid_card",posted:false};
   function ctx(){try{return context();}catch(_){return null;}}
   const initial=ctx();
   if(!initial||initial.owner!==binding.owner||initial.target!==binding.target||initial.cubAccount!==binding.cubAccount||
       initial.cubProfile!==binding.cubProfile||!text(initial.sessionEpoch,256))return {status:"scope_changed",posted:false};
   function same(){const c=ctx();return !!c&&["owner","target","cubAccount","cubProfile","sessionEpoch"].every(k=>c[k]===initial[k]);}
   let fence=null,posted=false;
   const result=status=>({status,posted});
   async function step(action,extra={}){
     if(!same())throw Error("scope_changed");
     const r=await queue({action,target:binding.target,group,media,worker,fence,...extra});
     if(!same())throw Error("scope_changed");
     if(!obj(r)||typeof r.status!=="string")throw Error("queue_unknown");
     return r;
   }
   async function observe(){
     if(!same())throw Error("scope_changed");
     let raw;try{raw=await cub.dump();}catch(e){if(!same())throw Error("scope_changed");return {state:"unknown",reason:e&&e.message==="cub_read_timeout"?"readback_timeout":"readback_dump_failed"};}
     if(!same())throw Error("scope_changed");
     return readback(raw,media,group,safe,legacyBookVerified?{legacyBook:true}:undefined);
   }
   function validRevision(v){return Number.isSafeInteger(v)&&v>=0;}
   try{
     const claim=await step("claim");
     if(claim.status!=="leased")return result(claim.status);
     if(!Number.isSafeInteger(claim.fence)||claim.fence<1)return result("queue_unknown");
     fence=claim.fence;
     const before=await observe();
     if(!["present","absent"].includes(before.state)||!validRevision(before.version)){
       const reason=before.state==="conflict"?(group==="history"||legacyBookVerified?before.detail||before.reason||"readback_conflict":"readback_conflict"):before.reason||
         (["present","absent"].includes(before.state)?"readback_revision_invalid":"readback_unknown");
       let deferred=false;
       if(group==="history"){
         try{const r=await step("defer",{observation:reason});deferred=r.status==="deferred";}catch(_){if(!same())throw Error("scope_changed");}
       }
       return {...result("readback_blocked"),reason,deferred};
     }
     if(before.state==="present"){
       const receipt=await step("observe",{revision:before.version,observation:"present"});
       return result(receipt.status==="confirmed"&&receipt.fence===fence?"confirmed":"unconfirmed");
     }
     const armed=await step("arm",{revision:before.version,observation:"absent"});
     if(armed.status!=="attempted"||armed.fence!==fence)return result("arm_unconfirmed");
     // Durable attempt must have committed before the only permitted POST.
     // Even if it times out, never send a second POST in this operation.
     if(!same())return result("scope_changed");
     posted=true;
     try{await cub.add({type:group,data:JSON.stringify(safe),card_id:safe.id,id:0});}catch(_){/* read back even on timeout */}
     if(!same())return result("scope_changed");
     const after=await observe();
     const finalObservation=after.state==="present"&&validRevision(after.version)&&after.version>=before.version?"present":
       ["absent","conflict"].includes(after.state)?after.state:"unknown";
     const receipt=await step("finish",{revision:validRevision(after.version)?after.version:null,observation:finalObservation});
     return result(finalObservation==="present"&&receipt.status==="confirmed"&&receipt.fence===fence?"confirmed":"uncertain");
   }catch(e){return result(e&&e.message==="scope_changed"?"scope_changed":posted?"uncertain":"unconfirmed");}
 }
 return Object.freeze({deliver,sanitize});
}
    /* UNIVERSAL_DELIVERY_END */
    /* UNIVERSAL_METADATA_BEGIN */
function createMetadataResolver(){
  function norm(v){
    return typeof v==="string"?v.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[\s.,:;!?«»“”"'()\[\]{}\-_–—]+/g,""):"";
  }
  function integer(v){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;}
  function yearOf(c,kind){return String(kind==="movie"?c.release_date||"":c.first_air_date||"").slice(0,4);}
  function origOf(c,kind){return norm(kind==="movie"?c.original_title:c.original_name);}
  function localOf(c,kind){return norm(kind==="movie"?c.title:c.name);}
  function cardId(c){return c&&/^[1-9]\d{0,11}$/.test(String(c.id))?String(c.id):null;}
  // A transliteration is not a contradiction. Compare only names in a
  // shared known script. Uncomparable names never count as positive evidence.
  function script(v){
    const latin=/[a-z\u00c0-\u024f]/i.test(v),cyr=/[\u0400-\u052f]/.test(v);
    return latin&&!cyr?"latin":cyr&&!latin?"cyrillic":"";
  }
  function enrichHistoryItem(item,detail){
    if(!item||!detail||detail.identityVerified!==true||detail.sourceId!==item.sourceId)return null;
    const k=["movie","tv"].includes(detail.kind)?detail.kind:"";
    const y=/^(18|19|20)\d{2}$/.test(detail.year||"")?detail.year:"";
    if(k&&item.kind&&k!==item.kind||y&&item.year&&y!==item.year)return null;
    return {...item,kind:item.kind||k,year:item.year||y};
  }
  async function resolve(item,detail,get,valid,report,allowAliasRecovery){
    function fail(code){if(typeof report==="function")report(code);return null;}
    if(!valid())return fail("scope_changed");
    if(!item||!detail||detail.identityVerified!==true||detail.sourceId!==item.sourceId)return fail("source_identity_missing");
    if(detail.imdbConflict!==false)return fail("imdb_conflict");
    if(detail.imdbId!==null)return fail("external_id_not_verified");
    if(!["movie","tv"].includes(item.kind)||!/^(18|19|20)\d{2}$/.test(item.year))return fail("source_type_year_missing");
    const original=norm(detail.originalTitle);
    const aliases=String(item.title||"").split(/\s*\/\s*/).map(s=>s.trim()).filter(Boolean);
    const localized=aliases.map(norm).filter(x=>x&&x!==original);
    if(!original||original.length<3||!aliases.length||aliases.length>4)return fail('source_title_missing');
    const queries=[detail.originalTitle.trim(),...aliases].filter((x,i,a)=>a.findIndex(y=>norm(y)===norm(x))===i);
    if(queries.length>4)return fail('search_limit');
    const hits=new Map(),alternate=new Map();
    let originalHit=false,aliasHit=false;
    const kind=item.kind;
    for(const q of queries){
      let pages=null,total=null,received=0;
      const seen=new Set(),matched=new Set();
      for(let page=1;page<=(pages===null?1:pages);page++){
        if(!valid())return fail("scope_changed");
        const r=await get("search/"+kind+"?query="+encodeURIComponent(q)+(kind==="movie"?"&year=":"&first_air_date_year=")+item.year+"&page="+page,norm(q)===original?"en-US":"ru-RU");
        if(!valid()||!r||!Array.isArray(r.results)||!integer(r.page)||r.page!==page||!integer(r.total_pages)||r.total_pages>3||
            !integer(r.total_results)||r.total_results>60||(r.total_results>0&&r.total_pages<1)||
            (pages!==null&&(pages!==r.total_pages||total!==r.total_results)))return fail('search_pagination_unverified');
        pages=r.total_pages;total=r.total_results;
        for(const row of r.results){
          const id=cardId(row);
          if(!id||seen.has(id))return fail('search_duplicate_or_invalid_id');
          seen.add(id);received++;
          if((row.source&&row.source!=="tmdb")||(row.media_type&&row.media_type!==kind))continue;
          if(yearOf(row,kind)!==item.year)continue;
          if(origOf(row,kind)!==original){
            if(allowAliasRecovery&&localized.includes(localOf(row,kind)))alternate.set(id,row);
            continue;
          }
          hits.set(id,row);matched.add(id);
        }
      }
      if(received!==total)return fail('search_incomplete');
      if(matched.size>1)return fail('multiple_exact_matches');
      if(norm(q)===original){if(matched.size!==1&&!allowAliasRecovery)return fail('original_not_found');originalHit=matched.size===1;}
      else if(matched.size===1)aliasHit=true;
    }
    if(!valid())return fail("scope_changed");
    const alternateRecovery=allowAliasRecovery&&hits.size===0&&alternate.size===1;
    if(hits.size===0&&!alternateRecovery)return fail(alternate.size>1?"multiple_exact_matches":"original_not_found");
    if(hits.size>1||allowAliasRecovery&&hits.size===1&&[...alternate.keys()].some(id=>!hits.has(id)))return fail("multiple_exact_matches");
    const [id,hit]=[...(alternateRecovery?alternate:hits)][0];
    const full=await get(kind+"/"+id+"?append_to_response=external_ids,credits,alternative_titles,translations","ru-RU");
    if(!valid()||!full||cardId(full)!==id||yearOf(full,kind)!==item.year||!alternateRecovery&&origOf(full,kind)!==original||
        (full.source&&full.source!=="tmdb")||(full.media_type&&full.media_type!==kind))return fail("details_disagree");
    // Search and details must agree on original title and year. The local
    // title is a separate check, not just another spelling of the original.
    const alt=full.alternative_titles;
    const names=[localOf(hit,kind),localOf(full,kind)];
    if(alt){
      const a=kind==="movie"?alt.titles:alt.results;
      if(Array.isArray(a))a.forEach(x=>{if(x&&x.iso_3166_1==="RU")names.push(norm(x.title));});
    }
    const translations=full.translations&&full.translations.translations;
    if(Array.isArray(translations))translations.forEach(x=>{
      if(x&&x.iso_639_1==="ru"&&x.data)names.push(norm(kind==="movie"?x.data.title:x.data.name));
    });
    const localMatch=localized.some(x=>names.includes(x));
    const altOriginal=[];
    if(alt){const a=kind==="movie"?alt.titles:alt.results;if(Array.isArray(a))a.forEach(x=>{if(x)altOriginal.push(norm(x.title));});}
    if(Array.isArray(translations))translations.forEach(x=>{if(x&&x.data)altOriginal.push(norm(kind==="movie"?x.data.title:x.data.name));});
    if(alternateRecovery&&(!localMatch||!altOriginal.includes(original)))return fail("original_not_found");
    const directors=Array.isArray(detail.directors)?detail.directors.map(norm).filter(Boolean):[];
    const crew=full.credits&&Array.isArray(full.credits.crew)?full.credits.crew.filter(x=>x&&x.job==="Director").flatMap(x=>[norm(x.name),norm(x.original_name)]).filter(Boolean):[];
    const directorMatch=directors.some(x=>crew.includes(x));
    const durationKnown=kind==="movie"&&integer(detail.runtime)&&detail.runtime>=20&&integer(full.runtime)&&full.runtime>=20;
    const runtimeMatch=durationKnown&&Math.abs(detail.runtime-full.runtime)<=2;
    // Reject contradictory independent metadata rather than falling back.
    const comparable=directors.some(d=>script(d)&&crew.some(n=>script(n)===script(d)));
    if(comparable&&!directorMatch)return fail("director_conflict");
    // A modest cut/version difference is not an identity contradiction when
    // both exact titles, exact year/type and the director independently agree.
    const cutMatch=allowAliasRecovery&&directorMatch&&localMatch&&!alternateRecovery&&(originalHit||aliasHit)&&durationKnown&&Math.abs(detail.runtime-full.runtime)<=Math.min(20,Math.max(3,Math.floor(full.runtime*.15)));
    if(durationKnown&&!runtimeMatch&&!cutMatch)return fail("runtime_conflict");
    // When a local search alias is not indexed, exact localized metadata
    // on the full card plus a matching duration can corroborate the unique
    // original-title search. An incomplete search or conflicting ID still fails.
    if(alternateRecovery){
      if(!directorMatch&&!runtimeMatch)return fail("corroboration_missing");
      return {card:full,kind:kind,media:"tmdb:"+kind+":"+id,method:"verified_alternate_title"};
    }
    if(!originalHit&&!(allowAliasRecovery&&aliasHit&&localMatch&&(runtimeMatch||directorMatch)))return fail("original_not_found");
    if(!(localMatch&&(aliasHit||runtimeMatch||cutMatch))&&!(directorMatch&&runtimeMatch))return fail("corroboration_missing");
    return {card:full,kind:kind,media:"tmdb:"+kind+":"+id,method:localMatch&&aliasHit?"original_local_year":localMatch&&runtimeMatch?"original_local_runtime":"original_director_runtime"};
  }
  return Object.freeze({resolve,enrichHistoryItem});
}
    /* UNIVERSAL_METADATA_END */
    var metadataResolver=createMetadataResolver();
    var cubReader=createReadAdapters(),cubExecutor=createExecutor(cubReader.targetReadback,cubReader.normalizeCardShape);
    var deliveryBusy=false,deliveryStatus='off',cloudCounts={},eligible=null,eligibleAt=0,eligibleContext=null,reviewCache=Object.create(null);
    function deliveryContext(c){
      if(!same(c))return false;
      try{var d=read();return !!d&&d.enabled&&d.deliveryEnabled===true&&JSON.stringify(d.binding)===JSON.stringify(binding(c));}catch(ignore){return false;}
    }
    function target(c){return 'cub:'+c.cubUser+':'+c.cubProfile;}
    function cloud(c,action,data,history){
      if(!same(c))return Promise.reject(Error('scope_changed'));
      return bounded(new Promise(function(resolve,reject){
        // Guard again after refresh. Never attach credentials for a new owner
        // to an in-flight call from a previous account.
        token(function(err,jwt){
          if(err||!jwt||!same(c)){reject(Error('cloud_auth'));return;}
          request('POST',history===true?'/rest/v1/rpc/lsp_us_history_v1':'/rest/v1/rpc/lsp_us_v1',{p_action:action,p_device:c.device,p_cub_user:c.cubUser,
            p_cub_profile:c.cubProfile,p_source:c.sourceScope,p_data:data||{}},jwt,function(e,r){
            if(e||!r||typeof r.status!=='string'){reject(Error('cloud_rpc_failed'));return;}
            if(!same(c)){reject(Error('scope_changed'));return;}resolve(r);
          });
        });
      }),18000,'cloud_timeout');
    }
    function tmdb(c,path,params){
      if(!same(c))return Promise.reject(Error('scope_changed'));
      var api=L.Api&&L.Api.sources&&L.Api.sources.tmdb;
      if(!api||typeof api.get!=='function')return Promise.reject(Error('tmdb_unavailable'));
      return bounded(new Promise(function(resolve,reject){
        try{api.get(path,params||{},function(data){if(!same(c))reject(Error('scope_changed'));else if(!data||typeof data!=='object')reject(Error('tmdb_failed'));else resolve(data);},
          function(){reject(Error('tmdb_failed'));});}catch(ignore){reject(Error('tmdb_failed'));}
      }),12000,'tmdb_timeout');
    }
    function canon(card,kind){
      if(!card||typeof card!=='object'||!['movie','tv'].includes(kind)||
          !/^[1-9]\d{0,11}$/.test(String(card.id))||(card.source&&card.source!=='tmdb')||
          (card.media_type&&card.media_type!==kind))return null;
      var media='tmdb:'+kind+':'+card.id;
      var safe=cubExecutor.sanitize(Object.assign({},card,{source:'tmdb'}),media);
      return safe?{media:media,card:safe}:null;
    }
    function validObserved(c,id){
      return deliveryContext(c)&&eligible&&eligible[id]===true&&eligibleContext&&same(eligibleContext)&&
        Date.now()>=eligibleAt&&Date.now()-eligibleAt<15*60*1000;
    }
    function snapshotSeed(raw,group){
      var v=raw&&raw.version;
      if(typeof v==='string'&&/^\d{1,16}$/.test(v))v=Number(v);
      if(!raw||!Number.isSafeInteger(v)||v<0||!Array.isArray(raw.bookmarks)||raw.bookmarks.length>10000||
          raw.success===false||raw.secuses===false)throw Error('cub_dump_invalid');
      var keys=Object.create(null);
      raw.bookmarks.forEach(function(r){
        if(!r||typeof r.type!=='string'||!['string','number'].includes(typeof r.card_id))throw Error('cub_dump_invalid');
        if(r.type!==(group||'book'))return;
        var card=r.data;
        if(typeof card==='string'){try{card=JSON.parse(card);}catch(ignore){card=null;}}
        if(!card||String(card.id)!==String(r.card_id)||!['tmdb','cub'].includes(card.source))return;
        var shape=cubReader.normalizeCardShape(card),kind=shape.conflict?'':shape.kind;
        // Do not seed mirrored series: their live pending deliveries must
        // obtain an explicit readback receipt, not a suppression from seed.
        if(shape.mirrored)return;
        if(kind&&/^[1-9]\d{0,11}$/.test(String(card.id)))keys['tmdb:'+kind+':'+card.id]=true;
      });
      return {revision:v,keys:Object.keys(keys)};
    }
    async function freshCub(c){
      var r=await bounded(L.Account.Api.load('bookmarks/dump',{dataType:'text'}),CUB_LIMIT,'cub_read_timeout');
      if(!same(c))throw Error('scope_changed');
      if(typeof r==='string'){if(r.length>4000000)throw Error('cub_dump_invalid');r=JSON.parse(r.replace(/^\uFEFF/,''));}
      return r;
    }
    async function seed(c,raw){
      var r=await cloud(c,'seed',snapshotSeed(raw));
      if(r.status!=='seeded')throw Error('cloud_'+r.status);
    }
    async function resolveExternal(c,item,validate,readEvidence,historyOnly){
      validate=validate||function(){return validObserved(c,item.sourceId);};readEvidence=readEvidence||c.adapter.evidence;
      if(!validate()||!readEvidence)return null;
      var detail=await bounded(readEvidence(item.sourceId),24000,'source_detail_timeout');
      if(!validate()||!detail||detail.sourceId!==item.sourceId)throw Error('source_member_unverified');
      if(historyOnly){
        var enriched=metadataResolver.enrichHistoryItem(item,detail);
        if(!enriched)return {detail:detail,match:null,identityConflict:true};
        item=enriched;
      }
      var ext=detail.imdbId;
      if(detail.identityVerified!==true||detail.imdbConflict!==false||!/^tt\d{7,12}$/.test(String(ext||'')))return {detail:detail,match:null};
      var found=await tmdb(c,'find/'+ext+'?external_source=imdb_id');
      if(!Array.isArray(found.movie_results)||!Array.isArray(found.tv_results))return {detail:detail,match:null};
      var list=found.movie_results.map(function(x){return {kind:'movie',card:x};}).concat(found.tv_results.map(function(x){return {kind:'tv',card:x};}));
      if(list.length!==1||!['movie','tv'].includes(item.kind)||list[0].kind!==item.kind)return {detail:detail,match:null};
      var first=canon(list[0].card,item.kind);if(!first)return {detail:detail,match:null};
      var exact=await tmdb(c,item.kind+'/'+first.card.id+'?append_to_response=external_ids');
      var full=canon(exact,item.kind),actual=exact.external_ids&&exact.external_ids.imdb_id;
      var date=full&&(full.card.release_date||full.card.first_air_date);
      if(!full||full.media!==first.media||actual!==ext||(!item.year&&!historyOnly)||(item.year&&String(date).slice(0,4)!==item.year)||
          !validate())return {detail:detail,match:null};
      return {detail:detail,match:full,externalId:ext};
    }
    function normTitle(t){return String(t||'').toLowerCase().replace(/ё/g,'е').replace(/[\s.,:;!?«»“”"'()\[\]{}\-_–—]+/g,'');}
    async function candidates(c,item,detail,validate){
      validate=validate||function(){return validObserved(c,item.sourceId);};
      if(!validate()||!['movie','tv'].includes(item.kind)||!item.year)return [];
      var titles=String(item.title||'').split(/\s*\/\s*/).concat(detail&&detail.originalTitle?[detail.originalTitle]:[]);
      var unique=[],wanted=[];
      titles.forEach(function(t){var n=normTitle(t);if(n&&!wanted.includes(n)&&unique.length<3){unique.push(t);wanted.push(n);}});
      var out=Object.create(null);
      for(var i=0;i<unique.length;i++){
        var result=await tmdb(c,'search/'+item.kind+'?query='+encodeURIComponent(unique[i])+
          (item.kind==='movie'?'&year=':'&first_air_date_year=')+item.year);
        if(!Array.isArray(result.results)||Number(result.total_pages)>5)continue;
        result.results.forEach(function(card){
          var m=canon(card,item.kind);if(!m)return;
          var d=m.card.release_date||m.card.first_air_date;
          var names=[m.card.title,m.card.name,m.card.original_title,m.card.original_name];
          if(String(d).slice(0,4)===item.year&&names.some(function(n){return wanted.includes(normTitle(n));}))out[m.media]=m;
        });
      }
      return Object.keys(out).slice(0,10).map(function(k){return out[k];});
    }
    function consume(c,sourceId){
      if(!deliveryContext(c))throw Error('scope_changed');
      var d=read();d.pending=d.pending.filter(function(x){return x.sourceId!==sourceId;});saveJournal(d);
    }
    async function enqueue(c,item,match,evidence,externalId){
      if(!validObserved(c,item.sourceId)||!match||!cubExecutor.sanitize(match.card,match.media))throw Error('mapping_unverified');
      var r=await cloud(c,'enqueue',{source_id:item.sourceId,media:match.media,evidence:evidence,external_id:externalId||null});
      if(!['pending','leased','attempted','uncertain','confirmed','suppressed'].includes(r.status))throw Error('cloud_'+r.status);
      consume(c,item.sourceId);return r.status;
    }
    async function drain(c){
      if(!deliveryContext(c))throw Error('scope_changed');
      var jobs=await cloud(c,'work');
      if(jobs.status!=='work'||!Array.isArray(jobs.items))throw Error('cloud_'+jobs.status);
      for(var i=0;i<Math.min(3,jobs.items.length);i++){
        var j=jobs.items[i],m=j&&typeof j.media_key==='string'&&j.media_key.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
        if(!m||!validObserved(c,j.source_id))continue;
        if(j.state==='uncertain'||j.state==='attempted'){
          // A lost/expired attempt may only reconcile positively; never retry POST.
          var old=await freshCub(c),r=cubReader.targetReadback(old,j.media_key,'book');
          if(j.state==='attempted')await cloud(c,'expire',{media:j.media_key});
          if(r.state==='present')await cloud(c,'reconcile',{media:j.media_key,revision:r.version,observation:'present'});
          continue;
        }
        var detail=await tmdb(c,m[1]+'/'+m[2]+'?append_to_response=external_ids');
        var match=canon(detail,m[1]);
        if(!match||match.media!==j.media_key||!validObserved(c,j.source_id))continue;
        function current(){
          return validObserved(c,j.source_id)?{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile,sessionEpoch:'same_live_context'}:null;
        }
        var result=await cubExecutor.deliver({enabled:true,capabilityVerified:true,group:'book',media:j.media_key,card:match.card,
          worker:c.device,binding:{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile},context:current,
          queue:async function(a){
            if(!current())throw Error('scope_changed');
            var q=await cloud(c,a.action,{media:a.media,fence:a.fence,revision:a.revision,observation:a.observation});
            if(a.action==='arm'&&q.status==='attempted'&&(!q.lease_until||Date.parse(q.lease_until)-Date.now()<10000))throw Error('lease_expired');
            return q;
          },
          cub:{dump:function(){if(!current())throw Error('scope_changed');return freshCub(c);},
            add:function(payload){if(!current())throw Error('scope_changed');return bounded(L.Account.Api.load('bookmarks/add',{},payload),10000,'cub_post_timeout');}}
        });
        deliveryStatus=result.status;
        if(result.status==='confirmed'&&same(c)&&L.Account.Bookmarks&&typeof L.Account.Bookmarks.update==='function')
          try{L.Account.Bookmarks.update();}catch(ignore){}
      }
      var status=await cloud(c,'status');if(status.counts&&typeof status.counts==='object')cloudCounts=status.counts;
    }
    async function processDelivery(c,raw){
      if(!deliveryContext(c))return;
      if(deliveryBusy)return;
      deliveryBusy=true;deliveryStatus='checking';
      try{
        if(!eligible||!eligibleContext||!same(eligibleContext)){deliveryStatus='source_proof_required';return;}
        await seed(c,raw);
        var d=read(),items=d.pending.filter(function(x){return validObserved(c,x.sourceId)&&(!reviewCache[x.sourceId]||Date.now()-reviewCache[x.sourceId].at>6*60*60*1000);}).slice(0,2);
        for(var i=0;i<items.length;i++){
          var item=items[i];
          try{
            var match=await resolveExternal(c,item);
            if(match&&match.match)await enqueue(c,item,match.match,'verified_external_id',match.externalId);
            else {
              var reason='source_identity_missing';
              var metadata=match&&match.detail&&await metadataResolver.resolve(item,match.detail,
                function(path,lang){return tmdb(c,path,{langs:lang||'ru-RU'});},function(){return validObserved(c,item.sourceId);},function(code){reason=code;});
              var verified=metadata&&canon(metadata.card,metadata.kind);
              if(verified&&verified.media===metadata.media&&validObserved(c,item.sourceId))
                await enqueue(c,item,verified,'matched_metadata',null);
              else {reviewCache[item.sourceId]={at:Date.now(),detail:match&&match.detail||null,reason:reason};deliveryStatus='review_required';}
            }
          }catch(e){reviewCache[item.sourceId]={at:Date.now(),detail:null,reason:errorCode(e)};deliveryStatus=errorCode(e);}
        }
        await drain(c);
        if(deliveryStatus==='checking')deliveryStatus='ready';
      }catch(e){deliveryStatus=errorCode(e);}
      finally{deliveryBusy=false;}
    }
    async function review(sourceId){
      if(running||deliveryBusy||historyBusy||historyJob)return note('Universal Sync: сверка выполняется');
      var c=context();if(!c||!validObserved(c,sourceId))return note('Universal Sync: включи доставку и выполни свежую сверку');
      var d=read(),item=d.pending.find(function(x){return x.sourceId===sourceId;});if(!item)return;
      deliveryBusy=true;note('Universal Sync: ищем соответствие TMDB');
      try{
        var detail=reviewCache[sourceId]&&reviewCache[sourceId].detail;
        if(!detail&&c.adapter.evidence){try{detail=(await bounded(c.adapter.evidence(sourceId),24000,'source_detail_timeout'));}catch(ignore){}}
        var choices=await candidates(c,item,detail);
        if(!choices.length)return note('Universal Sync: точное совпадение не найдено; запись не выполнена');
        if(!validObserved(c,sourceId))return;
        var rows=choices.map(function(m,i){return {title:(m.card.title||m.card.name)+' / '+(m.card.original_title||m.card.original_name)+' · '+item.year+' · TMDB '+m.card.id,index:i};});
        rows.unshift({title:'HDRezka: '+item.title});
        L.Select.show({title:'Universal Sync · Выбор соответствия TMDB',items:rows,onSelect:function(x){
          if(!x||!Number.isInteger(x.index)||!choices[x.index]||!validObserved(c,sourceId)||running||deliveryBusy||historyBusy||historyJob)return;
          var selected=choices[x.index];
          L.Select.show({title:'Подтвердить соответствие и добавить в CUB?',items:[{title:'Отмена'},{title:'Подтвердить: '+(selected.card.title||selected.card.name),approve:true}],
            onSelect:async function(a){
              if(!a||!a.approve||running||deliveryBusy||historyBusy||historyJob||!validObserved(c,sourceId))return;
              deliveryBusy=true;deliveryStatus='manual_mapping';
              try{
                await seed(c,await freshCub(c));await enqueue(c,item,selected,'manual_confirmed',null);await drain(c);
              }catch(e){deliveryStatus=errorCode(e);}
              finally{deliveryBusy=false;report();}
            }});
        }});
      }catch(e){deliveryStatus=errorCode(e);note('Universal Sync: '+deliveryStatus);}
      finally{deliveryBusy=false;}
    }
    function toggleDelivery(){
      if(running||deliveryBusy||historyBusy||historyJob)return note('Universal Sync: сверка уже выполняется');
      var c=context(),d;try{d=read();}catch(ignore){return note('Universal Sync: журнал недоступен');}
      if(!c||!d||!d.enabled||!d.baseline||!c.adapter.evidence||JSON.stringify(d.binding)!==JSON.stringify(binding(c)))
        return note('Universal Sync: сначала выполни базовую сверку с HDRezka 1.7.20');
      if(d.deliveryEnabled===true){
        d.deliveryEnabled=false;saveJournal(d);deliveryStatus='off';hCancel();
        cloud(c,'pause').catch(function(){});note('Universal Sync: доставка выключена');return;
      }
      L.Select.show({title:'Universal Sync · Включить доставку избранного в CUB',items:[{title:'Отмена'},{title:'Включить: только новые закладки, автоматическое точное сопоставление; спорные вручную',enable:true}],
        onSelect:async function(x){
          if(!x||!x.enable||running||deliveryBusy||historyBusy||sourceJob||historyJob||!same(c))return;
          deliveryBusy=true;note('Universal Sync: подключаем облачную очередь');
          try{
            var r=await cloud(c,'bind');if(r.status!=='bound')throw Error('cloud_'+r.status);
            await seed(c,await freshCub(c));
            var current=read();if(!current||!current.enabled||JSON.stringify(current.binding)!==JSON.stringify(binding(c))||!same(c))throw Error('scope_changed');
            current.deliveryEnabled=true;saveJournal(current);deliveryStatus='ready';
          }catch(e){deliveryStatus=errorCode(e);note('Universal Sync: '+deliveryStatus);}
          finally{deliveryBusy=false;}
          if(deliveryContext(c))scan(true);
        }});
    }


    /* UNIVERSAL_HISTORY_BEGIN */
function createHistoryObservation(){
  const id=v=>typeof v==="string"&&/^[1-9]\d{0,11}$/.test(v);
  const number=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
  function row(r){
    if(!r||!id(r.sourceId)||typeof r.rowId!=="string"||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(r.rowId)||
       typeof r.title!=="string"||!r.title||r.title.length>200||typeof r.year!=="string"||!(r.year===""||/^(19|20)\d{2}$/.test(r.year))||
       !["","movie","tv"].includes(r.kind)||typeof r.voice!=="string"||r.voice.length>100||typeof r.dateLabel!=="string"||r.dateLabel.length>100||
       typeof r.watchedMarker!=="boolean"||(r.sourceDateMs!==null&&!number(r.sourceDateMs,1,Number.MAX_SAFE_INTEGER)))throw Error("history_row_invalid");
    if((r.season===null)!==(r.episode===null)||(r.season!==null&&(r.kind!=="tv"||!number(r.season,0,999)||!number(r.episode,1,9999))))throw Error("history_episode_invalid");
    return {rowId:r.rowId,sourceId:r.sourceId,title:r.title,year:r.year,kind:r.kind,season:r.season,episode:r.episode,voice:r.voice,dateLabel:r.dateLabel,watchedMarker:r.watchedMarker,sourceDateMs:r.sourceDateMs};
  }
  function validate(d){
    if(!d||d.v!==1||!Array.isArray(d.binding)||d.binding.length!==5||typeof d.enabled!=="boolean"||
       !number(d.revision,0,Number.MAX_SAFE_INTEGER)||!number(d.scannedAt,0,Number.MAX_SAFE_INTEGER)||
       !Array.isArray(d.seen)||d.seen.length>20000||!Array.isArray(d.rows)||d.rows.length>3000||
       !Array.isArray(d.pending)||d.pending.length>20000||!Array.isArray(d.changes)||d.changes.length>3000)throw Error("history_journal_invalid");
    if(d.quarantinedRows!==undefined&&(!Array.isArray(d.quarantinedRows)||d.quarantinedRows.length>20000||new Set(d.quarantinedRows).size!==d.quarantinedRows.length||d.quarantinedRows.some(x=>typeof x!=='string'||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(x))))throw Error('history_journal_invalid');
    const seen=new Set(),pending=new Set(),rows=new Set();
    d.seen.forEach(v=>{if(!id(v)||seen.has(v))throw Error("history_journal_invalid");seen.add(v);});
    d.rows.forEach(v=>{const r=row(v);if(rows.has(r.rowId)||!seen.has(r.sourceId))throw Error("history_journal_invalid");rows.add(r.rowId);});
    d.pending.forEach(v=>{const r=row(v);if(!seen.has(r.sourceId)||pending.has(r.sourceId)||!number(v.previousScanMs,1,Number.MAX_SAFE_INTEGER))throw Error("history_journal_invalid");pending.add(r.sourceId);});
    d.changes.forEach(row);
    return d;
  }
  function snapshotPayload(snap){
    if(!snap||snap.snapshotProof!==2||!Array.isArray(snap.items)||!Array.isArray(snap.quarantine)||!snap.diagnostics||
       snap.diagnostics.acceptedRows!==snap.items.length||snap.diagnostics.skippedRows!==snap.quarantine.length||
       snap.diagnostics.rawRows!==snap.items.length+snap.quarantine.length||!number(snap.diagnostics.rawRows,1,3000))throw Error("history_proof_invalid");
    const keys=new Set(),rows=snap.items.map(v=>{
      const r=row(v);if(keys.has(r.rowId))throw Error("history_proof_invalid");keys.add(r.rowId);
      return {row_id:r.rowId,source_id:r.sourceId,quarantined:false,kind:r.kind,season:r.season,episode:r.episode,watched_marker:r.watchedMarker,date_label:r.dateLabel,source_date_ms:r.sourceDateMs};
    });
    const reasons={};
    for(const q of snap.quarantine){
      if(!q||typeof q.rowId!=="string"||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(q.rowId)||keys.has(q.rowId)||
         !["missing_title","missing_link","invalid_url"].includes(q.reason)||(q.sourceId!==null&&(!id(q.sourceId)||q.reason!=="missing_title")))throw Error("history_proof_invalid");
      keys.add(q.rowId);reasons[q.reason]=(reasons[q.reason]||0)+1;
      rows.push({row_id:q.rowId,source_id:q.sourceId,quarantined:true,reason:q.reason});
    }
    for(const k of ["missing_title","missing_link","invalid_url"])if((reasons[k]||0)!==((snap.diagnostics.reasons||{})[k]||0))throw Error("history_proof_invalid");
    return {proof:2,raw_rows:rows.length,rows};
  }
  function advance(d,snap,now){
    validate(d);
    if(!snap||snap.mode!=="continue_observation"||snap.fullHistory!==false||snap.authenticated!==true||
       !Array.isArray(snap.items)||snap.items.length<1||snap.items.length>3000||!number(now,1,Number.MAX_SAFE_INTEGER)||now<d.scannedAt)throw Error("history_snapshot_rejected");
    const current=snap.items.map(row),rowIds=new Set(),seen=new Set(d.seen),prior=new Map(d.rows.map(x=>[x.rowId,x])),pending=new Map(d.pending.map(x=>[x.sourceId,x])),changes=[],newItems=new Map();
    const q=snap.snapshotProof===2?snapshotPayload(snap).rows.filter(r=>r.quarantined):[];
    const priorQ=new Set(Array.isArray(d.quarantinedRows)?d.quarantinedRows:[]);
    for(const r of q){if(r.source_id)seen.add(r.source_id);priorQ.add(r.row_id);}
    if(priorQ.size>20000)throw Error("history_journal_limit");
    for(const r of current){
      if(rowIds.has(r.rowId))throw Error("history_duplicate_row");rowIds.add(r.rowId);
      const old=prior.get(r.rowId);
      if(old&&old.sourceId!==r.sourceId)throw Error("history_row_conflict");
      if(d.revision>0&&(!old||old.season!==r.season||old.episode!==r.episode||old.watchedMarker!==r.watchedMarker||old.sourceDateMs!==r.sourceDateMs))changes.push(r);
      if(d.revision>0&&!seen.has(r.sourceId)&&!priorQ.has(r.rowId)){
        const v=newItems.get(r.sourceId);
        if(!v||(r.sourceDateMs||0)>(v.sourceDateMs||0))newItems.set(r.sourceId,r);
      }
    }
    // A broad change is not a license to import the old library.
    if(newItems.size>20&&snap.snapshotProof!==2)throw Error("history_delta_limit");
    for(const r of current)seen.add(r.sourceId);
    for(const [sid,r] of newItems)pending.set(sid,{...r,previousScanMs:d.scannedAt});
    if(seen.size>20000||pending.size>20000)throw Error("history_journal_limit");
    return validate({...d,revision:d.revision+1,scannedAt:now,seen:[...seen].sort(),rows:current,pending:[...pending.values()],changes,quarantinedRows:[...priorQ].sort()});
  }
  function canAuto(r,now){return !!r&&number(r.sourceDateMs,1,Number.MAX_SAFE_INTEGER)&&number(r.previousScanMs,1,Number.MAX_SAFE_INTEGER)&&r.sourceDateMs>r.previousScanMs&&r.sourceDateMs<=now+120000&&r.sourceDateMs>=now-2592000000;}
  return Object.freeze({advance,validate,canAuto,snapshotPayload});
}
    /* UNIVERSAL_HISTORY_END */
    var historyCore=createHistoryObservation(),HKEY='lsp_universal_history_observation_v1',historyBusy=false,historyJob=null,historyStatus='off',historyServer=null,historyEligible=null,historyCtx=null,historyAt=0,historyDetailed=null,historyDiagnostics=null,historyProof=null,historyMatchReasons=Object.create(null);
    var historyTimer=null,historyNextAt=0,historyAttemptAt=0,historyScheduleState='off',historyRequested=false,historyStopped=false,historyFailures=0,historyHealth=null,historyReview=Object.create(null),historyImport=null,historyImportContext=null;
    function hRead(){var raw=win.localStorage.getItem(HKEY);return raw===null?null:historyCore.validate(JSON.parse(raw));}
    function hSave(d){historyCore.validate(d);var raw=JSON.stringify(d);if(raw.length>4000000)throw Error('history_journal_limit');win.localStorage.setItem(HKEY,raw);if(win.localStorage.getItem(HKEY)!==raw)throw Error('history_journal_write');}
    function hContext(c){
      if(!same(c)||!deliveryContext(c))return false;
      try{var d=hRead();return !!d&&d.enabled&&JSON.stringify(d.binding)===JSON.stringify(binding(c));}catch(ignore){return false;}
    }
    function hConfigured(){
      if(STOPPED||historyStopped)return false;
      try{
        var d=hRead(),f=read();
        return !!d&&d.enabled&&!!f&&f.enabled&&f.deliveryEnabled===true&&JSON.stringify(d.binding)===JSON.stringify(f.binding);
      }catch(ignore){return false;}
    }
    function hClearTimer(){
      if(historyTimer!==null)clearTimeout(historyTimer);
      historyTimer=null;historyNextAt=0;
    }
    function hCancel(){
      hClearTimer();historyRequested=false;hdWaiting=false;historyScheduleState='off';
    }
    function hSchedule(delay,reason){
      hClearTimer();
      if(!hConfigured()){historyRequested=false;historyScheduleState='off';return;}
      historyNextAt=Date.now()+delay;historyScheduleState=reason||'scheduled';
      historyTimer=setTimeout(function(){
        historyTimer=null;historyNextAt=0;hRun(false);
      },delay);
    }
    function ensureHistorySchedule(){
      if(!hConfigured()){hCancel();return;}
      if(historyTimer===null&&!historyBusy&&!historyJob)hSchedule(1000,'startup');
    }
    function hRun(show){
      if(STOPPED||historyStopped)return;
      if(!hConfigured()){
        hCancel();
        if(show)note('Universal Sync: сначала включи наблюдение истории и доставку избранного');
        return;
      }
      if(show)historyRequested=true;
      if(kpBusy){hdWaiting=true;}
      if(kpWaiting&&kpEnabled()&&lastImportTurn==='hd'&&!kpBusy&&(!win.document||win.document.visibilityState!=='hidden')){
        hdWaiting=true;if(kpTimer===null)kpSchedule(1000);hSchedule(RETRY_BUSY,'waiting_busy');return;
      }
      if(kpBusy||running||deliveryBusy||historyBusy||sourceJob||historyJob){
        hSchedule(RETRY_BUSY,'waiting_busy');
        if(show)note('Universal Sync: проверка истории поставлена в очередь');
        return;
      }
      if(!historyRequested&&win.document&&win.document.visibilityState==='hidden'){
        hSchedule(RETRY_CONTEXT,'hidden');return;
      }
      var c=context();
      if(!c||!hContext(c)||!c.adapter.history||!c.adapter.historyEvidence){
        hSchedule(RETRY_CONTEXT,'waiting_context');
        if(show)note('Universal Sync: проверка истории отложена, нет подключения');
        return;
      }
      var requested=historyRequested;
      historyRequested=false;hClearTimer();
      hdWaiting=false;lastImportTurn='hd';historyAttemptAt=Date.now();historyScheduleState='running';
      hCycle(c,null,requested).catch(function(e){historyBusy=false;historyStatus=errorCode(e);hSchedule(RETRY_CONTEXT,'retry_error');});
    }
    function hForeground(){
      if(!hConfigured()){hCancel();return;}
      if(historyBusy||historyJob)return;
      if(historyTimer===null||historyNextAt<=Date.now()||historyScheduleState==='hidden'||historyScheduleState==='waiting_context')hRun(false);
    }
    function hTime(ms){
      if(!Number.isFinite(ms)||ms<=0)return 'нет';
      var date=new Date(ms);
      function two(x){return ('0'+x).slice(-2);}
      return two(date.getDate())+'.'+two(date.getMonth()+1)+' '+two(date.getHours())+':'+two(date.getMinutes())+':'+two(date.getSeconds());
    }
    function hValid(c,id){
      return hContext(c)&&historyEligible&&historyEligible[id]===true&&historyCtx&&same(historyCtx)&&Date.now()>=historyAt&&Date.now()-historyAt<15*60*1000;
    }
    function hCloud(c,a,d){return cloud(c,a,d,true);}
    // The existing owner/device/CUB-profile fence also guards this read-only
    // lookup. A mapping lookup never enqueues CUB work or modifies the ledger.
    async function verifyHDRezkaCard(media,sourceId){
      if(!/^tmdb:(movie|tv):[1-9]\d{0,11}$/.test(media||'')||! /^[1-9]\d{0,11}$/.test(String(sourceId||'')))return false;
      var c=context();
      if(!c||!hContext(c))return false;
      try{
        var r=await hCloud(c,'lookup',{source_id:String(sourceId)});
        return hContext(c)&&r.status==='mapped'&&r.media===media&&
          ['verified_external_id','matched_metadata','manual_confirmed'].includes(r.evidence);
      }catch(ignore){return false;}
    }
    async function hTelemetry(c,phase,code){
      if(!hContext(c))return;
      try{await hCloud(c,'cycle',{phase:phase,code:code});}catch(ignore){}
    }
    async function hHealth(c){
      if(!hContext(c))return;
      try{var r=await hCloud(c,'health');if(r.status==='health')historyHealth=r;}catch(ignore){}
    }
    async function hFeedback(c,id,code){
      if(!hValid(c,id))return;
      try{await hCloud(c,'candidate_feedback',{source_id:id,reason:/^[a-z_]{1,60}$/.test(code)?code:'mapping_error'});}catch(ignore){}
    }
    async function hImport(c,action,data){
      if(!hContext(c))throw Error('scope_changed');
      var r=await hCloud(c,action,data);
      if(!hContext(c))throw Error('scope_changed');
      if(r.status==='import_none'){historyImport=null;historyImportContext=null;return null;}
      if(r.status!=='import_status'||!['requested','running','paused'].includes(r.phase)||
         !Number.isSafeInteger(r.total)||r.total<0||r.total>3000||!r.counts||!Array.isArray(r.work)||r.work.length>6||
         !Array.isArray(r.review)||r.review.length>20)throw Error('history_'+r.status);
      historyImport=r;historyImportContext=c;return r;
    }
    function hImportCurrent(c){return historyImport&&historyImportContext&&same(historyImportContext)&&hContext(c)?historyImport:null;}
    function hImportActive(){
      var c=context(),r=c&&hImportCurrent(c),n=r&&r.counts;
      return !!(r&&r.phase==='running'&&((n.mapping||0)+(n.pending||0)+(n.leased||0)>0));
    }
    async function hImportFeedback(c,id,code){
      if(!hValid(c,id))return;
      try{await hCloud(c,'import_feedback',{source_id:id,reason:/^[a-z_]{1,60}$/.test(code)?code:'mapping_error'});}catch(ignore){}
    }
    async function hImportBatch(c,next){
      var job=await hImport(c,'import_work',{batch_size:kpEnabled()?3:6,repair_revision:c.adapter.historyEvidenceRevision>=3?6:c.adapter.historyEvidenceRevision===2?5:0});
      if(!job||job.phase!=='running')return;
      var deadline=Date.now()+90000;
      for(var i=0;i<job.work.length&&Date.now()<deadline;i++){
        var id=job.work[i];
        if(typeof id!=='string'||!(/^[1-9]\d{0,11}$/).test(id)||!hValid(c,id))continue;
        var item=next.rows.find(function(r){return r.sourceId===id;});if(!item)continue;
        try{
          var match=await hMatch(c,item,false);
          if(match.match)await hEnqueue(c,item,match,'backfill');
          else{
            var reason=match.reason||(match.conflict?'mapping_conflict':'corroboration_missing');
            await hImportFeedback(c,id,reason);
          }
        }catch(e){var code=errorCode(e);await hImportFeedback(c,id,code);if(/timeout|deadline|cloud_rpc_failed|source_detail_failed/.test(code))break;}
      }
    }
    async function hImportMenu(action){
      if(running||deliveryBusy||historyBusy||sourceJob||historyJob)return note('Universal Sync: сверка уже выполняется');
      var c=context();if(!c||!hContext(c))return note('Universal Sync: включи наблюдение истории');
      function run(){
        if(!hContext(c)||running||deliveryBusy||historyBusy||sourceJob||historyJob)return;
        historyBusy=true;
        return hImport(c,action).catch(function(e){historyStatus=errorCode(e);}).then(function(){
          historyBusy=false;
          if(action==='import_pause')hReport();else hRun(true);
        });
      }
      if(action==='import_request'){
        L.Select.show({title:'Одноразовый импорт всего списка «Досмотреть» в обычную историю CUB. Даты и таймкоды не переносятся.',items:[{title:'Отмена'},{title:'Запустить импорт без дублей',approve:true}],onSelect:function(a){if(a&&a.approve)return run();}});
      }else return run();
    }
    async function hSeed(c,raw){
      var r=await hCloud(c,'seed',snapshotSeed(raw,'history'));if(r.status!=='seeded')throw Error('history_'+r.status);
    }
    async function hServer(c){
      var r=await hCloud(c,'status');if(r.status!=='bound')throw Error('history_'+r.status);historyServer=r;return r;
    }
    async function hMatch(c,item,manual){
      var validate=function(){return hValid(c,item.sourceId);};
      if(!validate())return {match:null,detail:null,reason:'scope_changed'};
      var existing=await hCloud(c,'lookup',{source_id:item.sourceId});
      if(existing.status==='mapped'){
        var m=typeof existing.media==='string'&&existing.media.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
        if(!m||(item.kind&&item.kind!==m[1]))return {match:null,detail:null,conflict:true};
        var card=canon(await tmdb(c,m[1]+'/'+m[2]+'?append_to_response=external_ids'),m[1]);
        if(!validate()||!card||card.media!==existing.media||
          (item.year&&String(card.card.release_date||card.card.first_air_date).slice(0,4)!==item.year))return {match:null,detail:null,conflict:true};
        return {match:card,evidence:existing.evidence,externalId:existing.external_id||null};
      }
      if(existing.status!=='not_found')throw Error('history_'+existing.status);
      var r=await resolveExternal(c,item,validate,c.adapter.historyEvidence,true);
      if(r&&r.match)return {match:r.match,evidence:'verified_external_id',externalId:r.externalId};
      var detail=r&&r.detail;
      if(r&&r.identityConflict)return {match:null,detail:detail,reason:'mapping_conflict',conflict:true};
      if(detail){var enriched=metadataResolver.enrichHistoryItem(item,detail);if(!enriched)return {match:null,detail:detail,reason:'mapping_conflict',conflict:true};item=enriched;}
      var reason='source_identity_missing';
      var md=detail&&await metadataResolver.resolve(item,detail,function(path,lang){return tmdb(c,path,{langs:lang||'ru-RU'});},validate,function(code){reason=code;},true);
      var match=md&&canon(md.card,md.kind);
      if(match&&match.media===md.media&&validate())return {match:match,evidence:'matched_metadata',externalId:null};
      return {match:null,detail:detail,reason:reason};
    }
    function hConsume(c,id){
      if(!hContext(c))throw Error('scope_changed');
      var d=hRead();d.pending=d.pending.filter(function(x){return x.sourceId!==id;});hSave(d);delete historyMatchReasons[id];
    }
    async function hEnqueue(c,item,m,mode){
      if(!hValid(c,item.sourceId)||!m.match||!cubExecutor.sanitize(m.match.card,m.match.media))throw Error('history_mapping_unverified');
      var r=await hCloud(c,'enqueue',{source_id:item.sourceId,media:m.match.media,evidence:m.evidence,external_id:m.externalId||null,
        mode:mode,source_date_ms:item.sourceDateMs,previous_scan_ms:item.previousScanMs,season:item.season,episode:item.episode,watched_marker:item.watchedMarker});
      if(!['pending','leased','attempted','uncertain','confirmed','suppressed'].includes(r.status))throw Error('history_'+r.status);
      hConsume(c,item.sourceId);return r.status;
    }
    async function hDrain(c){
      var jobs=await hCloud(c,'work');
      if(jobs.status!=='work'||!Array.isArray(jobs.items))throw Error('history_work_failed');
      var processed=0,rotate=[],blocked=false,deadline=Date.now()+90000;
      var max=hImportActive()&&!kpEnabled()?6:3;
      for(var n=0;n<Math.min(100,jobs.items.length)&&processed<max&&Date.now()<deadline;n++){
        try{
        var j=jobs.items[n],m=j&&typeof j.media_key==='string'&&j.media_key.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
        if(!m||!hContext(c))continue;
        if(j.state==='uncertain'||j.state==='attempted'){
          processed++;
          var canonical=canon(await tmdb(c,m[1]+'/'+m[2]+'?append_to_response=external_ids'),m[1]);
          var old=await freshCub(c),r=cubReader.targetReadback(old,j.media_key,'history',canonical&&canonical.media===j.media_key?canonical.card:undefined);
          if(j.state==='attempted')await hCloud(c,'expire',{media:j.media_key});
          if(r.state==='present'){
            var receipt=await hCloud(c,'reconcile',{media:j.media_key,revision:r.version,observation:'present'});
            if(receipt.status==='confirmed')continue;
          }
          blocked=true;rotate.push(j.media_key);continue;
        }
        if(!hValid(c,j.source_id)){rotate.push(j.media_key);continue;}
        processed++;
        var card=canon(await tmdb(c,m[1]+'/'+m[2]+'?append_to_response=external_ids'),m[1]);
        if(!card||card.media!==j.media_key||!hValid(c,j.source_id)){rotate.push(j.media_key);continue;}
        function current(){return hValid(c,j.source_id)?{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile,sessionEpoch:'same_live_context'}:null;}
        var result=await cubExecutor.deliver({enabled:true,capabilityVerified:true,legacyHistoryVerified:true,group:'history',media:j.media_key,card:card.card,
          worker:c.device,binding:{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile},context:current,
          queue:async function(a){if(!current())throw Error('scope_changed');var q=await hCloud(c,a.action,{media:a.media,fence:a.fence,revision:a.revision,observation:a.observation});
            if(a.action==='arm'&&q.status==='attempted'&&(!q.lease_until||Date.parse(q.lease_until)-Date.now()<10000))throw Error('lease_expired');return q;},
          cub:{dump:function(){if(!current())throw Error('scope_changed');return freshCub(c);},add:function(payload){if(!current())throw Error('scope_changed');return bounded(L.Account.Api.load('bookmarks/add',{},payload),10000,'cub_post_timeout');}}});
        historyStatus=result.reason||result.status;
        if(result.status==='readback_blocked'){blocked=true;if(!result.deferred)rotate.push(j.media_key);}
        else if(['unconfirmed','uncertain','arm_unconfirmed','queue_unknown','alias_busy'].includes(result.status)){blocked=true;rotate.push(j.media_key);}
        if(result.status==='confirmed'&&same(c)&&L.Account.Bookmarks&&typeof L.Account.Bookmarks.update==='function')try{L.Account.Bookmarks.update();}catch(ignore){}
        }catch(e){blocked=true;historyStatus=errorCode(e);if(j&&typeof j.media_key==='string')rotate.push(j.media_key);}
      }
      if(rotate.length&&hContext(c))try{await hCloud(c,'work_feedback',{keys:rotate});}catch(ignore){}
      await hServer(c);
      return blocked?'delivery_blocked':'ok';
    }
    async function hDetailed(c){
      try{
        var raw=await bounded(L.Account.Api.load('history/list?page=1&group=card'),CUB_LIMIT,'cub_history_timeout');
        if(!same(c))return;
        if(typeof raw==='string')raw=JSON.parse(raw);
        if(!raw||!Array.isArray(raw.history)||raw.history.length>1000)return;
        historyDetailed={total:raw.total!=null&&Number.isSafeInteger(Number(raw.total))&&Number(raw.total)>=0?Number(raw.total):null,
          rows:raw.history.length,episodes:raw.history.filter(function(x){return x&&((x.season!=null&&x.episode!=null)||(x.last&&x.last.season!=null&&x.last.episode!=null)||(Array.isArray(x.episodes)&&x.episodes.length));}).length};
      }catch(ignore){historyDetailed=null;}
    }
    async function hCycle(c,raw,show){
      if(historyBusy||historyJob||!hContext(c)||!c.adapter.history||!c.adapter.historyEvidence)return;
      historyBusy=true;historyStatus='scanning';historyEligible=null;historyCtx=null;historyDetailed=null;historyDiagnostics=null;historyProof=null;
      if(show)note('Universal Sync: читаем историю HDRezka');
      var cycleResult='ok';
      try{
        await hTelemetry(c,'start','scanning');
        var d=hRead(),job=Promise.resolve().then(function(){return c.adapter.history();});
        historyJob=job;
        function release(){if(historyJob===job)historyJob=null;}
        job.then(release,release);
        var snap=await bounded(job,100000,'history_scan_timeout');
        if(!hContext(c)||!snap||snap.scope!==c.sourceScope)throw Error('history_scope_changed');
        var diag=snap.diagnostics;
        if(diag&&Number.isSafeInteger(diag.rawRows)&&Number.isSafeInteger(diag.acceptedRows)&&Number.isSafeInteger(diag.skippedRows)&&diag.rawRows>=0&&diag.acceptedRows===snap.items.length&&diag.skippedRows>=0&&diag.rawRows===diag.acceptedRows+diag.skippedRows){
          var reasons={};['missing_link','invalid_url','missing_title'].forEach(function(k){var n=diag.reasons&&diag.reasons[k];if(Number.isSafeInteger(n)&&n>0)reasons[k]=n;});
          if(Object.keys(reasons).reduce(function(n,k){return n+reasons[k];},0)===diag.skippedRows)historyDiagnostics={rawRows:diag.rawRows,acceptedRows:diag.acceptedRows,skippedRows:diag.skippedRows,reasons:reasons};
        }
        var current=hRead();if(!hContext(c)||!current||current.revision!==d.revision)throw Error('history_journal_changed');
        var next=historyCore.advance(d,snap,Date.now());
        // The local journal is durable even if Supabase or CUB is offline.
        // Only a committed current cloud proof authorizes delta delivery.
        hSave(next);
        // Cloud observations use a separate ledger; no synthetic watch_state.
        // Old adapters can still use the old exact-timestamp path, but only
        // new double-read proof enables delta delivery and quarantine tolerance.
        if(snap.snapshotProof===2){
          var proof=await hCloud(c,'snapshot',historyCore.snapshotPayload(snap));
          if(!hContext(c)||!proof||proof.status!=='snapshot_saved'||typeof proof.safe!=='boolean'||!Array.isArray(proof.eligible)||
             proof.eligible.length>100||proof.eligible.some(function(id){return typeof id!=='string'||!(/^[1-9]\d{0,11}$/).test(id);}))throw Error('history_snapshot_cloud_failed');
          historyProof=proof;
          // If local journal was lost or previously saw the card, the cloud
          // can recover an unconsumed eligible observation without replay.
          var existing=Object.create(null);next.pending.forEach(function(r){existing[r.sourceId]=true;});
          historyReview=Object.create(null);
          var recover=Array.isArray(proof.candidates)?proof.candidates:proof.eligible.map(function(id){return {source_id:id,previous_scan_ms:d.scannedAt};});
          if(Array.isArray(proof.review)&&proof.review.length<=300)proof.review.forEach(function(x){
            if(x&&typeof x.source_id==='string'&&/^[1-9]\d{0,11}$/.test(x.source_id)&&/^[a-z_]{1,60}$/.test(x.review_reason||'')){
              historyReview[x.source_id]=x.review_reason;recover.push(x);
            }
          });
          recover.forEach(function(x){
            if(!x||existing[x.source_id]||!Number.isSafeInteger(x.previous_scan_ms)||x.previous_scan_ms<1||x.previous_scan_ms>next.scannedAt)return;
            var r=next.rows.find(function(y){return y.sourceId===x.source_id;});
            if(r){next.pending.push(Object.assign({},r,{previousScanMs:x.previous_scan_ms}));existing[x.source_id]=true;}
          });
        }
        hSave(next);historyStatus=historyDiagnostics&&historyDiagnostics.skippedRows?'history_observation_partial':d.revision?'history_observation_ok':'history_baseline_ok';
        historyEligible=Object.create(null);next.rows.forEach(function(r){historyEligible[r.sourceId]=true;});historyCtx=c;historyAt=Date.now();
        // Source observations survive a destination outage. Only delivery is
        // gated by CUB connectivity and fresh readback.
        var fresh=await freshCub(c);
        await hSeed(c,fresh);
        var server=await hServer(c);
        var safe=historyProof?historyProof.safe:!!(historyDiagnostics&&historyDiagnostics.skippedRows===0);
        if(server.auto===true&&server.pilot===true&&safe){
          var candidates=next.pending.filter(function(x){return hValid(c,x.sourceId)&&(historyProof?historyProof.eligible.indexOf(x.sourceId)>=0:historyCore.canAuto(x,Date.now()))&&next.rows.some(function(r){return historyProof?r.sourceId===x.sourceId:r.rowId===x.rowId&&r.sourceDateMs===x.sourceDateMs;});}).slice(0,2);
          if(historyProof)candidates=candidates.map(function(x){var r=next.rows.find(function(y){return y.sourceId===x.sourceId&&y.rowId===x.rowId;})||next.rows.find(function(y){return y.sourceId===x.sourceId;});return Object.assign({},r,{previousScanMs:x.previousScanMs});});
          for(var i=0;i<candidates.length;i++){
            try{var match=await hMatch(c,candidates[i],false);if(match.match)await hEnqueue(c,candidates[i],match,historyProof?'auto_delta':'auto');else {historyMatchReasons[candidates[i].sourceId]=match.reason||(match.conflict?'mapping_conflict':'corroboration_missing');historyStatus='history_review_required';await hFeedback(c,candidates[i].sourceId,historyMatchReasons[candidates[i].sourceId]);}}
            catch(e){historyMatchReasons[candidates[i].sourceId]=errorCode(e);historyStatus=errorCode(e);await hFeedback(c,candidates[i].sourceId,errorCode(e));}
          }
        }
        if(safe&&historyProof)await hImportBatch(c,next);
        if(safe)cycleResult=await hDrain(c);
        if(historyProof)await hImport(c,'import_status');
        if(show)await hDetailed(c);
        historyFailures=0;
      }catch(e){historyStatus=errorCode(e);cycleResult=historyStatus;historyFailures=Math.min(historyFailures+1,10);historyEligible=null;historyCtx=null;}
      finally{
        await hTelemetry(c,'finish',cycleResult);
        await hHealth(c);
        historyBusy=false;
        if(kpWaiting&&kpEnabled())kpSchedule(1000);
        var delay=historyRequested?RETRY_BUSY:historyFailures?Math.min(600000,60000*Math.pow(2,Math.min(historyFailures-1,4))):hImportActive()?45000:HISTORY_INTERVAL;
        hSchedule(delay,historyRequested?'waiting_busy':historyFailures?'retry_error':'scheduled');
        if(show&&!STOPPED)hReport();
      }
    }
    function hManual(){hRun(true);}
    async function hReview(id,isImport){
      if(running||deliveryBusy||historyBusy||sourceJob||historyJob||!historyEligible)return note('Universal Sync: сначала выполни свежую сверку истории');
      var c=context();if(!c||!hValid(c,id))return note('Universal Sync: карточка не подтверждена свежей сверкой');
      var d=hRead(),job=isImport&&hImportCurrent(c),item=(isImport?d.rows:d.pending).find(function(x){return x.sourceId===id;});if(!item||isImport&&(!job||job.phase!=='running'||!job.review.some(function(r){return r.source_id===id;})))return;
      historyBusy=true;note('Universal Sync: проверяем соответствие истории');
      try{
        var match=await hMatch(c,item,true),choices=[];
        if(match.conflict)return note('Universal Sync: конфликт сохранённого соответствия');
        if(match.match)choices=[match];
        else{
          var list=await candidates(c,item,match.detail,function(){return hValid(c,id);});
          choices=list.map(function(x){return {match:x,evidence:'manual_confirmed',externalId:null};});
        }
        if(!choices.length)return note('Universal Sync: точное соответствие истории не найдено');
        if(!hValid(c,id))return;
        var rows=choices.map(function(x,i){var card=x.match.card;return {title:(card.title||card.name)+' / '+(card.original_title||card.original_name)+' · TMDB '+card.id,index:i};});
        L.Select.show({title:'История · выбор соответствия TMDB',items:rows,onSelect:function(x){
          if(!x||!Number.isInteger(x.index)||!choices[x.index]||!hValid(c,id)||running||deliveryBusy||historyBusy||sourceJob||historyJob)return;
          var selected=choices[x.index];
          L.Select.show({title:'Добавить карточку в обычную историю CUB? Не подробный журнал.',items:[{title:'Отмена'},{title:'Подтвердить: '+item.title,approve:true}],onSelect:async function(a){
            if(!a||!a.approve||running||deliveryBusy||historyBusy||sourceJob||historyJob||!hValid(c,id))return;
            historyBusy=true;
            try{await hSeed(c,await freshCub(c));await hEnqueue(c,item,selected,isImport?'backfill':'manual');await hDrain(c);if(isImport)await hImport(c,'import_status');}
            catch(e){historyStatus=errorCode(e);}
            finally{historyBusy=false;hReport();}
          }});
        }});
      }catch(e){historyStatus=errorCode(e);note('Universal Sync: '+historyStatus);}
      finally{historyBusy=false;}
    }
    async function hToggle(){
      if(running||deliveryBusy||historyBusy||sourceJob||historyJob)return note('Universal Sync: сверка уже выполняется');
      var c=context(),d;if(!c||!deliveryContext(c)||!c.adapter.history||!c.adapter.historyEvidence)return note('Universal Sync: нужны HDRezka 1.7.24 и включённая доставка избранного');
      try{
        d=hRead();if(d&&JSON.stringify(d.binding)!==JSON.stringify(binding(c)))throw Error('history_scope_changed');
        if(d&&d.enabled){
          d.enabled=false;hSave(d);historyStatus='off';hCancel();await hCloud(c,'pause');return hReport();
        }
      }catch(e){return note('Universal Sync: '+errorCode(e));}
      L.Select.show({title:'История HDRezka · включить наблюдение',items:[{title:'Отмена'},{title:'Включить: первая сверка без импорта',approve:true}],onSelect:async function(a){
        if(!a||!a.approve||running||deliveryBusy||historyBusy||sourceJob||historyJob||!deliveryContext(c))return;
        historyBusy=true;
        try{
          var r=await hCloud(c,'bind');if(r.status!=='bound')throw Error('history_'+r.status);
          var old=hRead();if(old&&JSON.stringify(old.binding)!==JSON.stringify(binding(c)))throw Error('history_scope_changed');
          var next=old||{v:1,binding:binding(c),enabled:false,revision:0,scannedAt:0,seen:[],rows:[],pending:[],changes:[]};
          next.enabled=true;hSave(next);historyServer=r;
        }catch(e){historyStatus=errorCode(e);note('Universal Sync: '+historyStatus);}
        finally{historyBusy=false;}
        if(hContext(c))hRun(true);
      }});
    }
    function hAuto(){
      if(running||deliveryBusy||historyBusy)return note('Universal Sync: сверка уже выполняется');
      var c=context();if(!c||!hContext(c)||!historyServer||!historyServer.pilot)return note('Universal Sync: сначала подтверди доставку одной новой карточки истории');
      var on=historyServer.auto===true;
      L.Select.show({title:on?'Выключить автоматическую историю?':'Включить автоматическую обычную историю CUB?',items:[{title:'Отмена'},{title:on?'Выключить':'Включить только новые записи с подтверждённым появлением и соответствием',approve:true}],onSelect:async function(a){
        if(!a||!a.approve||running||deliveryBusy||historyBusy||sourceJob||historyJob||!hContext(c))return;
        historyBusy=true;
        try{var r=await hCloud(c,on?'disable_auto':'enable_auto');if(r.status!==(on?'auto_disabled':'auto_enabled'))throw Error('history_'+r.status);await hServer(c);}
        catch(e){historyStatus=errorCode(e);}
        finally{historyBusy=false;hReport();}
      }});
    }
    function matchReason(code){
      var labels={large_delta:'большой пакет, нужна проверка',long_gap:'долгий перерыв, нужна проверка',unsafe_observation:'неподтверждённое наблюдение',date_unverified:'неподтверждённая дата',mapping_review:'требуется ручная проверка',source_identity_missing:'нет подтверждённых метаданных HD',imdb_conflict:'конфликт IMDb ID',external_id_not_verified:'IMDb ID не подтверждён TMDB',source_type_year_missing:'не определён тип или год',source_title_missing:'нет оригинального названия',search_limit:'слишком много вариантов названия',search_pagination_unverified:'не подтверждена полнота поиска',search_duplicate_or_invalid_id:'некорректные ID поиска',search_incomplete:'неполный поиск TMDB',multiple_exact_matches:'несколько точных совпадений',original_not_found:'оригинальное название не найдено',details_disagree:'детали TMDB не совпали',director_conflict:'конфликт режиссёров',runtime_conflict:'конфликт продолжительности',corroboration_missing:'недостаточно независимых признаков',mapping_conflict:'конфликт сохранённого соответствия',scope_changed:'сверка устарела',tmdb_failed:'ошибка TMDB',tmdb_timeout:'тайм-аут TMDB'};
      return labels[code]||code||'';
    }
    function hReport(){
      var d=null;try{d=hRead();}catch(ignore){historyStatus='history_journal_invalid';}
      var c=context(),bound=d&&c&&JSON.stringify(d.binding)===JSON.stringify(binding(c));
      if(!bound)d=null;
      var rows=[{title:d&&d.enabled?'Выключить наблюдение истории':'Включить наблюдение истории',action:'toggle'},
        {title:'Проверить историю сейчас',action:'scan'},
        {title:'Автоматическая обычная история: '+(historyServer&&historyServer.auto?'включена':'выключена'),action:'auto'},
        {title:'Статус: '+(historyStatus==='off'&&d&&d.enabled?'сверка после запуска ещё не завершена':historyStatus)},
        {title:'Планировщик истории: '+({off:'выключен',startup:'запуск',scheduled:'активен',running:'сверка выполняется',waiting_busy:'ожидает освобождения источника',waiting_context:'ожидает подключения',hidden:'приложение неактивно',retry_error:'повтор после ошибки'}[historyScheduleState]||historyScheduleState)},
        {title:'Последняя попытка: '+hTime(historyAttemptAt)},
        {title:'Последнее локальное наблюдение: '+hTime(d&&d.scannedAt)},
        {title:'Следующая проверка: '+hTime(historyNextAt)},
        {title:'Интервал истории: 5 мин; занятость 15 сек.; ошибка 1–10 мин.'},
        {title:'Базовая сверка: '+(d&&d.revision?'создана, без импорта':'не выполнена')},
        {title:'Записей «Досмотреть»: '+(d?d.rows.length:0)+' (не полный журнал)'},
        {title:'Записей с сезоном и серией: '+(d?d.rows.filter(function(x){return x.season!==null;}).length:0)},
        {title:'Записей с меткой просмотра: '+(d?d.rows.filter(function(x){return x.watchedMarker;}).length:0)},
        {title:'Записей с точной датой и часовым поясом: '+(d?d.rows.filter(function(x){return x.sourceDateMs!==null;}).length:0)},
        {title:'Таймкод с сайта: не подтверждён; Supabase-прогресс не изменяется'},
        {title:'Новых карточек для истории: '+(d?d.pending.length:0)},
        {title:'Подробная история CUB: '+(historyDetailed?String(historyDetailed.total===null?historyDetailed.rows:historyDetailed.total)+'; только чтение':'не проверена')},
        {title:'Тест обычной истории: '+(historyServer?(historyServer.pilot?'подтверждён':'не подтверждён'):'ещё не проверен после запуска')}];
      if(historyDiagnostics){rows.push({title:'HTML-строк: '+historyDiagnostics.rawRows+' · распознано: '+historyDiagnostics.acceptedRows+' · пропущено: '+historyDiagnostics.skippedRows});
        var labels={missing_link:'Без ссылки',invalid_url:'Некорректная ссылка',missing_title:'Без названия'};
        Object.keys(labels).forEach(function(k){if(historyDiagnostics.reasons[k])rows.push({title:labels[k]+': '+historyDiagnostics.reasons[k]});});
        if(historyDiagnostics.skippedRows)rows.push({title:historyProof&&historyProof.safe?(historyProof.isolated?'Одна стабильная строка без HD ID изолирована; остальные записи разрешены.':'Проблемные строки изолированы по HD ID; остальные записи разрешены.'):'Неполное наблюдение: автоматическая доставка приостановлена; отдельная ручная проверка доступна.'});
      }
      if(historyHealth){rows.push({title:'Последняя облачная сверка: '+hTime(historyHealth.last_scan)});rows.push({title:'Облачный watchdog: '+({healthy:'в норме',delivery_stalled:'доставка CUB задерживается',overdue:'пропущен срок',paused:'пауза',no_baseline:'нет базовой сверки',unknown:'ожидание'}[historyHealth.watchdog]||historyHealth.watchdog)});rows.push({title:'Ошибок подряд: '+(historyHealth.failures||0)});if(Number.isSafeInteger(historyHealth.waiting_mapping))rows.push({title:'Облачные кандидаты: '+historyHealth.waiting_mapping});if(Number.isSafeInteger(historyHealth.review_pending))rows.push({title:'Облачные записи для проверки: '+historyHealth.review_pending});if(Number.isSafeInteger(historyHealth.delivery_deferred))rows.push({title:'Доставка CUB: отложено '+historyHealth.delivery_deferred+' · очередь '+historyHealth.delivery_waiting});if(historyHealth.delivery_reasons)rows.push({title:'Причины отсрочки CUB: '+Object.keys(historyHealth.delivery_reasons).map(function(k){return k+': '+historyHealth.delivery_reasons[k];}).join(', ')});if(historyHealth.last_delivery)rows.push({title:'Последняя доставка HDRezka: '+hTime(Date.parse(historyHealth.last_delivery))});if(historyHealth.next_retry)rows.push({title:'Ближайшая повторная доставка HDRezka: '+hTime(Date.parse(historyHealth.next_retry))});}
      if(historyProof){if(historyProof.burst||historyProof.gap)rows.push({title:'Большой пакет / долгий простой: новые карточки сохранены для проверки, без автоимпорта'});rows.push({title:'Облачная сверка: '+historyProof.scan_no+' · '+(historyProof.safe?(historyProof.isolated?'стабильная изоляция':'идентификаторы учтены'):'требуется стабильная сверка')});rows.push({title:'Кандидатов по изменению списка: '+historyProof.eligible.length});rows.push({title:'Сезоны/серии сохранены отдельно; точное время просмотра не подменяется.'});}
      var job=c&&hImportCurrent(c);
      if(job){
        var n=job.counts,done=(n.confirmed||0)+(n.suppressed||0),left=(n.mapping||0)+(n.pending||0)+(n.leased||0),review=(n.review||0)+(n.uncertain||0)+(n.attempted||0)+(n.not_visible||0);
        rows.splice(3,0,{title:'Одноразовый импорт: '+(job.phase==='requested'?'ожидает свежей сверки':job.phase==='paused'?'пауза':left?'выполняется':review?'обработан, есть исключения':'завершён')},
          {title:'Импорт: '+done+' / '+job.total+' · подтверждено '+(n.confirmed||0)+' · пропущено как известные '+(n.suppressed||0)},
          {title:'Осталось: '+left+' · проверка/неопределённость '+review+' · неопознано строк '+(job.quarantined||0)},
          {title:job.phase==='paused'?'Продолжить одноразовый импорт':'Приостановить одноразовый импорт',action:job.phase==='paused'?'import_resume':'import_pause'});
        if(d)job.review.forEach(function(r){var item=d.rows.find(function(x){return x.sourceId===r.source_id;});if(item)rows.push({title:'Импорт: проверить '+item.title,subtitle:matchReason(r.reason),importReviewId:r.source_id});});
      }else if(d&&d.enabled)rows.splice(3,0,{title:'Одноразовый импорт старой истории HDRezka',action:'import_request'});
      if(historyServer&&historyServer.counts)['pending','leased','attempted','uncertain','confirmed','suppressed'].forEach(function(k){var n=historyServer.counts[k];if(Number.isSafeInteger(n))rows.push({title:'Очередь истории '+k+': '+n});});
      if(d){
        d.pending.slice(0,20).forEach(function(x){rows.push({title:'Добавить: '+x.title+(x.season!==null?' · S'+x.season+' E'+x.episode:'')+' · '+(x.dateLabel||'дата не подтверждена'),subtitle:matchReason(historyMatchReasons[x.sourceId]||historyReview[x.sourceId]),reviewId:x.sourceId});});
        d.changes.slice(0,10).forEach(function(x){rows.push({title:'Изменение: '+x.title+(x.season!==null?' · S'+x.season+' E'+x.episode:'')+' · '+(x.dateLabel||'')});});
        d.rows.filter(function(x){return x.dateLabel;}).slice(0,3).forEach(function(x){rows.push({title:'Формат даты HD: '+x.dateLabel});});
      }
      if(L.Select&&L.Select.show)L.Select.show({title:'Universal Sync · История просмотров',items:rows,onSelect:function(x){if(!x)return;if(x.importReviewId)hReview(x.importReviewId,true);else if(x.reviewId)hReview(x.reviewId);else if(x.action&&x.action.indexOf('import_')===0)hImportMenu(x.action);else if(x.action==='toggle')hToggle();else if(x.action==='scan')hManual();else if(x.action==='auto')hAuto();}});
    }

    function report(){
      var d=null;try{d=read();}catch(ignore){last='journal_invalid';}
      var sourceReport=null;try{var a=win.LampaHDRezkaUniversal;if(a&&typeof a.report==='function')sourceReport=a.report();}catch(ignore){}
      var rows=[
        {title:'Режим: '+(d&&d.enabled?'автоматическое чтение (пилот)':'выключен')},
        {title:'Статус: '+last+(running&&startedAt?' · '+Math.floor((Date.now()-startedAt)/1000)+' сек.':'')},
        {title:'Базовая сверка: '+(d&&d.baseline?(d.observationOnly?'наблюдательная, без импорта':'создана'):'не выполнена')},
        {title:'Карточек HDRezka: '+(d?(Number.isSafeInteger(d.lastObservedCount)?d.lastObservedCount:d.members.length):0)},
        {title:'Новых карточек для сопоставления: '+(d?d.pending.length:0)},
        {title:'Интервал: 10 минут, пока Lampa открыта'},
        {title:'Запись в CUB: '+(d&&d.deliveryEnabled?'включена, '+deliveryStatus:'выключена')}
      ];
      if(sourceReport&&typeof sourceReport.phase==='string'&&/^[a-z_]{1,30}$/.test(sourceReport.phase)){
        rows.push({title:'Этап источника: '+sourceReport.phase});
        var counters=[['collections','Коллекций'],['unknownCounts','Без точного счётчика'],['pages','Прочитано страниц (оба прохода)'],['checkedCards','Проверено карточек (оба прохода)'],['pathOnly','ID только из URL'],['requests','Запросов']];
        counters.forEach(function(k){var n=sourceReport[k[0]];if(Number.isSafeInteger(n)&&n>=0)rows.push({title:k[1]+': '+n});});
      }
      if(d&&d.deliveryEnabled){['pending','leased','attempted','uncertain','confirmed','suppressed'].forEach(function(k){if(Number.isSafeInteger(cloudCounts[k]))rows.push({title:'Облачная очередь '+k+': '+cloudCounts[k]});});}
      var c=context();
      if(d&&c&&JSON.stringify(d.binding)===JSON.stringify(binding(c))){
        d.pending.slice(0,30).forEach(function(x){rows.push({title:(x.title||'Без названия')+(x.year?' ('+x.year+')':'')+' · HD '+x.sourceId,subtitle:matchReason(reviewCache[x.sourceId]&&reviewCache[x.sourceId].reason),reviewId:x.sourceId});});
      }
      if(L.Select&&L.Select.show)L.Select.show({title:'Universal Sync · Избранное',items:rows,onSelect:function(x){if(x&&x.reviewId)review(x.reviewId);}});
      else note('Universal Sync: '+last);
    }
    function toggle(){
      if(running||deliveryBusy||historyBusy||historyJob)return note('Universal Sync: проверка уже выполняется');
      try{
        var d=read();
        if(d&&d.enabled){d.enabled=false;saveJournal(d);clearTimer();hCancel();last='off';return note('Universal Sync: автоматическое чтение выключено');}
        var c=context();
        if(!c)return note('Universal Sync: нужны авторизованные Sync Pro, CUB и HDRezka 1.7.19');
        if(d&&JSON.stringify(d.binding)!==JSON.stringify(binding(c)))return note('Universal Sync: привязка изменена; исходная сверка сохранена');
        if(!L.Select||!L.Select.show)return;
        L.Select.show({title:'Universal Sync · включить на этом устройстве',items:[
          {title:'Отмена',enable:false},
          {title:'Включить сверку всех коллекций HDRezka; ничего не импортировать',enable:true}
        ],onSelect:function(x){
          if(!x||!x.enable||!same(c)||running||deliveryBusy||historyBusy||sourceJob||historyJob)return;
          try{
            var old=read();
            if(old&&JSON.stringify(old.binding)!==JSON.stringify(binding(c)))throw Error('scope_changed');
            var next=old||{v:1,binding:binding(c),enabled:false,baseline:false,revision:0,members:[],pending:[]};
            next.enabled=true;saveJournal(next);scan(true);
          }catch(e){last=errorCode(e);note('Universal Sync: '+last);}
        }});
      }catch(e){last=errorCode(e);note('Universal Sync: '+last);}
    }
    async function scan(show){
      if(STOPPED)return;
      if(running){
        if(show){showWhenDone=true;note('Universal Sync: сверка уже выполняется.');report();}
        return;
      }
      if(kpBusy||deliveryBusy||historyBusy||historyJob){if(show)note('Universal Sync: доставка или история уже выполняется');schedule(RETRY_BUSY);return;}
      clearTimer();
      var d,c;
      showWhenDone=!!show;
      try{
        d=read();if(!d||!d.enabled){last='off';return;}
        if(!show&&win.document&&win.document.visibilityState==='hidden')return;
        c=context();if(!c||JSON.stringify(d.binding)!==JSON.stringify(binding(c)))throw Error('scope_changed');
        // A timed-out source request may still be unwinding; never start another
        // scan until it settles. Only the read-only adapter is called.
        if(sourceJob)throw Error('source_still_running');
        running=true;startedAt=Date.now();last='scanning';
        if(show)note('Universal Sync: проверка запущена. Читаем коллекции HDRezka.');
        var job=Promise.resolve().then(function(){return c.adapter.scan({forceFull:!!show});});
        sourceJob=job;
        function release(){if(sourceJob===job)sourceJob=null;}
        job.then(release,release);
        var snap=await bounded(job,SOURCE_LIMIT,'source_scan_timeout');
        if(!same(c)||!snap||snap.scope!==c.sourceScope||snap.complete!==true||snap.authenticated!==true||
            !Array.isArray(snap.items)||snap.items.length>20000)throw Error('snapshot_rejected');
        var items=Object.create(null);
        snap.items.forEach(function(x){
          if(!x||typeof x.sourceId!=='string'||!/^[1-9]\d{0,11}$/.test(x.sourceId)||items[x.sourceId]||
            typeof x.title!=='string'||!x.title||x.title.length>200||
            typeof x.year!=='string'||!['','movie','tv'].includes(x.kind))throw Error('snapshot_invalid');
          items[x.sourceId]={sourceId:x.sourceId,title:x.title,year:/^(19|20)\d{2}$/.test(x.year)?x.year:'',kind:x.kind};
        });
        // Verify current CUB session/read connectivity; never use cached Favorite data.
        last='checking_cub';
        var raw=await bounded(L.Account.Api.load('bookmarks/dump',{dataType:'text'}),CUB_LIMIT,'cub_read_timeout');
        if(!same(c))throw Error('scope_changed');
        if(typeof raw==='string'){if(raw.length>4000000)throw Error('cub_dump_invalid');raw=JSON.parse(raw.replace(/^\uFEFF/,''));}
        var v=raw&&raw.version;
        if(typeof v==='string'&&/^\d{1,16}$/.test(v))v=Number(v);
        if(!raw||raw.success===false||raw.secuses===false||!Number.isSafeInteger(v)||v<0||
          !Array.isArray(raw.bookmarks)||raw.bookmarks.length>10000)throw Error('cub_dump_invalid');
        var latest=read();
        if(!latest||!latest.enabled||latest.revision!==d.revision||
           JSON.stringify(latest.binding)!==JSON.stringify(d.binding)||!same(c))throw Error('journal_changed');
        var old=Object.create(null),pending=Object.create(null);
        d.members.forEach(function(id){old[id]=true;});
        // Provider's navigable list is only an observation. Never treat a missing
        // row as a confirmed removal or replay observed additions as cloud writes.
        var observation=!!(snap.evidence&&snap.evidence.mode==='observation')||d.observationOnly===true;
        var rebaseline=observation&&d.baseline&&d.observationOnly!==true;
        if(d.baseline){
          d.pending.forEach(function(x){
            if(items[x.sourceId])pending[x.sourceId]=items[x.sourceId];
            else if(observation)pending[x.sourceId]=x;
          });
          if(!rebaseline)Object.keys(items).forEach(function(id){if(!old[id])pending[id]=items[id];});
        }
        var members=Object.keys(items);
        if(observation){
          members.forEach(function(id){old[id]=true;});members=Object.keys(old);
        }
        if(members.length>20000||Object.keys(pending).length>20000)throw Error('journal_limit');
        // Baseline deliberately emits zero events, including old absent CUB cards.
        var next={v:1,binding:d.binding,enabled:true,baseline:true,revision:d.revision+1,
          members:members.sort(),pending:Object.keys(pending).sort().map(function(id){return pending[id];}),
          observationOnly:observation,lastObservedCount:Object.keys(items).length,deliveryEnabled:d.deliveryEnabled===true};
        saveJournal(next);last=observation?(d.baseline&&!rebaseline?'observation_ok':'observation_baseline_ok'):(d.baseline?'scan_ok':'baseline_ok');lastAt=Date.now();
        eligible=null;eligibleContext=null;eligibleAt=0;
        if(snap.evidence&&snap.evidence.mode==='observation'&&snap.evidence.unknownCounts===0&&snap.evidence.pathOnly===0&&[1,2].includes(snap.evidence.passes)&&c.adapter.evidence){
          eligible=Object.create(null);Object.keys(items).forEach(function(k){eligible[k]=true;});eligibleContext=c;eligibleAt=Date.now();
        }
        if(next.deliveryEnabled)await processDelivery(c,raw);
        // History has its own timer; never depend on successful favorites reads.
      }catch(e){last=errorCode(e);eligible=null;eligibleContext=null;eligibleAt=0;}
      finally{
        running=false;startedAt=0;lastAt=Date.now();
        var showResult=showWhenDone;showWhenDone=false;
        if(showResult&&!STOPPED){try{report();}catch(ignore){note('Universal Sync: '+last);}}
        schedule();
      }
    }
function createKinoImportPlan(){
 function fail(code){throw Error(code);}
 function prepare(scan){
   if(!scan||scan.status!=='observed'||scan.accountStableDuringRead!==true||!Array.isArray(scan.memberships)||!Array.isArray(scan.history))fail('snapshot_unverified');
   var cards=scan.historyMode==='cards',rows=new Map(),types=new Map(),conflicts=new Set();
   var report={book_rows:scan.memberships.length,history_rows:scan.history.length,deleted_history:0,review_book:0,review_history:0,unknown_history_dates:0},reasons={};
   function reject(g,why){report[g==='book'?'review_book':'review_history']++;reasons[why]=(reasons[why]||0)+1;}
   function good(x){return x&&/^[1-9]\d{0,11}$/.test(x.sourceId||'')&&/^[a-zA-Z0-9_-]{1,40}$/.test(x.providerType||'');}
   function observe(x){
     if(!good(x)||x.quarantined||x.deleted===true||x.providerType==='unknown')return;
     if(types.has(x.sourceId)&&types.get(x.sourceId)!==x.providerType)conflicts.add(x.sourceId);
     else types.set(x.sourceId,x.providerType);
   }
   if(cards){scan.memberships.forEach(observe);scan.history.forEach(observe);}
   function add(x,g,last){
     if(!good(x)||x.quarantined){if(cards)return reject(g,x&&x.reason||'source_identity_missing');fail('source_identity_missing');}
     if(cards&&conflicts.has(x.sourceId))return reject(g,'source_type_conflict');
     if(!cards&&types.has(x.sourceId)&&types.get(x.sourceId)!==x.providerType)fail('source_type_conflict');
     var t=types.get(x.sourceId)||x.providerType;if(!cards)types.set(x.sourceId,t);
     var k=g+':'+x.sourceId,old=rows.get(k);
     if(!old||last!==null&&(old.last_seen===null||last>old.last_seen))rows.set(k,{source_id:x.sourceId,target_group:g,provider_type:t,last_seen:last});
   }
   scan.memberships.forEach(function(x){add(x,'book',null);});
   scan.history.forEach(function(x){
     if(x&&x.deleted===true){report.deleted_history++;return;}
     if(cards){
       if(!x||x.quarantined||x.deleted!==false)return reject('history',x&&x.reason||'history_unverified');
       var last=Number.isSafeInteger(x.lastSeen)&&x.lastSeen>0&&x.lastSeen<=999999999999?x.lastSeen:null;
       if(last===null)report.unknown_history_dates++;
       add(x,'history',last);return;
     }
     if(x.deleted!==false||!Number.isSafeInteger(x.lastSeen)||x.lastSeen<1)fail('history_unverified');
     add(x,'history',x.lastSeen);
   });
   if(rows.size>6000)fail('scan_limit');
   var items=Array.from(rows.values()).sort(function(a,b){return a.target_group.localeCompare(b.target_group)||((a.last_seen===null?Number.MAX_SAFE_INTEGER:a.last_seen)-(b.last_seen===null?Number.MAX_SAFE_INTEGER:b.last_seen))||a.source_id.localeCompare(b.source_id);});
   return {items:items,report:report,reasons:reasons};
 }
 function plan(scan){return prepare(scan).items;}
 function kind(t){
   return ['movie','film','documovie','animation','short','3d'].includes(t)?'movie':['serial','tv','series','docuserial','tvshow'].includes(t)?'tv':'';
 }
 function detailKind(item,detail){
   if(!detail||String(detail.id)!==item.source_id||typeof detail.type!=='string')return '';
   var t=detail.type.toLowerCase();
   if(item.provider_type!=='unknown'&&item.provider_type.toLowerCase()!==t)return '';
   return kind(t);
 }
 function imdb(x){
   var s=String(x==null?'':x).replace(/^tt/i,'');
   if(!/^\d{1,12}$/.test(s)||Number(s)<1)return '';
   return 'tt'+String(Number(s)).padStart(7,'0');
 }
 function proof(item,detail,found,full){
   var k=detailKind(item,detail),ext=detail&&imdb(detail.imdb);
   const year=String(detail&&detail.year||'');
   if(!k||!ext||year&&! /^(18|19|20)\d{2}$/.test(year))return null;
   if(!found||!Array.isArray(found.movie_results)||!Array.isArray(found.tv_results))return null;
   var candidates=found.movie_results.map(function(c){return {kind:'movie',card:c};}).concat(found.tv_results.map(function(c){return {kind:'tv',card:c};}));
   if(candidates.length!==1||candidates[0].kind!==k||!full||String(full.id)!==String(candidates[0].card.id)||! /^[1-9]\d{0,11}$/.test(String(full.id))||
     (full.media_type&&full.media_type!==k)||imdb(full.external_ids&&full.external_ids.imdb_id)!==ext||
     (year&&String(full[k==='tv'?'first_air_date':'release_date']||'').slice(0,4)!==year))return null;
   return {media:'tmdb:'+k+':'+full.id,external_id:ext,kind:k,card:Object.assign({},full,{source:'tmdb'})};
 }
 function metadataInput(item,detail){
   var k=detailKind(item,detail),year=String(detail&&detail.year||'');
   if(!k||imdb(detail.imdb)||!/^(18|19|20)\d{2}$/.test(year)||typeof detail.title!=='string')return null;
   if(detail.imdb!=null&&String(detail.imdb).trim()!==''&&String(detail.imdb)!=='0')return null;
   var names=detail.title.split(/\s+\/\s+/).map(function(x){return x.trim();});
   var norm=function(x){return x.normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]/gu,'');};
   if(names.length!==2||names.some(function(x){return x.length>200||norm(x).length<3;})||norm(names[0])===norm(names[1]))return null;
   return {item:{sourceId:item.source_id,kind:k,year:year,title:names[0]},
     detail:{sourceId:item.source_id,identityVerified:true,imdbConflict:false,imdbId:null,originalTitle:names[1],directors:[],runtime:null}};
 }
 return Object.freeze({plan:plan,prepare:prepare,kind:kind,detailKind:detailKind,imdb:imdb,proof:proof,metadataInput:metadataInput});
}
    /* KINOPUB_IMPORT_BEGIN */
    var kpPlan=createKinoImportPlan(),kpBusy=false,kpScanning=false,kpTimer=null,kpLast='off',kpEnabledKey='lsp_kp_import_v1_enabled';
    var hdWaiting=false,kpWaiting=false,lastImportTurn='',kpLastAttempt=0,kpLastFinish=0;
    function kpEnabled(){try{return win.localStorage.getItem(kpEnabledKey)==='1';}catch(ignore){return false;}}
    function kpEnable(on){if(!on)kpWaiting=false;try{if(on)win.localStorage.setItem(kpEnabledKey,'1');else win.localStorage.removeItem(kpEnabledKey);}catch(ignore){}}
    function kpCancel(){if(kpTimer!==null)clearTimeout(kpTimer);kpTimer=null;}
    var kpDiscoverPending=false,kpDiscoveryChecked=false;
    function kpSchedule(delay,discover){kpCancel();if(discover)kpDiscoverPending=true;if(!STOPPED&&!historyStopped&&(kpEnabled()||kpDiscoverPending))kpTimer=setTimeout(function(){kpTimer=null;kpRun();},delay||45000);}
    function kpContext(){
      var a=win.LampaKinoPubImport,p=L.Account&&L.Account.Permit;
      if(STOPPED||!state.auth||!validUUID(state.userId)||!validUUID(state.deviceId)||!a||a.version!==1||
          !p||!p.sync||!p.user||!p.profile||!p.token||!L.Account.Api||typeof L.Account.Api.load!=='function')return null;
      var r=a.context(),uid=String(p.user.id||''),profile=String(p.profile.id==null?'':p.profile.id);
      if(!r||typeof r.scope!=='string'||!r.scope||r.scope.length>1024||typeof r.session!=='string'||
         !/^[A-Za-z0-9_-]{1,60}$/.test(uid)||! /^[A-Za-z0-9_-]{1,60}$/.test(profile))return null;
      return {owner:state.userId,device:state.deviceId,cubUser:uid,cubProfile:profile,session:p.token,sourceScope:r.scope,sourceSession:r.session,adapter:a};
    }
    function kpSame(c){var n=kpContext();return !!n&&['owner','device','cubUser','cubProfile','session','sourceScope','sourceSession','adapter'].every(function(k){return n[k]===c[k];});}
    async function kpOpen(){
      var a=win.LampaKinoPubImport;
      if(!a||a.version!==1||typeof a.open!=='function')throw Error('kinopub_update_required');
      var owner=state.userId,device=state.deviceId;
      await bounded(a.open(),24000,'kinopub_timeout');
      var c=kpContext();if(!c||owner!==c.owner||device!==c.device)throw Error('scope_changed');return c;
    }
    function kpRpc(c,action,data){
      if(!kpSame(c))return Promise.reject(Error('scope_changed'));
      return bounded(new Promise(function(resolve,reject){
        token(function(err,jwt){
          if(err||!jwt||!kpSame(c))return reject(Error('cloud_auth'));
          request('POST','/rest/v1/rpc/lsp_kp_import_v1',{p_action:action,p_device:c.device,p_cub_user:c.cubUser,p_cub_profile:c.cubProfile,p_source:c.sourceScope,p_data:data||{}},jwt,function(e,r){
            if(!kpSame(c))return reject(Error('scope_changed'));
            if(e||!r||typeof r.status!=='string')return reject(Error('cloud_rpc_failed'));resolve(r);
          });
        });
      }),18000,'cloud_timeout');
    }
    async function kpGet(c,path,params){if(!kpSame(c))throw Error('scope_changed');var r=await bounded(c.adapter.get(path,params||{}),24000,'kinopub_timeout');if(!kpSame(c))throw Error('scope_changed');return r;}
    async function kpDump(c){
      if(!kpSame(c))throw Error('scope_changed');
      var r=await bounded(L.Account.Api.load('bookmarks/dump',{dataType:'text'}),CUB_LIMIT,'cub_read_timeout');
      if(!kpSame(c))throw Error('scope_changed');return r;
    }
    async function kpTMDB(c,path,lang){
      var r=await episodeTmdb(path,true,lang?{langs:lang}:undefined);if(!kpSame(c))throw Error('scope_changed');if(!r)throw Error('tmdb_failed');return r;
    }
    function kpItemData(j,extra){return Object.assign({source_id:j.source_id,group:j.target_group,media:j.media_key},extra||{});}
    async function kpFeedback(c,j,code){
      code=/^[a-z_]{1,60}$/.test(code||'')?code:'request_failed';
      await kpRpc(c,'feedback',kpItemData(j,{reason:code}));kpLast=code;
    }
    async function kpProcess(c,j){
      if(!j||! /^[1-9]\d{0,11}$/.test(j.source_id||'')||!['book','history'].includes(j.target_group))throw Error('invalid_work');
      if(j.state==='mapping'){
        var detail=await kpGet(c,'items/'+j.source_id),it=detail&&detail.item,kind=kpPlan.detailKind(j,it),ext=it&&kpPlan.imdb(it.imdb);
        if(Number(detail&&detail.status)!==200||!it||String(it.id)!==j.source_id||
          typeof it.type!=='string'||j.provider_type!=='unknown'&&it.type.toLowerCase()!==j.provider_type.toLowerCase())return kpFeedback(c,j,'mapping_conflict');
        if(!kind)return kpFeedback(c,j,'unsupported_type');
        var proof=null,evidence='verified_external_id';
        if(ext){
          var f=await kpTMDB(c,'find/'+ext+'?external_source=imdb_id');
          var list=kind==='tv'?f.tv_results:f.movie_results,other=kind==='tv'?f.movie_results:f.tv_results;
          if(!Array.isArray(list)||!Array.isArray(other)||list.length!==1||other.length||! /^[1-9]\d{0,11}$/.test(String(list[0].id)))return kpFeedback(c,j,'mapping_missing');
          var full=await kpTMDB(c,kind+'/'+list[0].id+'?append_to_response=external_ids');proof=kpPlan.proof(j,it,f,full);
        }else{
          var input=kpPlan.metadataInput(j,it);
          if(!input)return kpFeedback(c,j,'mapping_missing');
          var reason='mapping_missing',md=await metadataResolver.resolve(input.item,input.detail,function(p,l){return kpTMDB(c,p,l);},function(){return kpEnabled()&&kpSame(c);},function(code){reason=code;},false);
          if(!md||md.method!=='original_local_year')return kpFeedback(c,j,reason);
          proof={media:md.media,card:Object.assign({},md.card,{source:'tmdb'}),external_id:null};
          evidence='matched_metadata';
        }
        if(!proof||!cubExecutor.sanitize(proof.card,proof.media))return kpFeedback(c,j,'mapping_conflict');
        var m=await kpRpc(c,'map',kpItemData(j,{media:proof.media,external_id:proof.external_id,evidence:evidence}));
        if(m.status!=='mapped')return kpFeedback(c,j,m.status);kpLast='mapped';return;
      }
      var parts=String(j.media_key||'').match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
      if(!parts)return kpFeedback(c,j,'mapping_conflict');
      var fullCard=await kpTMDB(c,parts[1]+'/'+parts[2]+'?append_to_response=external_ids'),card=cubExecutor.sanitize(Object.assign({},fullCard,{source:'tmdb'}),j.media_key);
      if(!card)return kpFeedback(c,j,'mapping_conflict');
      if(j.mapping_evidence==='matched_metadata'){
        var check=await kpGet(c,'items/'+j.source_id),input=Number(check&&check.status)===200&&kpPlan.metadataInput(j,check.item);
        var md=input&&await metadataResolver.resolve(input.item,input.detail,function(p,l){return kpTMDB(c,p,l);},function(){return kpEnabled()&&kpSame(c);},undefined,false);
        if(!md||md.method!=='original_local_year'||md.media!==j.media_key)return kpFeedback(c,j,'mapping_conflict');
      }else if(!j.external_id||kpPlan.imdb(fullCard.external_ids&&fullCard.external_ids.imdb_id)!==j.external_id)return kpFeedback(c,j,'mapping_conflict');
      var raw=await kpDump(c),before=cubReader.targetReadback(raw,j.media_key,j.target_group,card,{legacyBook:true});
      if(before.state==='present'&&Number.isSafeInteger(before.version)){
        var seen=await kpRpc(c,'present',kpItemData(j,{revision:before.version,observation:'present'}));kpLast=seen.status;
        if(seen.status==='uncertain')await kpFeedback(c,j,'readback_required');return;
      }
      if(j.state==='uncertain'){await kpFeedback(c,j,'readback_required');return;}
      if(before.state!=='absent'||!Number.isSafeInteger(before.version))return kpFeedback(c,j,before.state==='conflict'?(before.detail||before.reason||'readback_conflict'):'readback_unknown');
      function current(){return kpEnabled()&&kpSame(c)?{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile,sessionEpoch:c.sourceSession}:null;}
      var result=await cubExecutor.deliver({enabled:true,capabilityVerified:true,legacyHistoryVerified:true,group:j.target_group,media:j.media_key,card:card,worker:c.device,legacyBookVerified:true,
        binding:{owner:c.owner,target:target(c),cubAccount:c.cubUser,cubProfile:c.cubProfile},context:current,
        queue:async function(a){if(!current())throw Error('scope_changed');var q=await kpRpc(c,a.action,kpItemData(j,{fence:a.fence,revision:a.revision,observation:a.observation}));
          if(a.action==='arm'&&q.status==='attempted'&&(!q.lease_until||Date.parse(q.lease_until)-Date.now()<10000))throw Error('lease_expired');return q;},
        cub:{dump:function(){if(!current())throw Error('scope_changed');return kpDump(c);},
          add:function(payload){if(!current())throw Error('scope_changed');return bounded(L.Account.Api.load('bookmarks/add',{},payload),10000,'cub_post_timeout');}}});
      kpLast=result.status;
      if(result.status==='confirmed'&&kpSame(c)&&L.Account.Bookmarks&&typeof L.Account.Bookmarks.update==='function')try{L.Account.Bookmarks.update();}catch(ignore){}
      if(!['confirmed','suppressed'].includes(result.status))await kpFeedback(c,j,result.reason||result.status);
    }
    function kpOutstanding(r){
      var c=r&&r.counts||{},n=0;['book','history'].forEach(function(g){var x=c[g]||{};n+=Number(x.mapping||0)+Number(x.ready||0)+Number(x.uncertain||0);});return n;
    }
    function kpReviewCount(r){var c=r&&r.counts||{};return Number((c.book||{}).review||0)+Number((c.history||{}).review||0);}
    async function kpRun(){
      if(STOPPED||historyStopped||!kpEnabled()&&!kpDiscoverPending)return;
      if(win.document&&win.document.visibilityState==='hidden'){kpWaiting=false;kpSchedule(15000);return;}
      if(historyBusy||historyJob)kpWaiting=true;
      if(hdWaiting&&hConfigured()&&lastImportTurn==='kp'&&!historyBusy&&!historyJob){
        kpWaiting=true;if(historyTimer===null)hSchedule(1000,'waiting_busy');kpSchedule(15000);return;
      }
      if(kpBusy||kpScanning||running||deliveryBusy||historyBusy||sourceJob||historyJob){kpSchedule(15000);return;}
      kpWaiting=false;lastImportTurn='kp';kpBusy=true;kpLastAttempt=Date.now();
      try{
        var c=await kpOpen(),r;
        if(kpDiscoverPending){
          r=await kpRpc(c,'status');
          // Existing frozen job is the authority. Never start a new job or
          // resume a paused one solely because a local flag was lost.
          if(r.status==='import_status'&&r.phase==='running'&&(kpOutstanding(r)||kpReviewCount(r)&&Number(r.repair_revision||0)<5))kpEnable(true);
          else if(r.status==='import_none'||r.status==='import_status'){kpEnable(false);}
          else {kpLast=r.status;return;}
          kpDiscoverPending=false;kpDiscoveryChecked=true;
          if(!kpEnabled()){kpLast=kpReviewCount(r)?'completed_with_exceptions':'completed';return;}
        }
        r=await kpRpc(c,'work',{repair_revision:5});
        if(r.status!=='import_status'||r.phase!=='running'){
          kpLast=r.status;
          if(r.status==='import_none'||r.status==='import_status'&&r.phase==='paused')kpEnable(false);
          return;
        }
        if(!Array.isArray(r.work)||r.work.length>3)throw Error('invalid_work');
        for(var i=0;i<r.work.length&&kpEnabled()&&kpSame(c);i++){
          try{await kpProcess(c,r.work[i]);}catch(e){if(kpSame(c))await kpFeedback(c,r.work[i],errorCode(e));else throw e;}
        }
        r=await kpRpc(c,'status');
        if(r.status==='import_status'&&!kpOutstanding(r)){kpLast=kpReviewCount(r)?'completed_with_exceptions':'completed';kpEnable(false);}
      }catch(e){kpLast=errorCode(e);}
      finally{kpLastFinish=Date.now();kpBusy=false;if(hdWaiting&&hConfigured())hSchedule(1000,'waiting_busy');kpSchedule(45000);}
    }
    async function kpPrepare(){
      if(kpScanning||kpBusy)return;
      kpScanning=true;
      var lastPage=null;
      function safeNumber(v){return (typeof v==='number'||typeof v==='string')&&/^\d{1,8}$/.test(String(v))?String(v):'нет';}
      function describe(path,params,r){
        if(path!=='history'&&!/^bookmarks\/\d+$/.test(path))return;
        var p=r&&r.pagination||{},list=path==='history'?r&&r.history:r&&r.items;
        lastPage={collection:path==='history'?'История':'Папка избранного',page:safeNumber(params&&params.page),current:safeNumber(p.current),total:safeNumber(p.total),perpage:safeNumber(p.perpage),count:safeNumber(p.total_items),rows:Array.isArray(list)?String(list.length):'нет'};
      }
      try{
        var c=await kpOpen(),existing=await kpRpc(c,'status');
        if(existing.status!=='import_none'){kpLast=existing.status;return kpShow(c,existing);}
        var raw=await kpGet(c,'bookmarks');
        if(Number(raw&&raw.status)!==200||!Array.isArray(raw.items)||raw.items.length>10)throw Error('folder_scan_limit');
        var ids=raw.items.map(function(f){return String(f&&f.id||'');});
        var scan=await cubReader.kinoPubRead({get:async function(p,q){var r=await kpGet(c,p,q);describe(p,q,r);return r;},context:function(){return kpSame(c)?{scope:c.sourceScope,session:c.sourceSession}:null;},selectedFolders:ids,history:true,maxPages:20,historyMode:'cards'});
        var got=scan.folders.map(function(f){return f.id;}).sort();
        if(JSON.stringify(got)!==JSON.stringify(ids.slice().sort()))throw Error('folder_scan_changed');
        var prepared=kpPlan.prepare(scan),items=prepared.items,summary=prepared.report,b=items.filter(function(x){return x.target_group==='book';}).length,h=items.length-b;
        kpLast='snapshot_verified';
        var preview=[{title:'Исходные строки: избранное '+summary.book_rows+' · история '+summary.history_rows},
          {title:'Карточки после дедупликации: избранное '+b+' · история '+h},
          {title:'Исключено: удалённые '+summary.deleted_history+' · требуют проверки '+(summary.review_book+summary.review_history)},
          {title:'История без подтверждённой даты: '+summary.unknown_history_dates+' строк. Карточки не теряются.'}];
        Object.keys(prepared.reasons).forEach(function(k){preview.push({title:k+': '+prepared.reasons[k]});});
        preview.push({title:'Отмена'});
        if(items.length)preview.push({title:'Запустить разовый импорт',approve:true});
        L.Select.show({title:'KinoPub → CUB: только отсутствующие карточки',items:preview,
          onSelect:async function(x){if(!x||!x.approve)return;try{
            if(!kpSame(c))throw Error('scope_changed');
            var r=await kpRpc(c,'start',{items:items,scan_report:summary});if(r.status!=='import_status')throw Error(r.status);
            kpEnable(true);kpSchedule(1000);kpShow(c,r);
          }catch(e){note('KinoPub: '+errorCode(e));}}});
      }catch(e){kpLast=errorCode(e);
        if(lastPage&&L.Select&&typeof L.Select.show==='function'){
          L.Select.show({title:'KinoPub: импорт не запущен',items:[
            {title:'Ошибка: '+kpLast},
            {title:lastPage.collection+' · запрос страницы '+lastPage.page},
            {title:'current: '+lastPage.current+' · total: '+lastPage.total},
            {title:'perpage: '+lastPage.perpage+' · total_items: '+lastPage.count},
            {title:'Получено строк: '+lastPage.rows}
          ]});
        }else note('KinoPub: '+kpLast+'; импорт не запущен');
      }
      finally{kpScanning=false;}
    }
    function kpShow(c,r){
      var rows=[{title:'KinoPub → CUB · '+kpLast},{title:'Без удаления, без обратной записи и таймкодов'},{title:'Последняя попытка: '+hTime(kpLastAttempt)+' · завершение: '+hTime(kpLastFinish)}];
      if(r.status==='import_none')rows.push({title:'Считать все папки и историю',action:'prepare'});
      else if(r.status==='import_status'){
        var s=r.scan_report||{};
        if(r.progress)rows.push({title:'Последняя подтверждённая карточка: '+hTime(Date.parse(r.progress.last_success||''))+' · отложено '+(r.progress.deferred||0)+' · без подтверждения '+(r.progress.uncertain||0)});
        if(Object.prototype.hasOwnProperty.call(s,'history_rows'))rows.push({title:'Исходные строки: '+s.book_rows+' / '+s.history_rows+' · требуют проверки '+(s.review_book+s.review_history)+' · удалённые '+s.deleted_history});
        ['book','history'].forEach(function(g){
          var q=r.counts&&r.counts[g]||{},sum=Object.keys(q).reduce(function(n,k){return n+Number(q[k]||0);},0);
          rows.push({title:(g==='book'?'Избранное':'История')+': '+sum+' · добавлено '+(q.confirmed||0)+' · уже есть '+(q.present||0)+' · ранее было '+(q.suppressed||0)+' · проверка '+(q.review||0)+' · осталось '+((q.mapping||0)+(q.ready||0)+(q.uncertain||0))});
        });
        if(r.phase==='paused'&&(kpOutstanding(r)||kpReviewCount(r)))rows.push({title:'Продолжить импорт',action:'resume'});
        else if(kpOutstanding(r))rows.push({title:'Приостановить импорт',action:'pause'});
        else if(kpReviewCount(r)){rows.push({title:'Завершено с исключениями: '+kpReviewCount(r)});if(Number(r.repair_revision||0)<5)rows.push({title:'Проверить исключения новой версией',action:'retry_upgrade'});}
        rows.push({title:'Обновить статус',action:'refresh'});
        if(r.review&&r.review.length)r.review.forEach(function(x){rows.push({title:'ID '+x.source_id+' · '+x.reason});});
        if(r.progress&&r.progress.next_retry)rows.push({title:'Следующая отложенная проверка: '+hTime(Date.parse(r.progress.next_retry))});
      }else rows.push({title:'Статус: '+r.status});
      L.Select.show({title:'Одноразовый импорт KinoPub',items:rows,onSelect:async function(x){
        if(!x||!x.action)return;if(x.action==='prepare')return kpPrepare();
        if(x.action==='refresh')return kpReport();
        try{if(!kpSame(c))throw Error('scope_changed');
          if(x.action==='pause'){kpDiscoverPending=false;kpDiscoveryChecked=true;kpEnable(false);kpCancel();}
          if(x.action==='retry_upgrade'){kpSchedule(1000,true);return;}
          var next=await kpRpc(c,x.action);if(x.action==='resume'&&next.status==='import_status'){kpEnable(true);kpSchedule(1000);}kpShow(c,next);
        }catch(e){note('KinoPub: '+errorCode(e));}
      }});
    }
    async function kpReport(){
      if(kpBusy||kpScanning){note('KinoPub: сверка выполняется');return;}
      try{var c=await kpOpen(),r=await kpRpc(c,'status');kpShow(c,r);}
      catch(e){note('KinoPub: '+errorCode(e));}
    }
    /* KINOPUB_IMPORT_END */
    function foreground(){
      if(STOPPED)return;
      if(!kpDiscoveryChecked&&!kpDiscoverPending&&win.LampaKinoPubImport&&!kpBusy&&!kpScanning)kpSchedule(1000,true);
      else if((kpEnabled()||kpDiscoverPending)&&kpTimer===null&&!kpBusy)kpSchedule(1000);
      hForeground();
      if(running||historyBusy||historyJob||Date.now()-lastAt<INTERVAL)return;
      var d;try{d=read();}catch(ignore){return;}
      if(d&&d.enabled)scan(false);
    }
    function start(){historyStopped=false;schedule();if(win.LampaKinoPubImport||kpEnabled())kpSchedule(15000,true);}
    function stop(){historyStopped=true;kpDiscoverPending=false;kpDiscoveryChecked=false;hCancel();clearTimer();kpCancel();showWhenDone=false;}
    return {toggle:toggle,toggleDelivery:toggleDelivery,scan:function(){scan(true);},report:report,historyReport:hReport,kpReport:kpReport,foreground:foreground,start:start,stop:stop,verifyHDRezkaCard:verifyHDRezkaCard};
  })();

  function registerSettings() {
    if (!L.SettingsApi || !L.SettingsApi.addComponent) return;
    L.SettingsApi.addComponent({component:'lampa_sync_pro',name:'Lampa Sync Pro',
      icon:'<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12a8 8 0 0 1 14-5"/><path d="M18 3v4h-4"/><path d="M20 12a8 8 0 0 1-14 5"/><path d="M6 21v-4h4"/></svg>'});
    function button(name,label,description,action) {
      L.SettingsApi.addParam({component:'lampa_sync_pro',
        param:{name:name,type:'button'},field:{name:label,description:description},onChange:action});
    }
    button('lsp_account_status','Аккаунт / состояние','Показать подключение и очередь',function(){
      var s=status();
      note(s.authenticated ? ('Подключён: ' + s.email + ', очередь: ' + s.queued +
        ', ревизия: ' + s.revision + ', Realtime: ' + s.realtime) : 'Аккаунт не подключён');
    });
    button('lsp_device_info','Это устройство','Показать платформу, ID и выбранный плеер',function(){
      note(platformLabel(detectedPlatform())+' #'+state.deviceId.slice(0,8)+
        ', плеер: '+devicePlayer());
    });
    button('lsp_device_name','Название этого устройства',
      'Указать название, которое появится в списке устройств',function(){
        renameDevice(state.deviceId,'');
    });
    button('lsp_devices','Все устройства','Посмотреть ID, платформу и задать имена',
      showDevices);
    button('lsp_device_player','Плеер этого устройства',
      'Указывать вручную: определение плеера автоматически ненадёжно',function(){
        if(!L.Select || !L.Select.show)return note('Выбор плеера недоступен');
        L.Select.show({title:'Плеер (выбирается вручную)',
          items:[{title:'Не определён',player:'unknown'},{title:'Vimu',player:'vimu'},
            {title:'VLC',player:'vlc'},{title:'IINA',player:'iina'},
            {title:'Встроенный Lampa',player:'native'}],
          onSelect:function(item){
            L.Storage.set('lsp_device_player',item.player);
            registerDevice(true);
          }});
      });
    button('lsp_login','Войти','Email и пароль Supabase Auth',function(){login(false);});
    button('lsp_register','Зарегистрироваться','При включённой проверке email придёт письмо',function(){login(true);});
    button('lsp_sync_now','Синхронизировать сейчас','Загрузить изменения и отправить очередь',function(){sync(true);});
    button('lsp_universal_favorites_toggle','Universal Sync: автосверка избранного','Пилот на одном устройстве. Все коллекции HDRezka, без записи в CUB.',universalFavorites.toggle);
    button('lsp_universal_favorites_scan','Universal Sync: проверить сейчас','Полная сверка источника и CUB; только чтение.',universalFavorites.scan);
    button('lsp_universal_favorites_status','Universal Sync: состояние','Базовая сверка, очередь; выбери новую карточку для ручного подтверждения.',universalFavorites.report);
    button('lsp_universal_favorites_delivery','Universal Sync: доставка в CUB','Включить или выключить доставку новых закладок на одном устройстве.',universalFavorites.toggleDelivery);
    button('lsp_universal_history','Universal Sync: история просмотров','Наблюдение сайта, обычная история CUB. Подробный журнал и таймкод не записываются.',universalFavorites.historyReport);
    button('lsp_kp_import','KinoPub: разовый импорт в CUB','Все папки и отсутствующие карточки истории; только добавление.',universalFavorites.kpReport);
    button('lsp_import_legacy','Импортировать историю «Продолжить»',
      'Перенести только отсутствующие в облаке записи ARST без удаления исходных данных',
      importLegacyHistory);
    button('lsp_torrserver_check','Проверить таймкод TorrServer',
      'Считать /viewed последнего воспроизведённого торрента',function() {
        if (!lastTorrent || state.userId!==lastTorrent.owner)
          return note('Нет последней серии для проверки');
        captureTorrViewed(lastTorrent,'progress',true,function(err,value) {
          if (err) return note('TorrServer: '+str(err.message).slice(0,45));
          if (!value) return note('TorrServer вернул 0: позиция не записана');
          note('TorrServer: '+Math.floor(value/60)+':'+('0'+Math.floor(value%60)).slice(-2));
        });
      });
    L.SettingsApi.addParam({component:'lampa_sync_pro',
      param:{name:'lsp_capture',type:'trigger',default:true},
      field:{name:'Сохранять просмотр торрентов',
        description:'Только подтверждённое воспроизведение; HDRezka пока не затрагивается'},
      onChange:function(v){L.Storage.set('lsp_capture',v===true||v==='true');}});
    L.SettingsApi.addParam({component:'lampa_sync_pro',
      param:{name:'lsp_auto_next_complete',type:'trigger',default:true},
      field:{name:'Отмечать предыдущую серию при запуске следующей',
        description:'Без таймкода: только соседние серии одного сезона; ручной сброс сохраняется'},
      onChange:function(v){L.Storage.set('lsp_auto_next_complete',v===true||v==='true');}});
    L.SettingsApi.addParam({component:'lampa_sync_pro',
      param:{name:'lsp_hdrezka_shadow',type:'trigger',default:false},
      field:{name:'HDRezka: диагностика SHADOW',description:'Только локальная проверка событий, без записи в облако'},
      onChange:function(v){var on=v===true||v==='true';L.Storage.set('lsp_hdrezka_shadow',on);
        if(!on){pilotBinding=null;save();}hdrezkaShadow.drain();if(on)hdrezkaShadow.restoreApproval();}});
    button('lsp_hdrezka_pilot','HDRezka: режим PILOT','По умолчанию выключен. Только подтверждённая серия и встроенный плеер',function(){
      if(!L.Select||typeof L.Select.show!=='function')return note('Меню недоступно');
      L.Select.show({title:'HDRezka: пилот на этом устройстве',items:[
        {title:'Отмена',mode:'cancel'},
        {title:'Выключить новые облачные сеансы',mode:'off'},
        {title:'Включить без резервной копии базы (тестовый режим)',mode:'on'}
      ],onSelect:function(item){
        if(!item||['on','off'].indexOf(item.mode)<0)return;
        hdrezkaShadow.setPilot(item.mode==='on',function(ok){
          note(ok?(item.mode==='on'?'PILOT включён на этом устройстве; подтвердите эпизод':'PILOT выключен для новых сеансов'):'Не удалось сохранить режим PILOT');
        });
      }});
    });
    button('lsp_hdrezka_approve_preview','HDRezka: подтвердить соответствие эпизода','Только после независимой проверки карточки, фильма и серии',function(){
      if(!L.Select||typeof L.Select.show!=='function')return note('Меню подтверждения недоступно');
      var report=hdrezkaShadow.api.report(), last=report.last;
      if(!last||!last.contract_shape)return note('Нет корректного события HDRezka');
      L.Select.show({title:'Подтверждение совпадения контента',items:[
        {title:'Отмена',confirm:false},
        {title:'Проверил: '+last.media_key+' · '+last.episode_key+' · HDRezka '+last.film_id,confirm:true}
      ],onSelect:function(item){
        // A stale confirmation dialog cannot approve a different launch.
        var now=hdrezkaShadow.api.report().last;
        if(!item||!item.confirm||!now||JSON.stringify(last)!==JSON.stringify(now))return;
        if(hdrezkaShadow.approveLast())note('Эпизод подтверждён на этом устройстве; '+(hdrezkaShadow.pilotEnabled()?'следующий встроенный запуск использует PILOT':'запись HDRezka выключена'));
      }});
    });
    button('lsp_hdrezka_report','HDRezka: отчёт диагностики','Счётчики и последнее событие; без токенов',function(){
      var r=hdrezkaShadow.api.report();
      if(L.Select && typeof L.Select.show==='function'){
        var rows=[{title:'Режим: '+r.mode}];
        Object.keys(r.counts).forEach(function(k){rows.push({title:k+': '+r.counts[k]});});
        if(r.last)Object.keys(r.last).forEach(function(k){rows.push({title:k+': '+String(r.last[k])});});
        else rows.push({title:'Пока нет событий HDRezka'});
        if(r.preview)Object.keys(r.preview).forEach(function(k){rows.push({title:'preview_'+k+': '+String(r.preview[k])});});
        L.Select.show({title:'HDRezka · SHADOW',items:rows,onSelect:function(){}});
      }else note(r.mode+' · '+JSON.stringify(r.counts)+(r.last?' · '+JSON.stringify(r.last):''));
    });
    button('lsp_logout','Выйти и очистить кэш','Удаляет локальную очередь и сессию',
      logout);
  }
  function boot() {
    if (loaded || STOPPED) return;
    loadState(function(saved) {
      if (STOPPED) return;
      sanitizeSaved(saved);
      if (!state.deviceId) state.deviceId=uuid();
      loaded=true;
      hdrezkaShadow.restoreApproval();
      restoreLastTorrent();
      save();
      registerIdentity();
      if (!state.deviceId) {
        note('Случайный идентификатор недоступен в этом WebView');
        return;
      }
      registerSettings();
      universalFavorites.start();
      installCapture();
      win.__AlexgoodPluginRuntime = win.__AlexgoodPluginRuntime || {};
      win.__AlexgoodPluginRuntime['alexgood321/lampa-sync-pro/lampa-sync-pro.js'] = {
        ready: true, version: VERSION, channel: CHANNEL, started_at: Date.now()
      };
      subscribe(L.Listener,'full',visibleCard);
      if (state.auth) { registerDevice(); sync(false); realtimeStart(); }
      if (win.addEventListener) {
        win.addEventListener('online',onOnline);
        win.addEventListener('offline',onOffline);
        win.addEventListener('focus',onForeground);
        win.addEventListener('pageshow',onForeground);
      }
      if (win.document && typeof win.document.addEventListener==='function')
        win.document.addEventListener('visibilitychange',onVisibility);
    });
  }
  function onOnline(){retryAfter=0;universalFavorites.foreground();realtimeStart();sync(false);}
  function onOffline(){realtimeStop();rtState='offline';}
  function onVisibility(){
    if (win.document && win.document.visibilityState==='hidden') {
      realtimeStop();
      rtState='paused';
    } else onForeground();
  }
  function onForeground(){
    if (STOPPED || !loaded || !state.auth) return;
    if (win.document && win.document.visibilityState==='hidden') return;
    universalFavorites.foreground();
    registerDevice();
    realtimeStart();
    if (Date.now()-lastSuccessfulSync<20000) return;
    sync(false);
  }
  function destroy() {
    universalFavorites.stop();
    hdrezkaShadow.clear();
    cancelFastTorrentPreload();
    finishResumeLoading();
    STOPPED=true;
    realtimeStop();
    stopOnlineResume();
    cancelTorrentResume();
    abandonTorrentPrefetch();
    resumeFilesCache=null;
    cancelTorrentFocus();
    clearTorrPoll();
    if (sendTimer) clearTimeout(sendTimer);
    subscriptions.forEach(function(s) {
      if (s.listener && typeof s.listener.remove==='function')
        s.listener.remove(s.kind,s.handler);
    });
    subscriptions=[];
    stateListeners=[];
    if (win.removeEventListener) {
      win.removeEventListener('online',onOnline);
      win.removeEventListener('offline',onOffline);
      win.removeEventListener('focus',onForeground);
      win.removeEventListener('pageshow',onForeground);
    }
    if (win.document && typeof win.document.removeEventListener==='function')
      win.document.removeEventListener('visibilitychange',onVisibility);
    if (db) {try{db.close();}catch(ignore){}}
    if (win.__AlexgoodPluginRuntime &&
        win.__AlexgoodPluginRuntime['alexgood321/lampa-sync-pro/lampa-sync-pro.js']) {
      win.__AlexgoodPluginRuntime['alexgood321/lampa-sync-pro/lampa-sync-pro.js'].ready=false;
    }
    win.plugin_lampa_sync_pro_ready=false;
    win.plugin_lampa_sync_pro_destroy=null;
  }
  win.plugin_lampa_sync_pro_destroy=destroy;
  win.LampaSyncPro={status:status,sync:function(){sync(true);},destroy:destroy,
    getResume:function(card){var key=typeof card==='string'?card:mediaKey(card),rec=findCachedResume(key);
      return rec&&rec.source_kind==='hdrezka'?hdrezkaShadow.resumeRecord(key,rec):rec;},
    episodeViewVersion:1,getEpisodeView:getEpisodeView,verifyHDRezkaCard:universalFavorites.verifyHDRezkaCard,verifyKinoPubCard:verifyKinoPubCard,verifyEpisodeNumbers:verifyEpisodeNumbers,getEpisodeState:getEpisodeState,markEpisode:markEpisode,onChange:onStateChange,
    importLegacy:importLegacyHistory,hdrezkaShadow:hdrezkaShadow.api};
  if (win.appready) boot();
  else subscribe(L.Listener,'app',function(e){if(e && e.type==='ready')boot();});
})(typeof window==='undefined' ? null : window);
