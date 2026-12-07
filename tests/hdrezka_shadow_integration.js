'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),{test}=require('node:test');
const sync=fs.readFileSync(path.join(__dirname,'../lampa-sync-pro.js'),'utf8');
const contract=fs.readFileSync(path.join(__dirname,'../adapters/hdrezka-v1.cjs'),'utf8')
  .replace(/^'use strict';\s*/,'').replace(/module\.exports=\{VERSION,validate\};\s*$/,'').trim();
const hdPath=process.env.HDREZKA_JS;
if(!hdPath)throw Error('HDREZKA_JS must point to the pinned integration branch checkout');
const hd=fs.readFileSync(hdPath,'utf8');
assert.ok(hd.includes('    bootstrap();\n})();'));
function hdHooks(code){return code.replace('    bootstrap();\n})();',
  '    window.__prepareHdrezka=rezkaShadowPrepare;window.__launchHdrezka=rezkaWatchLaunch;window.__installHdrezka=rezkaWatchInstall;\n})();');}
const hdSource=hdHooks(hd);

function harness({enabled=true,loadHdFirst=false,writer=false,saved=null,installLegacy=false,deviceOverride=null,remote=null,oldSync=false,oldHd=false}={}){
  const settings={},local={},requests=[],events=[],notices=[];
  const storage={lsp_hdrezka_shadow:enabled,rezka_domain:'https://rezka.example.invalid/',rezka_bridge_url:'https://bridge.example.invalid',rezka_bridge_token:'a'.repeat(64)};
  const user='11111111-1111-4111-8111-111111111111';
  const device=deviceOverride||'22222222-2222-4222-8222-222222222222';
  let clock=1000000,rev=0,random=0;
  let pushFailure=null,persistenceFailure=false;
  const attempts=[];
  local.lampa_sync_pro_local_v1=JSON.stringify({schema:1,userId:user,deviceId:device,
    auth:{access_token:'synthetic-jwt',refresh_token:'synthetic-refresh',expires_at:999999999,email:'test@example.invalid'},
    seq:0,revision:0,outbox:[],snapshot:null,pilotBinding:writer?{owner:user,device,backupWaived:true}:null});
  if(saved){local.lampa_sync_pro_local_v1=saved;const x=JSON.parse(saved);rev=x.revision;random=1000;}
  if(remote)rev=remote.revision;
  function bus(){const m={};return{follow(k,fn){(m[k]|| (m[k]=[])).push(fn);},
    remove(k,fn){m[k]=(m[k]||[]).filter(f=>f!==fn);},
    emit(k,e){(m[k]||[]).slice().forEach(fn=>fn(e));},count(k){return(m[k]||[]).length;}};}
  const player=bus(),video=bus(),listener=bus(),timeline=bus();
  function XHR(){this.headers={};}
  XHR.prototype.open=function(method,url){this.method=method;this.url=url;};
  XHR.prototype.setRequestHeader=function(k,v){this.headers[k]=v;};
  XHR.prototype.send=function(body){
    requests.push(this.url);let response={status:'ok'};
    if(this.url.includes('lsp_sync_snapshot'))response=remote?{...remote,revision:rev}:{status:'ok',revision:rev,watch_state:[],source_progress:[],resume_pointers:[]};
    if(this.url.includes('lsp_sync_push')){
      const batch=JSON.parse(body).p_events;attempts.push(batch);
      if(pushFailure){const err=pushFailure;pushFailure=null;if(err==='network'){this.onerror();return;}
        this.status=400;this.responseText=JSON.stringify({code:'P0001',message:err});this.onload();return;}
      events.push(...batch);rev+=batch.length;
      response={status:'ok',revision:rev,accepted:batch.length,duplicates:0,ignored:0};
    }
    this.status=200;this.responseText=JSON.stringify(response);this.onload();
  };
  XHR.prototype.abort=function(){};
  const context=vm.createContext({console:{log(){}},URL,XMLHttpRequest:XHR,
    Date:{now:()=>clock},setTimeout(){return 1;},clearTimeout(){},setInterval(){return 1;},clearInterval(){},
    appready:true,navigator:{userAgent:'test'},crypto:{getRandomValues(a){random++;for(let i=0;i<a.length;i++)a[i]=(random*17+i*31)&255;return a;}},
    localStorage:{getItem:k=>local[k]||null,setItem:(k,v)=>{if(persistenceFailure)throw Error('storage error');local[k]=String(v);}},
    Lampa:{Listener:listener,Player:{listener:player},PlayerVideo:{listener:video},Timeline:{listener:timeline},
      Storage:{get:(k,d)=>Object.hasOwn(storage,k)?storage[k]:d,set:(k,v)=>{storage[k]=v;}},
      SettingsApi:{addComponent(){},addParam(p){settings[p.param.name]=p;}},
      Noty:{show(t){notices.push(String(t));}}}});
  context.window=context;
  function run(src){return vm.runInContext(src,context,{timeout:5000});}
  const runtime=oldSync?fs.readFileSync(process.env.OLD_SYNC_JS,'utf8'):sync;
  const provider=oldHd?hdHooks(fs.readFileSync(process.env.OLD_HDREZKA_JS,'utf8')):hdSource;
  if(loadHdFirst){run(provider);if(installLegacy)run('__installHdrezka()');run(runtime);}else{run(runtime);run(provider);if(installLegacy)run('__installHdrezka()');}
  function prepare(overrides='{}',info='{}',season='{}',episode='{}'){
    return run('(()=>{const play={url:"https://cdn.example.invalid/secret"};'+
      '__prepareHdrezka(Object.assign({film_id:"777",is_series:true},'+info+'),'+
      'Object.assign({id:42,source:"tmdb",media_type:"tv"},'+overrides+'),'+
      '{id:"4",name:"Studio"},Object.assign({id:"31",name:"Сезон 2"},'+season+'),'+
      'Object.assign({episode_id:"98",name:"3 серия"},'+episode+'),play);return play;})()');
  }
  return {context,run,prepare,player,video,listener,settings,storage,requests,events,local,notices,
    report:()=>context.LampaSyncPro.hdrezkaShadow.report(),api:()=>context.LampaSyncPro,
    clock:(v)=>{clock=v;},attempts,failPush:v=>{pushFailure=v;},failPersistence:v=>{persistenceFailure=v;}};
}
function begin(h,p,external=false){
  h.player.emit('create',{data:p});
  if(!external&&p.__lsp_hdrezka_shadow_v1)
    h.api().hdrezkaShadow.claimNative(p.__lsp_hdrezka_shadow_v1);
  h.player.emit(external?'external':'start',p);
}
test('embedded validator exactly matches the tested pure contract',()=>{
  const body=sync.split('/* HDREZKA_CONTRACT_BEGIN */')[1].split('/* HDREZKA_CONTRACT_END */')[0].trim();
  assert.equal(body,contract);
  assert.match(hd,/rezkaShadowPrepare\(info, object\.movie \|\| \{\}, voice,[\s\S]*?Lampa\.Player\.play\(play\)/);
});
test('disabled and old/missing consumer leave original play object untouched',()=>{
  const h=harness({enabled:false});
  assert.equal(h.prepare().__lsp_hdrezka_shadow_v1,undefined);
  assert.equal(h.report().mode,'LEGACY');
  h.context.LampaSyncPro={};
  assert.equal(h.prepare().__lsp_hdrezka_shadow_v1,undefined);
  h.context.LampaSyncPro={hdrezkaShadow:{version:2,prepare(){throw Error('unexpected');}}};
  assert.equal(h.prepare().__lsp_hdrezka_shadow_v1,undefined);
  h.context.LampaSyncPro={hdrezkaShadow:{version:1,prepare(){throw Error('unexpected');}}};
  assert.equal(h.prepare().__lsp_hdrezka_shadow_v1,undefined);
});
test('two actual runtime files: candidate, marker, start, timecode, close; no queue, RPC or new listeners',()=>{
  const h=harness({loadHdFirst:true}),before=h.requests.length;
  const p=h.prepare();assert.ok(p.__lsp_hdrezka_shadow_v1);
  begin(h,p);h.video.emit('timeupdate',{current:120,duration:200});
  h.video.emit('timeupdate',{current:185,duration:200});
  h.video.emit('timeupdate',{current:50,duration:200});
  h.player.emit('destroy',{});
  const r=h.report();assert.equal(r.last.media_key,'tmdb:tv:42');assert.equal(r.last.episode_key,'s2:e3');
  assert.equal(r.last.season_id,'31');assert.equal(r.last.episode_id,'98');assert.equal(r.last.translator_id,'4');
  assert.equal(r.last.mapping,'unverified');assert.equal(r.last.contract_shape,true);
  assert.equal(r.last.phase,'closed');assert.equal(r.last.position_seconds,50);
  assert.equal(r.counts.threshold_observed,1);assert.equal(r.counts.observed_timecode,1);
  assert.equal(h.requests.length,before);assert.equal(h.api().status().queued,0);
  assert.equal(h.events.length,0);assert.equal(h.video.count('timeupdate'),1);
  assert.doesNotMatch(JSON.stringify(r),/cdn\.example|synthetic-jwt|synthetic-refresh|11111111|22222222/);
  assert.doesNotMatch(h.local.lampa_sync_pro_local_v1,/cdn\.example|hdrezka.*source_recipe/);
});
test('external event is handoff only, not watched or progress',()=>{
  const h=harness();const p=h.prepare();begin(h,p,true);
  h.video.emit('timeupdate',{current:190,duration:200});
  assert.equal(h.report().counts.external_handoff,1);
  assert.equal(h.report().counts.observed_timecode,undefined);
  assert.equal(h.report().last.position_seconds,0);
  assert.equal(h.api().status().queued,0);
});
test('unknown card identity and ambiguous series labels remain unverified; IDs never used as numbering',()=>{
  const h=harness();let p=h.prepare('{source:"custom"}','{}','{name:"Special"}','{name:"Финал"}');begin(h,p);
  assert.equal(h.report().last.media_key,'');assert.equal(h.report().last.episode_key,'');
  assert.equal(h.report().last.contract_shape,false);
  assert.equal(h.report().last.mapping,'unverified');
  assert.equal(h.report().last.episode_id,'98');assert.equal(h.api().status().queued,0);
});
test('one shot marker, stale starts, aborted create, expiry, logout and setting disable',()=>{
  const h=harness();let p=h.prepare();h.player.emit('start',p);
  assert.equal(h.report().counts.start_signal,undefined);
  begin(h,p);h.player.emit('start',p);assert.equal(h.report().counts.start_signal,1);
  h.player.emit('destroy',{});begin(h,p);assert.equal(h.report().counts.start_signal,1);
  p=h.prepare();h.clock(1120001);begin(h,p);assert.equal(h.report().counts.start_signal,1);
  p=h.prepare();h.settings.lsp_logout.onChange();begin(h,p);
  assert.equal(h.report().counts.start_signal,undefined);
  p=h.prepare();h.settings.lsp_hdrezka_shadow.onChange(false);begin(h,p);
  assert.equal(h.report().mode,'LEGACY');assert.equal(h.report().last,null);
  assert.equal(h.api().status().queued,0);
});
test('malformed provider recipe blocks generic stale torrent and next normal torrent still works',()=>{
  const h=harness(),file={card:{source:'tmdb',media_type:'tv',id:987,name:'Other series'},torrent_hash:'0123456789abcdef0123456789abcdef01234567',id:1,path:'S01E01.mkv',season:1,episode:1,url:'https://example.invalid/torrent'};
  h.listener.emit('torrent_file',{type:'onenter',element:file});
  const p=h.prepare('{}','{film_id:"bad"}');
  assert.equal(p.__lsp_hdrezka_shadow_v1,'invalid');begin(h,p);
  h.video.emit('timeupdate',{current:130,duration:200});h.player.emit('destroy',{});
  assert.equal(h.api().status().queued,0);assert.equal(h.report().counts.invalid,1);
  h.listener.emit('torrent_file',{type:'onenter',element:file});begin(h,file);
  h.video.emit('timeupdate',{current:30,duration:200});
  h.player.emit('destroy',{});
  assert.ok(h.api().status().queued>=1);h.api().sync();
  assert.ok(h.events.length>=1);assert.ok(h.events.every(e=>e.source_kind==='torrent'));
});
test('second launch supersedes pending marker; no attribution to other source or stale quality URL',()=>{
  const h=harness();const first=h.prepare(),second=h.prepare('{id:43}');
  begin(h,first);assert.equal(h.report().counts.start_signal,undefined);
  const third=h.prepare('{id:44}');h.player.emit('create',{data:third});
  third.url='https://cdn.example.invalid/another-quality';
  h.player.emit('start',third);
  assert.equal(h.report().last.media_key,'tmdb:tv:44');
  h.player.emit('start',second);assert.equal(h.report().last.media_key,'tmdb:tv:44');
  h.video.emit('timeupdate',{current:NaN,duration:200});
  h.video.emit('timeupdate',{current:210,duration:100});
  assert.equal(h.report().counts.bad_timecode,2);
});

test('browser pilot core parity and rehearsal never writes or mutates shared queue',()=>{
  const expected=fs.readFileSync(path.join(__dirname,'../adapters/hdrezka-pilot-v1.cjs'),'utf8')
    .replace(/^'use strict';\s*/,'').replace("const {validate}=require('./hdrezka-v1.cjs');","")
    .replace(/module\.exports=\{admit,preflight,planBatch,selectResume,matchesApproval\};\s*$/,'').trim();
  assert.equal(sync.split('/* HDREZKA_PILOT_BEGIN */')[1].split('/* HDREZKA_PILOT_END */')[0].trim(),expected);
  const h=harness();
  let dialog;
  h.context.Lampa.Select={show(o){dialog=o;}};
  const p=h.prepare();begin(h,p);
  h.video.emit('timeupdate',{current:20,duration:200});h.player.emit('destroy',{});
  assert.equal(h.report().preview,null);
  h.settings.lsp_hdrezka_approve_preview.onChange();
  assert.ok(dialog.items[1].confirm);
  dialog.onSelect(dialog.items[1]);
  assert.equal(h.report().counts.operator_approval,1);
  const before=h.requests.length;
  const q=h.prepare();begin(h,q);
  h.video.emit('timeupdate',{current:50,duration:200});h.player.emit('destroy',{});
  assert.equal(h.report().preview.status,'validated');
  assert.equal(h.report().preview.kind,'stopped');
  assert.equal(h.report().preview.position_seconds,50);
  assert.equal(h.report().preview.production_write,false);
  assert.equal(h.api().status().queued,0);assert.equal(h.requests.length,before);
  assert.equal(h.events.length,0);
  const other=h.prepare('{id:43}');begin(h,other);
  h.video.emit('timeupdate',{current:60,duration:200});h.player.emit('destroy',{});
  assert.equal(h.report().preview.status,'rejected');
  assert.equal(h.report().preview.reason,'mapping_unverified');
  const ext=h.prepare();begin(h,ext,true);
  h.video.emit('timeupdate',{current:199,duration:200});
  assert.equal(h.report().preview,null);
  h.settings.lsp_hdrezka_shadow.onChange(false);
  assert.equal(h.report().preview,null);assert.equal(h.api().status().queued,0);
});

function approve(h){
  let dialog;
  h.context.Lampa.Select={show(o){dialog=o;}};
  let p=h.prepare();begin(h,p);
  h.video.emit('timeupdate',{current:20,duration:200});h.player.emit('destroy',{});
  h.settings.lsp_hdrezka_approve_preview.onChange();
  assert.ok(dialog.items[1].confirm);dialog.onSelect(dialog.items[1]);
}
function finishNative(h,position=50){
  const p=h.prepare();begin(h,p);
  h.video.emit('timeupdate',{current:position,duration:200});
  h.player.emit('destroy',{});
}
function legacyTorrent(h){
  const file={card:{source:'tmdb',media_type:'tv',id:987,name:'Other series'},torrent_hash:'0123456789abcdef0123456789abcdef01234567',id:1,path:'S01E01.mkv',season:1,episode:1,url:'https://example.invalid/torrent'};
  h.listener.emit('torrent_file',{type:'onenter',element:file});begin(h,file);
  h.video.emit('timeupdate',{current:30,duration:200});h.player.emit('destroy',{});
}
test('locked branch cannot enqueue HDRezka even after explicit local approval',()=>{
  const h=harness();approve(h);finishNative(h);h.api().sync();
  assert.equal(h.api().status().queued,0);assert.equal(h.events.length,0);
  assert.equal(h.report().preview.production_write,false);
});
test('Opt-in writer commits one atomic paired start and final native checkpoint; external does not write',()=>{
  const h=harness({writer:true});approve(h);finishNative(h);
  assert.equal(h.api().status().queued,2);
  const saved=JSON.parse(h.local.lampa_sync_pro_local_v1);
  assert.equal(saved.outbox.length,2);
  assert.equal(saved.outbox[0].kind,'started');assert.equal(saved.outbox[1].kind,'stopped');
  assert.equal(saved.outbox[0].playback_session_id,saved.outbox[1].playback_session_id);
  assert.equal(saved.outbox[0].base_revision,saved.outbox[1].base_revision);
  assert.equal(saved.outbox[1].position_seconds,50);
  h.api().sync();assert.equal(h.attempts.length,1);assert.equal(h.attempts[0].length,2);
  assert.equal(h.api().status().queued,0);assert.equal(h.events.length,2);
  const p=h.prepare();begin(h,p,true);h.video.emit('timeupdate',{current:190,duration:200});h.player.emit('destroy',{});
  assert.equal(h.api().status().queued,0);
});
test('network failure retains same event IDs across retry and restart',()=>{
  const h=harness({writer:true});approve(h);finishNative(h);h.failPush('network');h.api().sync();
  assert.equal(h.api().status().queued,2);assert.equal(h.events.length,0);
  const saved=h.local.lampa_sync_pro_local_v1, first=h.attempts[0].map(e=>e.event_id);
  const restarted=harness({writer:true,saved});restarted.api().sync();
  assert.deepEqual(restarted.attempts[0].map(e=>e.event_id),first);
  assert.equal(restarted.api().status().queued,0);
});
test('deterministic HDRezka recipe rejection quarantines pair without blocking following Torrent',()=>{
  const h=harness({writer:true});approve(h);finishNative(h);legacyTorrent(h);
  h.failPush('invalid_hdrezka_recipe');h.api().sync();
  assert.equal(h.api().status().queued,0);assert.equal(h.api().status().hdrezkaQuarantined,2);
  assert.ok(h.events.length>0&&h.events.every(e=>e.source_kind==='torrent'));
  const saved=JSON.parse(h.local.lampa_sync_pro_local_v1);
  assert.equal(saved.hdrezkaQuarantine.length,2);
  assert.equal(saved.hdrezkaQuarantine[0].reason,'invalid_hdrezka_recipe');
  assert.equal(h.attempts[0].length,2);assert.ok(h.attempts[1].every(e=>e.source_kind==='torrent'));
});
test('failed durable persistence prevents any RPC push and keeps pair in queue',()=>{
  const h=harness({writer:true});approve(h);finishNative(h);
  h.failPersistence(true);h.api().sync();assert.equal(h.attempts.length,0);
  assert.equal(h.api().status().queued,2);
  h.failPersistence(false);h.api().sync();assert.equal(h.attempts.length,1);
  assert.equal(h.api().status().queued,0);
});
test('local reset blocks new pair; account logout cannot erase unsent native pair',()=>{
  const h=harness({writer:true});approve(h);
  const p=h.prepare();begin(h,p);h.video.emit('timeupdate',{current:80,duration:200});
  h.api().markEpisode('tmdb:tv:42','s2:e3',false);h.player.emit('destroy',{});
  assert.equal(JSON.parse(h.local.lampa_sync_pro_local_v1).outbox.filter(e=>e.source_kind==='hdrezka').length,0);
  h.api().sync();finishNative(h);assert.equal(h.api().status().queued,2);
  h.settings.lsp_logout.onChange();assert.equal(h.api().status().authenticated,true);
  assert.equal(h.api().status().queued,2);
});

test('damaged first session cannot quarantine the next independent intact pair',()=>{
  const h=harness({writer:true});approve(h);finishNative(h);finishNative(h,70);
  const x=JSON.parse(h.local.lampa_sync_pro_local_v1);
  assert.equal(x.outbox.length,4);
  const valid=x.outbox.slice(2).map(e=>e.event_id);
  x.outbox.splice(1,1);
  const restarted=harness({writer:true,saved:JSON.stringify(x)});
  restarted.api().sync();
  assert.equal(restarted.api().status().queued,0);
  assert.equal(restarted.api().status().hdrezkaQuarantined,1);
  assert.deepEqual(restarted.attempts[0].map(e=>e.event_id),valid);
});

test('periodic native capture uses one start, then acknowledged checkpoints and final stop',()=>{
 const h=harness({writer:true});approve(h);
 const p=h.prepare();assert.equal(h.api().hdrezkaShadow.reserveNative(p.__lsp_hdrezka_shadow_v1),true);
 begin(h,p);h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});
 assert.equal(h.api().status().queued,2);h.api().sync();
 h.clock(1040002);h.video.emit('timeupdate',{current:40,duration:200});h.api().sync();
 h.clock(1041000);h.video.emit('timeupdate',{current:35,duration:200});
 h.video.emit('pause');h.api().sync();h.player.emit('destroy',{});h.api().sync();
 assert.deepEqual(h.events.map(e=>e.kind),['started','progress','progress','paused','stopped']);
 assert.deepEqual(h.events.map(e=>e.position_seconds),[0,20,40,35,35]);
 assert.equal(new Set(h.events.map(e=>e.playback_session_id)).size,1);
 assert.deepEqual(h.events.map(e=>e.base_revision),[0,0,2,3,4]);
});
test('offline periodic and final checkpoints survive restart and drain with original IDs',()=>{
 const h=harness({writer:true});approve(h);const p=h.prepare();begin(h,p);
 h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});
 h.clock(1040002);h.video.emit('timeupdate',{current:40,duration:200});
 h.video.emit('timeupdate',{current:45,duration:200});h.player.emit('destroy',{});
 const saved=h.local.lampa_sync_pro_local_v1, events=JSON.parse(saved).outbox;
 assert.equal(events.length,4);assert.deepEqual(events.map(e=>e.kind),['started','progress','progress','stopped']);
 const next=harness({writer:true,saved});next.api().sync();
 assert.deepEqual(next.events.map(e=>e.event_id),events.map(e=>e.event_id));
 assert.deepEqual(next.events.map(e=>e.base_revision),[0,0,2,3]);
 assert.equal(next.events.at(-1).position_seconds,45);
});
test('disable stops new ownership but drains active native session to closure',()=>{
 const h=harness({writer:true});approve(h);const p=h.prepare();begin(h,p);
 h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});h.api().sync();
 h.settings.lsp_hdrezka_shadow.onChange(false);
 h.clock(1040002);h.video.emit('timeupdate',{current:40,duration:200});h.player.emit('destroy',{});h.api().sync();
 assert.deepEqual(h.events.map(e=>e.kind),['started','progress','progress','stopped']);
 assert.equal(h.prepare().__lsp_hdrezka_shadow_v1,undefined);
});
test('rejected initial transaction isolates dependent checkpoints as well as independent pair',()=>{
 const h=harness({writer:true});approve(h);const p=h.prepare();begin(h,p);
 h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});
 h.clock(1040002);h.video.emit('timeupdate',{current:40,duration:200});h.player.emit('destroy',{});
 h.failPush('invalid_hdrezka_recipe');legacyTorrent(h);h.api().sync();
 assert.equal(h.api().status().hdrezkaQuarantined,4);
 assert.ok(h.events.length>0&&h.events.every(e=>e.source_kind==='torrent'));
});

test('actual two-plugin ownership handshake suppresses Netlify only for claimed native sessions in either listener order',()=>{
 for(const loadHdFirst of [true,false]){
  const h=harness({writer:true,loadHdFirst,installLegacy:true});approve(h);
  const p=h.prepare();h.context.__testPlay=p;
  h.run('__launchHdrezka({page_url:"https://rezka.example.invalid/series/drama/777-test.html"},{title:"Test"},{id:"4",name:"Studio"},{id:"31"},{episode_id:"98"},__testPlay.url,__testPlay.__lsp_hdrezka_shadow_v1)');
  const before=h.requests.filter(x=>x.includes('/v1/watch/progress')).length;
  h.player.emit('create',{data:p});h.player.emit('start',p);
  h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});
  h.player.emit('destroy',{});h.api().sync();
  assert.equal(h.events.filter(e=>e.source_kind==='hdrezka').length,3);
  assert.equal(h.requests.filter(x=>x.includes('/v1/watch/progress')).length,before);
  const ext=h.prepare();h.context.__testPlay=ext;
  h.run('__launchHdrezka({page_url:"https://rezka.example.invalid/series/drama/777-test.html"},{title:"Test"},{id:"4",name:"Studio"},{id:"31"},{episode_id:"98"},__testPlay.url,__testPlay.__lsp_hdrezka_shadow_v1)');
  h.player.emit('create',{data:ext});h.player.emit('external',ext);
  assert.equal(h.requests.filter(x=>x.includes('/v1/watch/progress')).length,before+1);
 }
});

test('real release runtime requires explicit opt-in and approval; disable drains and survives reboot',()=>{
 const h=harness();approve(h);finishNative(h);assert.equal(h.api().status().queued,0);
 let dialog;h.context.Lampa.Select={show(o){dialog=o;}};
 h.settings.lsp_hdrezka_pilot.onChange();dialog.onSelect(dialog.items.find(x=>x.mode==='on'));
 assert.equal(h.api().status().hdrezkaPilot,true);
 finishNative(h);assert.equal(h.api().status().queued,2);h.api().sync();
 h.settings.lsp_hdrezka_pilot.onChange();dialog.onSelect(dialog.items.find(x=>x.mode==='off'));
 assert.equal(h.api().status().hdrezkaPilot,false);
 const restarted=harness({saved:h.local.lampa_sync_pro_local_v1});
 assert.equal(restarted.api().status().hdrezkaPilot,false);
 finishNative(restarted);assert.equal(restarted.api().status().queued,0);
});
test('operator approval persists only on the same account/device, never follows the saved tuple to another device',()=>{
 const h=harness({writer:true});approve(h);
 const saved=JSON.parse(h.local.lampa_sync_pro_local_v1);
 const same=harness({saved:JSON.stringify(saved)});finishNative(same);assert.equal(same.api().status().queued,2);
 const other=harness({saved:JSON.stringify({...saved,deviceId:'33333333-3333-4333-8333-333333333333'})});
 assert.equal(other.api().status().hdrezkaPilot,false);finishNative(other);
 assert.equal(other.api().status().queued,0);
});
test('second device reads exact HDRezka cloud checkpoint without acquiring write permission',()=>{
 const a=harness({writer:true});approve(a);finishNative(a,75);a.api().sync();
 const e=a.events.at(-1),source_key='hdrezka:777:31:98:4';
 const remote={status:'ok',revision:2,
  watch_state:[{media_key:e.media_key,episode_key:e.episode_key,state:'in_progress',deleted:false,updated_revision:2}],
  source_progress:[{media_key:e.media_key,episode_key:e.episode_key,source_key,source_kind:'hdrezka',
    source_recipe:e.source_recipe,position_seconds:e.position_seconds,duration_seconds:e.duration_seconds,deleted:false,updated_revision:2}],
  resume_pointers:[{media_key:e.media_key,episode_key:e.episode_key,source_key,updated_revision:2}]};
 const b=harness({writer:false,deviceOverride:'33333333-3333-4333-8333-333333333333',remote});
 const r=b.api().getResume(e.media_key);assert.equal(r.position_seconds,75);assert.equal(r.source_recipe.translator_id,'4');
 assert.equal(b.api().status().hdrezkaPilot,false);finishNative(b);assert.equal(b.api().status().queued,0);
 assert.equal(b.api().markEpisode(e.media_key,e.episode_key,false),true);
 assert.equal(b.api().getResume(e.media_key),null);
});

test('rolling back either runtime preserves Netlify playback and cannot create new cloud HDRezka events',()=>{
 for(const oldSync of [true,false]){
  const h=harness({writer:true,oldSync,oldHd:!oldSync,installLegacy:true});
  if(!oldSync)approve(h);
  const p=h.prepare();h.context.__testPlay=p;
  h.run('__launchHdrezka({page_url:"https://rezka.example.invalid/series/drama/777-test.html"},{title:"Test"},{id:"4",name:"Studio"},{id:"31"},{episode_id:"98"},__testPlay.url,__testPlay.__lsp_hdrezka_shadow_v1)');
  h.player.emit('create',{data:p});h.player.emit('start',p);
  h.clock(1020001);h.video.emit('timeupdate',{current:20,duration:200});
  h.player.emit('destroy',{});h.api().sync();
  assert.ok(h.requests.some(x=>x.includes('/v1/watch/progress')));
  assert.equal(h.events.filter(e=>e.source_kind==='hdrezka').length,0);
 }
});
