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
const hdSource=hd.replace('    bootstrap();\n})();',
  '    window.__prepareHdrezka=rezkaShadowPrepare;\n})();');

function harness({enabled=true,loadHdFirst=false}={}){
  const settings={},local={},requests=[],events=[],notices=[];
  const storage={lsp_hdrezka_shadow:enabled};
  const user='11111111-1111-4111-8111-111111111111';
  const device='22222222-2222-4222-8222-222222222222';
  let clock=1000000,rev=0,random=0;
  local.lampa_sync_pro_local_v1=JSON.stringify({schema:1,userId:user,deviceId:device,
    auth:{access_token:'synthetic-jwt',refresh_token:'synthetic-refresh',expires_at:999999999,email:'test@example.invalid'},
    seq:0,revision:0,outbox:[],snapshot:null});
  function bus(){const m={};return{follow(k,fn){(m[k]|| (m[k]=[])).push(fn);},
    remove(k,fn){m[k]=(m[k]||[]).filter(f=>f!==fn);},
    emit(k,e){(m[k]||[]).slice().forEach(fn=>fn(e));},count(k){return(m[k]||[]).length;}};}
  const player=bus(),video=bus(),listener=bus(),timeline=bus();
  function XHR(){this.headers={};}
  XHR.prototype.open=function(method,url){this.method=method;this.url=url;};
  XHR.prototype.setRequestHeader=function(k,v){this.headers[k]=v;};
  XHR.prototype.send=function(body){
    requests.push(this.url);let response={status:'ok'};
    if(this.url.includes('lsp_sync_snapshot'))response={status:'ok',revision:rev,watch_state:[],source_progress:[],resume_pointers:[]};
    if(this.url.includes('lsp_sync_push')){
      const batch=JSON.parse(body).p_events;events.push(...batch);rev+=batch.length;
      response={status:'ok',revision:rev,accepted:batch.length,duplicates:0,ignored:0};
    }
    this.status=200;this.responseText=JSON.stringify(response);this.onload();
  };
  XHR.prototype.abort=function(){};
  const context=vm.createContext({console:{log(){}},URL,XMLHttpRequest:XHR,
    Date:{now:()=>clock},setTimeout(){return 1;},clearTimeout(){},setInterval(){return 1;},clearInterval(){},
    appready:true,navigator:{userAgent:'test'},crypto:{getRandomValues(a){random++;for(let i=0;i<a.length;i++)a[i]=(random*17+i*31)&255;return a;}},
    localStorage:{getItem:k=>local[k]||null,setItem:(k,v)=>{local[k]=String(v);}},
    Lampa:{Listener:listener,Player:{listener:player},PlayerVideo:{listener:video},Timeline:{listener:timeline},
      Storage:{get:(k,d)=>Object.hasOwn(storage,k)?storage[k]:d,set:(k,v)=>{storage[k]=v;}},
      SettingsApi:{addComponent(){},addParam(p){settings[p.param.name]=p;}},
      Noty:{show(t){notices.push(String(t));}}}});
  context.window=context;
  function run(src){return vm.runInContext(src,context,{timeout:5000});}
  if(loadHdFirst){run(hdSource);run(sync);}else{run(sync);run(hdSource);}
  function prepare(overrides='{}',info='{}',season='{}',episode='{}'){
    return run('(()=>{const play={url:"https://cdn.example.invalid/secret"};'+
      '__prepareHdrezka(Object.assign({film_id:"777",is_series:true},'+info+'),'+
      'Object.assign({id:42,source:"tmdb",media_type:"tv"},'+overrides+'),'+
      '{id:"4",name:"Studio"},Object.assign({id:"31",name:"Сезон 2"},'+season+'),'+
      'Object.assign({episode_id:"98",name:"3 серия"},'+episode+'),play);return play;})()');
  }
  return {context,run,prepare,player,video,listener,settings,storage,requests,events,local,notices,
    report:()=>context.LampaSyncPro.hdrezkaShadow.report(),api:()=>context.LampaSyncPro,
    clock:(v)=>{clock=v;}};
}
function begin(h,p,external=false){h.player.emit('create',{data:p});h.player.emit(external?'external':'start',p);}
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
