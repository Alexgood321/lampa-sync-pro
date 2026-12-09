'use strict';
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const src=fs.readFileSync(require.resolve('../lampa-sync-pro.js'),'utf8');
const body=src.slice(src.indexOf('  var universalFavorites=(function(){'),src.indexOf('  function registerSettings() {'));
function fixture(opts={}){
 const db=new Map(),reports=[],notes=[],timers=new Map(),calls=[],cloudCalls=[],posts=[];let queueState=null,revision=42,rows=[],hPilot=false,hAuto=false,hBound=false,hRows=[],hQueue=new Map(),hSkipped=0,hQuarantine=[],hSeen=new Set(),hEligible=[],hScan=0,hSafe=false,importPhase=null,importIds=[],importReviews=new Map(),importDone=new Set();
 let seq=0,historyFault=false,cloudSnapshotFault=false,hangHistory=false,releaseHistory=null, items=[{sourceId:'123',title:'Film',year:'2025',kind:'movie'}],fault=false,cubFault=false,scope='source-a',observation=false,hangSource=false,hangCub=false,releaseSource=null,releaseCub=null;
 const state={auth:{},userId:'11111111-1111-1111-1111-111111111111',deviceId:'22222222-2222-2222-2222-222222222222'};
 const permit={sync:true,user:{id:5},profile:{id:1},token:'secret-test-token'};
 const adapter={version:1,context:()=>({scope}),scan:async()=>{calls.push('source');if(fault)throw Error('source_read_failed');if(hangSource)await new Promise(r=>{releaseSource=r;});return {scope,complete:true,authenticated:true,items,...(observation?{evidence:{mode:'observation',unknownCounts:0,pathOnly:0,passes:2}}:{})};}};
 if(opts.delivery)adapter.evidence=async id=>({sourceId:id,imdbId:opts.manual||opts.metadata?null:'tt1234567',originalTitle:opts.manual?'': 'Example',identityVerified:true,imdbConflict:false,directors:[],runtime:null});
 const historyCards=[{source:'tmdb',id:901,title:'History One',original_title:'Original One',release_date:'2026-01-01',external_ids:{imdb_id:'tt7654321'}},{source:'tmdb',id:902,title:'History Two',original_title:'Original Two',release_date:'2026-02-01',external_ids:{imdb_id:'tt7654322'}}];
 if(opts.history){adapter.history=async()=>{calls.push('history');if(historyFault)throw Error('history_read_failed');if(hangHistory)await new Promise(r=>{releaseHistory=r;});return {scope,authenticated:true,mode:'continue_observation',fullHistory:false,items:hRows,diagnostics:opts.delta?{rawRows:hRows.length+hQuarantine.length,acceptedRows:hRows.length,skippedRows:hQuarantine.length,reasons:hQuarantine.reduce((a,x)=>(a[x.reason]=(a[x.reason]||0)+1,a),{})}:{rawRows:hRows.length+hSkipped,acceptedRows:hRows.length,skippedRows:hSkipped,reasons:hSkipped?{missing_link:hSkipped}:{}},...(opts.delta?{snapshotProof:2,quarantine:hQuarantine}:{})};};adapter.historyEvidence=async id=>({sourceId:id,imdbId:id==='125'?'tt7654321':'tt7654322',originalTitle:id==='125'?'Original One':'Original Two',identityVerified:true,imdbConflict:false,directors:[],runtime:null});}
 const win={document:{visibilityState:'visible'},LampaHDRezkaUniversal:adapter,localStorage:{getItem:k=>db.has(k)?db.get(k):null,setItem:(k,v)=>db.set(k,v)}};
 const L={Account:{Permit:permit,Api:{load:async(p,opts,post)=>{calls.push(p);assert.equal(post,undefined);if(hangCub)await new Promise(r=>{releaseCub=r;});return cubFault?{}:{version:'42',bookmarks:[]};}}},Select:{show:r=>reports.push(r)}};
 const card={source:'tmdb',id:900,title:'New',original_title:'Example',release_date:'2026-01-01',external_ids:{imdb_id:'tt1234567'}};
 if(opts.delivery){
   L.Api={sources:{tmdb:{get:(path,params,ok,err)=>{if(opts.history&&path.startsWith('find/tt765432'))ok({movie_results:[historyCards[path.includes('tt7654321')?0:1]],tv_results:[]});else if(opts.history&&/^movie\/90[12]\?/.test(path))ok(historyCards[path.startsWith('movie/901')?0:1]);else if(path.startsWith('find/'))ok({movie_results:[card],tv_results:[]});else if(path.startsWith('search/movie?'))ok({results:[card],page:1,total_pages:1,total_results:1});else if(path.startsWith('movie/900?'))ok(opts.mismatch?{...card,external_ids:{imdb_id:'tt9999999'}}:card);else err();}}}};
   L.Account.Api.load=async(p,params,post)=>{
      calls.push(p);
      if(p==='bookmarks/add'){if(post.type==='history'){assert.equal(hQueue.get('tmdb:movie:'+post.card_id).state,'attempted');}else assert.equal(queueState,'attempted');posts.push(post);rows.push({type:post.type,card_id:post.card_id,data:post.data});revision++;return {};}
      if(p.startsWith('history/list'))return {history:[],total:0};
      assert.equal(p,'bookmarks/dump');if(cubFault)throw Error('cub_read_failed');return {version:revision,bookmarks:rows.slice()};
   };
 }
 function cloudRequest(method,path,payload,credential,done){
   if(path==='/rest/v1/rpc/lsp_us_history_v1'){
     assert.ok(opts.history);const a=payload.p_action,d=payload.p_data;cloudCalls.push(['history:'+a,d]);const out=(status,extra={})=>done(null,{status,...extra});
     if(a==='bind'){hBound=true;return out('bound',{pilot:hPilot,auto:hAuto});}
     if(!hBound)return out('not_bound');
     if(a==='seed')return out('seeded');
     if(a==='status')return out('bound',{pilot:hPilot,auto:hAuto,counts:{confirmed:[...hQueue.values()].filter(x=>x.state==='confirmed').length}});
     if(a==='snapshot'){
       if(cloudSnapshotFault)return done(Error('cloud_unavailable'));
       assert.ok(opts.delta);assert.equal(d.proof,2);assert.equal(d.raw_rows,d.rows.length);
       const safe=d.rows.every(r=>r.source_id!==null);if(!safe||!hSafe)hEligible=[];
       for(const r of d.rows){if(safe&&hSafe&&hScan&&!hSeen.has(r.source_id)&&!r.quarantined)hEligible.push(r.source_id);if(r.source_id)hSeen.add(r.source_id);}
       hSafe=safe;hScan++;return out('snapshot_saved',{safe,scan_no:hScan,eligible:hEligible.filter(id=>!Array.from(hQueue.values()).some(j=>j.source_id===id)&&d.rows.some(r=>r.source_id===id&&!r.quarantined))});
     }
     if(a==='cycle')return out('cycle_saved');
     if(a==='health')return out('health',{watchdog:'healthy',failures:0});
     if(a==='candidate_feedback'||a==='work_feedback')return out('feedback_saved');
     if(a==='import_request'){if(!importPhase)importPhase='requested';}
     if(a==='import_pause')importPhase='paused';
     if(a==='import_resume')importPhase=importIds.length?'running':'requested';
     if(a==='import_work'&&importPhase==='requested'&&hSafe){importIds=[...new Set(hRows.map(r=>r.sourceId))];importPhase='running';}
     if(a==='import_feedback'){importReviews.set(d.source_id,d.reason);return out('feedback_saved');}
     if(['import_request','import_pause','import_resume','import_status','import_work'].includes(a)){
       if(!importPhase)return out('import_none');
       const work=importIds.filter(x=>!importDone.has(x)&&!importReviews.has(x)).slice(0,3);
       return out('import_status',{phase:importPhase,total:importIds.length,counts:{confirmed:[...hQueue.values()].filter(x=>x.state==='confirmed').length,mapping:work.length,review:importReviews.size},work:importPhase==='running'&&a==='import_work'?work:[],review:[...importReviews].map(([source_id,reason])=>({source_id,reason})),quarantined:hQuarantine.length});
     }
     if(a==='lookup')return out('not_found');
     if(a==='enable_auto'){assert.ok(hPilot);hAuto=true;return out('auto_enabled');}
     if(a==='disable_auto'){hAuto=false;return out('auto_disabled');}
     if(a==='enqueue'){assert.ok(d.mode==='backfill'&&importPhase==='running'&&importIds.includes(d.source_id)||d.mode==='manual'||hPilot&&hAuto&&(d.mode==='auto_delta'?hEligible.includes(d.source_id):d.source_date_ms>d.previous_scan_ms));if(d.mode==='backfill'){importDone.add(d.source_id);importReviews.delete(d.source_id);}if(!hQueue.has(d.media))hQueue.set(d.media,{media_key:d.media,source_id:d.source_id,state:'pending',mode:d.mode});return out(hQueue.get(d.media).state);}
     if(a==='work')return out('work',{items:[...hQueue.values()].filter(x=>['pending','leased','attempted','uncertain'].includes(x.state))});
     const j=hQueue.get(d.media);assert.ok(j,'queue item');
     if(a==='claim'){assert.equal(j.state,'pending');j.state='leased';return out('leased',{fence:1,lease_until:new Date(Date.now()+60000).toISOString()});}
     if(a==='arm'){assert.equal(j.state,'leased');assert.equal(d.observation,'absent');j.state='attempted';return out('attempted',{fence:1,lease_until:new Date(Date.now()+60000).toISOString()});}
     if(a==='finish'){assert.equal(j.state,'attempted');assert.equal(d.observation,'present');j.state='confirmed';if(j.mode==='manual')hPilot=true;return out('confirmed',{fence:1});}
     if(a==='pause'){hAuto=false;return out('paused');}
     throw Error('unexpected history action '+a);
   }
   assert.equal(path,'/rest/v1/rpc/lsp_us_v1');
   const a=payload.p_action,d=payload.p_data;cloudCalls.push([a,d]);
   const out=(status,extra={})=>done(null,{status,...extra});
   if(a==='bind')return out('bound');
   if(a==='seed')return out('seeded');
   if(a==='status')return out('bound',{counts:queueState?{[queueState]:1}:{}});
   if(a==='enqueue'){assert.equal(d.source_id,'124');assert.equal(d.media,'tmdb:movie:900');if(!queueState)queueState='pending';return out(queueState);}
   if(a==='work')return out('work',{items:['pending','leased','attempted','uncertain'].includes(queueState)?[{media_key:'tmdb:movie:900',source_id:'124',state:queueState}]:[]});
   if(a==='claim'){assert.equal(queueState,'pending');queueState='leased';return out('leased',{fence:1,lease_until:new Date(Date.now()+60000).toISOString()});}
   if(a==='arm'){assert.equal(queueState,'leased');assert.equal(d.observation,'absent');queueState='attempted';return out('attempted',{fence:1,lease_until:new Date(Date.now()+60000).toISOString()});}
   if(a==='finish'){assert.equal(queueState,'attempted');assert.equal(d.observation,'present');queueState='confirmed';return out('confirmed',{fence:1});}
   if(a==='pause')return out('paused');
   throw Error('unexpected cloud action '+a);
 }
 const ctx={state,L,win,STOPPED:false,Date,JSON,Object,Array,Number,String,Error,validUUID:()=>true,note:s=>notes.push(s),token:cb=>cb(null,'fixture'),request:cloudRequest,
 setTimeout:(f,n)=>{timers.set(++seq,{f,n});return seq;},clearTimeout:id=>timers.delete(id)};
 vm.createContext(ctx);vm.runInContext(body+'\nthis.pilot=universalFavorites;',ctx);
 const pilot=ctx.pilot,read=()=>JSON.parse([...db.values()][0]||'null');
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 async function enable(){pilot.toggle();reports.at(-1).onSelect({enable:true});await tick();}
 async function scan(){pilot.scan();await tick();}
 return {pilot,read,enable,scan,calls,db,reports,notes,timers,permit,cloudCalls,posts,hQueue,setHistoryFault:x=>historyFault=x,setCloudSnapshotFault:x=>cloudSnapshotFault=x,hangHistory:x=>hangHistory=x,releaseHistory:()=>releaseHistory&&releaseHistory(),setVisibility:x=>win.document.visibilityState=x,fireId:id=>{const e=timers.get(id);assert.ok(e,'timer exists '+id);timers.delete(id);e.f();},setHistory:x=>hRows=x,setHistorySkipped:x=>hSkipped=x,setHistoryQuarantine:x=>hQuarantine=x,readHistory:()=>JSON.parse(db.get('lsp_universal_history_observation_v1')||'null'),getQueue:()=>queueState,setItems:x=>items=x,setFault:x=>fault=x,setCubFault:x=>cubFault=x,setScope:x=>scope=x,setObservation:x=>observation=x,hangSource:x=>hangSource=x,hangCub:x=>hangCub=x,releaseSource:()=>releaseSource&&releaseSource(),releaseCub:()=>releaseCub&&releaseCub(),tick,fire:ms=>{const e=[...timers].find(([id,v])=>v.n===ms);assert.ok(e,'timer exists '+ms);timers.delete(e[0]);e[1].f();}};
}
test('existing Sync Pro registers pilot, off by default and no startup traffic',()=>{const f=fixture();f.pilot.start();assert.equal(f.calls.length,0);assert.equal(f.timers.size,0);assert.match(src,/universalFavorites\.start\(\)/);});
test('baseline emits zero pending additions',async()=>{const f=fixture();await f.enable();assert.deepEqual(f.read().members,['123']);assert.deepEqual(f.read().pending,[]);assert.deepEqual(f.calls,['source','bookmarks/dump']);assert.ok(!JSON.stringify(f.read()).includes('secret-test-token'));});
test('new membership only, durable pending and no duplicate on repeat',async()=>{const f=fixture();await f.enable();f.setItems([{sourceId:'123',title:'Film',year:'2025',kind:'movie'},{sourceId:'124',title:'New',year:'2026',kind:'tv'}]);await f.scan();assert.equal(f.read().pending.length,1);assert.equal(f.read().pending[0].sourceId,'124');await f.scan();assert.equal(f.read().pending.length,1);});
test('partial failure does not mutate baseline',async()=>{const f=fixture();await f.enable();const old=f.read();f.setFault(true);await f.scan();assert.deepEqual(f.read(),old);});
test('CUB failure does not mutate baseline',async()=>{const f=fixture();await f.enable();const old=f.read();f.setCubFault(true);f.setItems([]);await f.scan();assert.deepEqual(f.read(),old);});
test('account or source change blocks next scan',async()=>{const f=fixture();await f.enable();const old=f.read();f.permit.profile.id=2;await f.scan();assert.deepEqual(f.read(),old);assert.equal(f.calls.length,2);f.permit.profile.id=1;f.setScope('other');await f.scan();assert.deepEqual(f.read(),old);});
test('disable retains baseline, removes timer; re-enable does not reimport',async()=>{const f=fixture();await f.enable();f.pilot.toggle();assert.equal(f.read().enabled,false);assert.equal(f.timers.size,0);await f.enable();assert.equal(f.read().pending.length,0);});
test('source removal cancels pending, never invokes mutation',async()=>{const f=fixture();await f.enable();f.setItems([{sourceId:'124',title:'New',year:'2026',kind:'tv'}]);await f.scan();assert.equal(f.read().pending.length,1);f.setItems([]);await f.scan();assert.equal(f.read().pending.length,0);assert.ok(f.calls.every(p=>p==='source'||p==='bookmarks/dump'));});

test('observation baseline does not replay old favorites and reports uncertainty',async()=>{const f=fixture();f.setObservation(true);await f.enable();assert.equal(f.read().observationOnly,true);assert.equal(f.read().lastObservedCount,1);assert.equal(f.read().pending.length,0);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('наблюдательная')));});
test('observations never delete previously seen membership or cancel a pending candidate on absence',async()=>{const f=fixture();f.setObservation(true);await f.enable();f.setItems([{sourceId:'124',title:'New',year:'2026',kind:'tv'}]);await f.scan();assert.equal(f.read().pending.length,1);f.setItems([]);await f.scan();assert.deepEqual(f.read().members,['123','124']);assert.equal(f.read().lastObservedCount,0);assert.equal(f.read().pending.length,1);f.setItems([{sourceId:'123',title:'Film',year:'2025',kind:'movie'}]);await f.scan();assert.equal(f.read().pending.length,1);});
test('upgrade from old baseline does not report previously unobserved historical membership as new',async()=>{const f=fixture();await f.enable();f.setObservation(true);f.setItems([{sourceId:'124',title:'Other',year:'2025',kind:'movie'}]);await f.scan();assert.equal(f.read().observationOnly,true);assert.equal(f.read().pending.length,0);assert.deepEqual(f.read().members,['123','124']);});

test('manual start immediately notifies and duplicate click displays active scan without restarting',async()=>{const f=fixture();f.hangSource(true);await f.enable();assert.ok(f.notes.some(n=>n.includes('проверка запущена')));await f.scan();assert.equal(f.calls.filter(x=>x==='source').length,1);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('scanning')));f.releaseSource();await f.tick();assert.ok(f.read().baseline);});
test('source deadline shows failure and never advances baseline; no overlapping source call',async()=>{const f=fixture();f.hangSource(true);await f.enable();f.fire(180000);await f.tick();assert.equal(f.read().baseline,false);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('source_scan_timeout')));await f.scan();assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('source_still_running')));assert.equal(f.calls.filter(x=>x==='source').length,1);f.releaseSource();await f.tick();assert.equal(f.read().baseline,false);f.hangSource(false);await f.scan();assert.equal(f.read().baseline,true);});
test('CUB timeout preserves baseline and ignores late readback',async()=>{const f=fixture();f.hangCub(true);await f.enable();f.fire(20000);await f.tick();assert.equal(f.read().baseline,false);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('cub_read_timeout')));f.releaseCub();await f.tick();assert.equal(f.read().baseline,false);f.hangCub(false);await f.scan();assert.equal(f.read().baseline,true);});
test('disabled manual scan shows exactly one report',async()=>{const f=fixture();await f.scan();assert.equal(f.reports.length,1);assert.equal(f.calls.length,0);});

test('embedded readback and delivery are exact tested factories',()=>{const r=fs.readFileSync(require.resolve('../adapters/universal-read-v1.cjs'),'utf8'),d=fs.readFileSync(require.resolve('../adapters/universal-cub-delivery-v1.cjs'),'utf8');assert.equal(src.split('/* UNIVERSAL_READ_BEGIN */')[1].split('/* UNIVERSAL_READ_END */')[0].trim(),r.slice(r.indexOf('function createReadAdapters(){'),r.lastIndexOf('module.exports')).trim());assert.equal(src.split('/* UNIVERSAL_DELIVERY_BEGIN */')[1].split('/* UNIVERSAL_DELIVERY_END */')[0].trim(),d.slice(d.indexOf('function createExecutor('),d.lastIndexOf('module.exports')).trim());});
test('default observation is read-only and no delivery enabled by previous local flag absence',async()=>{const f=fixture();await f.enable();assert.equal(f.read().deliveryEnabled,false);assert.deepEqual(f.calls,['source','bookmarks/dump']);});

async function enrollDelivery(f){f.pilot.toggleDelivery();const r=f.reports.at(-1);assert.match(r.title,/Включить доставку/);await r.onSelect({enable:true});await f.tick();}
async function newFavorite(f){await f.enable();f.setItems([{sourceId:'123',title:'Film',year:'2025',kind:'movie'},{sourceId:'124',title:'New',year:'2026',kind:'movie'}]);await f.scan();assert.equal(f.read().pending.length,1);}
test('runtime native external match, durable cloud enqueue, arm and exact CUB receipt',async()=>{const f=fixture({delivery:true});f.setObservation(true);await newFavorite(f);assert.equal(f.posts.length,0);await enrollDelivery(f);assert.equal(f.getQueue(),'confirmed');assert.equal(f.read().pending.length,0);assert.equal(f.posts.length,1);assert.equal(f.cloudCalls.find(x=>x[0]==='enqueue')[1].evidence,'verified_external_id');await f.scan();assert.equal(f.posts.length,1);});
test('runtime title-only match requires explicit manual approval',async()=>{const f=fixture({delivery:true,manual:true});f.setObservation(true);await newFavorite(f);await enrollDelivery(f);assert.equal(f.posts.length,0);f.pilot.report();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='124'));await f.tick();r=f.reports.at(-1);const choice=r.items.find(x=>Number.isInteger(x.index));assert.ok(choice);r.onSelect(choice);r=f.reports.at(-1);await r.onSelect(r.items.find(x=>x.approve));await f.tick();assert.equal(f.posts.length,1);assert.equal(f.cloudCalls.find(x=>x[0]==='enqueue')[1].evidence,'manual_confirmed');});
test('runtime reverse external ID mismatch does not send',async()=>{const f=fixture({delivery:true,mismatch:true});f.setObservation(true);await newFavorite(f);await enrollDelivery(f);assert.equal(f.posts.length,0);assert.equal(f.read().pending.length,1);});

test('metadata resolver is embedded exactly',()=>{const r=fs.readFileSync(require.resolve('../adapters/universal-metadata-resolver.cjs'),'utf8');assert.equal(src.split('/* UNIVERSAL_METADATA_BEGIN */')[1].split('/* UNIVERSAL_METADATA_END */')[0].trim(),r.slice(r.indexOf('function createMetadataResolver(){'),r.lastIndexOf('module.exports')).trim());});
test('runtime auto maps exact bilingual metadata without a manual confirmation',async()=>{const f=fixture({delivery:true,metadata:true});f.setObservation(true);await newFavorite(f);await enrollDelivery(f);assert.equal(f.getQueue(),'confirmed');assert.equal(f.posts.length,1);assert.equal(f.cloudCalls.find(x=>x[0]==='enqueue')[1].evidence,'matched_metadata');});

test('history observation factory is embedded exactly and separate settings are registered',()=>{const r=fs.readFileSync(require.resolve('../adapters/universal-history-observation.cjs'),'utf8');assert.equal(src.split('/* UNIVERSAL_HISTORY_BEGIN */')[1].split('/* UNIVERSAL_HISTORY_END */')[0].trim(),r.slice(r.indexOf('function createHistoryObservation(){'),r.lastIndexOf('module.exports')).trim());assert.match(src,/lsp_universal_history.*universalFavorites\.historyReport/);});

const hrow=(id,extra={})=>({rowId:'videosave_'+id,sourceId:String(id),title:id===125?'History One':id===126?'History Two':'Old',year:'2026',kind:'movie',season:null,episode:null,voice:'Studio',dateLabel:'Today',watchedMarker:false,sourceDateMs:null,...extra});
async function historyMenu(f,action){f.pilot.historyReport();const r=f.reports.at(-1),x=r.items.find(i=>i.action===action);assert.ok(x);await r.onSelect(x);await f.tick();}
async function historyApprove(f){const r=f.reports.at(-1),x=r.items.find(i=>i.approve);assert.ok(x);await r.onSelect(x);await f.tick();}
async function historySetup(f){
 f.setObservation(true);await f.enable();await enrollDelivery(f);f.setHistory([hrow(123)]);
 await historyMenu(f,'toggle');await historyApprove(f);
 assert.equal(f.readHistory().revision,1);assert.equal(f.readHistory().pending.length,0);assert.equal(f.posts.length,0);
}
test('real history runtime baseline, explicit manual pilot, then automatic new history with verified date',async()=>{
 const f=fixture({delivery:true,history:true});await historySetup(f);
 f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');assert.equal(f.readHistory().pending.length,1);assert.equal(f.posts.length,0);
 f.pilot.historyReport();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='125'));await f.tick();
 r=f.reports.at(-1);assert.match(r.title,/выбор соответствия/);r.onSelect(r.items.find(x=>x.index===0));
 await historyApprove(f);assert.equal(f.posts.length,1);assert.equal(f.posts[0].type,'history');assert.equal(f.hQueue.get('tmdb:movie:901').state,'confirmed');assert.equal(f.readHistory().pending.length,0);
 await historyMenu(f,'auto');await historyApprove(f);
 f.setHistory([hrow(123),hrow(125),hrow(126,{sourceDateMs:Date.now()+1000})]);await historyMenu(f,'scan');
 assert.equal(f.posts.length,2);assert.equal(f.posts[1].type,'history');assert.equal(f.hQueue.get('tmdb:movie:902').state,'confirmed');assert.equal(f.readHistory().pending.length,0);
 await historyMenu(f,'scan');assert.equal(f.posts.length,2);assert.ok(f.cloudCalls.some(x=>x[0]==='history:enqueue'&&x[1].mode==='auto'));
});
test('history observation without exact timestamp never auto writes after pilot; existing rows are not reimported',async()=>{
 const f=fixture({delivery:true,history:true});await historySetup(f);
 f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');f.pilot.historyReport();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='125'));await f.tick();r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.index===0));await historyApprove(f);
 await historyMenu(f,'auto');await historyApprove(f);
 f.setHistory([hrow(123),hrow(125),hrow(126)]);await historyMenu(f,'scan');
 assert.equal(f.posts.length,1);assert.equal(f.readHistory().pending.length,1);assert.equal(f.readHistory().pending[0].sourceId,'126');
});

test('accounted partial history keeps valid observations and exposes skipped count without automatic CUB writes',async()=>{const f=fixture({delivery:true,history:true});await historySetup(f);f.setHistorySkipped(1);f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');assert.equal(f.readHistory().pending.length,1);assert.equal(f.posts.length,0);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('пропущено: 1')));assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('history_observation_partial')));});

test('cloud delta runtime delivers without timestamp while known titleless row remains quarantined',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});
 f.setHistoryQuarantine([{rowId:'videosave_999',sourceId:'999',reason:'missing_title'}]);await historySetup(f);
 f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');f.pilot.historyReport();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='125'));await f.tick();r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.index===0));await historyApprove(f);
 await historyMenu(f,'auto');await historyApprove(f);
 f.setHistory([hrow(123),hrow(125),hrow(126)]);await historyMenu(f,'scan');
 assert.equal(f.posts.length,2);assert.equal(f.posts[1].type,'history');assert.equal(f.hQueue.get('tmdb:movie:902').state,'confirmed');
 const enqueue=f.cloudCalls.find(x=>x[0]==='history:enqueue'&&x[1].mode==='auto_delta');assert.ok(enqueue);assert.equal(enqueue[1].source_date_ms,null);
 await historyMenu(f,'scan');assert.equal(f.posts.length,2);assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('изолированы по HD ID')));
});
test('unknown quarantined row still blocks automatic delta, manual confirmation remains available',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');f.pilot.historyReport();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='125'));await f.tick();r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.index===0));await historyApprove(f);
 await historyMenu(f,'auto');await historyApprove(f);
 f.setHistoryQuarantine([{rowId:'videosave_999',sourceId:null,reason:'missing_link'}]);f.setHistory([hrow(123),hrow(125),hrow(126)]);await historyMenu(f,'scan');assert.equal(f.posts.length,1);assert.equal(f.readHistory().pending.length,1);
});

test('history timer remains independent after failed favorites scan and automatically delivers a new delta',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');f.pilot.historyReport();let r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.reviewId==='125'));await f.tick();r=f.reports.at(-1);r.onSelect(r.items.find(x=>x.index===0));await historyApprove(f);await historyMenu(f,'auto');await historyApprove(f);
 const periodic=[...f.timers].filter(([id,v])=>v.n===600000||v.n===300000);assert.equal(periodic.length,2);
 const h=periodic.find(([id,v])=>v.n===300000)[0],old=f.readHistory().revision;
 f.setFault(true);f.fireId(periodic[0][0]);await f.tick();assert.equal(f.readHistory().revision,old);assert.ok(f.timers.has(h),'favorites failure must not reset history deadline');
 f.setHistory([hrow(123),hrow(125),hrow(126)]);f.fireId(h);await f.tick();
 assert.equal(f.readHistory().revision,old+1);assert.equal(f.posts.length,2);assert.equal(f.posts[1].type,'history');assert.equal(f.hQueue.get('tmdb:movie:902').state,'confirmed');assert.equal([...f.timers.values()].filter(x=>x.n===600000||x.n===300000).length,2);
});
test('history waits briefly for in-flight favorites then runs without overlap',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const fav=[...f.timers].find(([id,v])=>v.n===600000)[0],hist=[...f.timers].find(([id,v])=>v.n===300000)[0];
 const old=f.readHistory().revision,n=f.calls.filter(x=>x==='history').length;
 f.hangSource(true);f.fireId(fav);await f.tick();f.fireId(hist);await f.tick();
 assert.equal(f.calls.filter(x=>x==='history').length,n);assert.equal(f.readHistory().revision,old);
 assert.ok([...f.timers.values()].some(x=>x.n===15000));
 f.hangSource(false);f.releaseSource();await f.tick();f.fire(15000);await f.tick();
 assert.equal(f.readHistory().revision,old+1);
});
test('favorites waits when independent history is running and retries',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const fav=[...f.timers].find(([id,v])=>v.n===600000)[0],hist=[...f.timers].find(([id,v])=>v.n===300000)[0];
 const n=f.calls.filter(x=>x==='source').length;
 f.hangHistory(true);f.fireId(hist);await f.tick();f.fireId(fav);await f.tick();
 assert.equal(f.calls.filter(x=>x==='source').length,n);
 f.hangHistory(false);f.releaseHistory();await f.tick();f.fire(15000);await f.tick();assert.equal(f.calls.filter(x=>x==='source').length,n+1);
});
test('hidden history resumes on foreground and stop removes both timers',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const h=[...f.timers].find(([id,v])=>v.n===300000)[0],old=f.readHistory().revision;
 f.setVisibility('hidden');f.fireId(h);await f.tick();assert.equal(f.readHistory().revision,old);assert.ok([...f.timers.values()].some(x=>x.n===60000));
 f.setVisibility('visible');f.pilot.foreground();await f.tick();assert.equal(f.readHistory().revision,old+1);
 f.pilot.historyReport();assert.ok(f.reports.at(-1).items.some(x=>x.title.startsWith('Следующая проверка: ')&&!x.title.endsWith('нет')));
 f.pilot.stop();assert.equal(f.timers.size,0);
});
test('history failure reschedules independently and persisted journal survives startup',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const old=f.readHistory().revision;f.setHistoryFault(true);
 f.fireId([...f.timers].find(([id,v])=>v.n===300000)[0]);await f.tick();assert.equal(f.readHistory().revision,old);assert.ok([...f.timers.values()].some(x=>x.n===60000));
 f.pilot.historyReport();assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('history_read_failed')));
 f.pilot.stop();f.setHistoryFault(false);f.pilot.start();f.fire(1000);await f.tick();assert.equal(f.readHistory().revision,old+1);assert.equal(f.posts.length,0);
});

test('cloud source observation and local journal survive CUB outage; retry resumes without loss',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const old=f.readHistory().revision;
 f.setCubFault(true);f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');
 assert.equal(f.readHistory().revision,old+1);assert.equal(f.readHistory().pending.length,1);
 assert.ok(f.cloudCalls.filter(x=>x[0]==='history:snapshot').length>=2);
 assert.ok(f.cloudCalls.some(x=>x[0]==='history:cycle'&&x[1].phase==='finish'&&x[1].code==='cub_read_failed'));
 assert.equal(f.posts.length,0);assert.ok([...f.timers.values()].some(x=>x.n===60000));
 f.setCubFault(false);f.fire(60000);await f.tick();
 assert.equal(f.readHistory().revision,old+2);assert.equal(f.readHistory().pending.length,1);
});
test('large accounted source delta is persisted without automatic replay when auto disabled',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 f.setHistory([hrow(123),...Array.from({length:25},(_,i)=>hrow(200+i))]);await historyMenu(f,'scan');
 assert.equal(f.readHistory().rows.length,26);assert.equal(f.readHistory().pending.length,25);assert.equal(f.posts.length,0);
});

test('local source journal persists before a failed cloud snapshot and later recovers',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 const old=f.readHistory().revision;
 f.setCloudSnapshotFault(true);f.setHistory([hrow(123),hrow(125)]);await historyMenu(f,'scan');
 assert.equal(f.readHistory().revision,old+1);assert.equal(f.readHistory().pending.length,1);assert.equal(f.posts.length,0);
 f.setCloudSnapshotFault(false);f.fire(60000);await f.tick();
 assert.equal(f.readHistory().revision,old+2);assert.equal(f.readHistory().pending.length,1);
});

test('one-shot historical import is explicit, frozen and resumes without repeat posts',async()=>{
 const f=fixture({delivery:true,history:true,delta:true});await historySetup(f);
 f.setHistory([hrow(125),hrow(126)]);await historyMenu(f,'scan');assert.equal(f.posts.length,0);
 await historyMenu(f,'import_request');await historyApprove(f);
 assert.equal(f.posts.length,2);assert.ok(f.cloudCalls.filter(x=>x[0]==='history:enqueue').every(x=>x[1].mode==='backfill'));
 await historyMenu(f,'scan');assert.equal(f.posts.length,2);
 f.pilot.stop();f.pilot.start();f.fire(1000);await f.tick();assert.equal(f.posts.length,2);
 f.setHistory([hrow(125),hrow(126),hrow(128)]);await historyMenu(f,'scan');assert.equal(f.posts.length,2);
 f.pilot.historyReport();assert.ok(f.reports.at(-1).items.some(x=>x.title.includes('Импорт: 2 / 2')));
});
