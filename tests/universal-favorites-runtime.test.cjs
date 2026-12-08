'use strict';
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const src=fs.readFileSync(require.resolve('../lampa-sync-pro.js'),'utf8');
const body=src.slice(src.indexOf('  var universalFavorites=(function(){'),src.indexOf('  function registerSettings() {'));
function fixture(){
 const db=new Map(),reports=[],notes=[],timers=new Map(),calls=[];
 let seq=0, items=[{sourceId:'123',title:'Film',year:'2025',kind:'movie'}],fault=false,cubFault=false,scope='source-a',observation=false;
 const state={auth:{},userId:'11111111-1111-1111-1111-111111111111',deviceId:'22222222-2222-2222-2222-222222222222'};
 const permit={sync:true,user:{id:5},profile:{id:1},token:'secret-test-token'};
 const adapter={version:1,context:()=>({scope}),scan:async()=>{calls.push('source');if(fault)throw Error('source_read_failed');return {scope,complete:true,authenticated:true,items,...(observation?{evidence:{mode:'observation'}}:{})};}};
 const win={LampaHDRezkaUniversal:adapter,localStorage:{getItem:k=>db.has(k)?db.get(k):null,setItem:(k,v)=>db.set(k,v)}};
 const L={Account:{Permit:permit,Api:{load:async(p,opts,post)=>{calls.push(p);assert.equal(post,undefined);return cubFault?{}:{version:'42',bookmarks:[]};}}},Select:{show:r=>reports.push(r)}};
 const ctx={state,L,win,STOPPED:false,Date,JSON,Object,Array,Number,String,Error,validUUID:()=>true,note:s=>notes.push(s),
 setTimeout:(f,n)=>{timers.set(++seq,{f,n});return seq;},clearTimeout:id=>timers.delete(id)};
 vm.createContext(ctx);vm.runInContext(body+'\nthis.pilot=universalFavorites;',ctx);
 const pilot=ctx.pilot,read=()=>JSON.parse([...db.values()][0]||'null');
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 async function enable(){pilot.toggle();reports.at(-1).onSelect({enable:true});await tick();}
 async function scan(){pilot.scan();await tick();}
 return {pilot,read,enable,scan,calls,db,reports,notes,timers,permit,setItems:x=>items=x,setFault:x=>fault=x,setCubFault:x=>cubFault=x,setScope:x=>scope=x,setObservation:x=>observation=x};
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
