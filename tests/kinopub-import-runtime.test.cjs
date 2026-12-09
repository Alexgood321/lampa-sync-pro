'use strict';
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const src=fs.readFileSync(require.resolve('../lampa-sync-pro.js'),'utf8');
const body=src.slice(src.indexOf('  var universalFavorites=(function(){'),src.indexOf('  function registerSettings() {'));
const clone=x=>JSON.parse(JSON.stringify(x));
function fixture(){
 const storage=new Map(),timers=new Map(),menus=[],notes=[],reads=[],actions=[],posts=[],jobs=new Map(),queue=new Map();
 let seq=0,session=0,scope='account-a',phase='running',report={},frozen=false,revision=20;
 const state={auth:{},userId:'11111111-1111-4111-8111-111111111111',deviceId:'22222222-2222-4222-8222-222222222222'};
 const card=id=>({id:100+id,source:'tmdb',title:'Film '+id,original_title:'Original '+id,release_date:'2022-01-01',external_ids:{imdb_id:'tt123456'+id}});
 let cub=[{type:'book',card_id:101,data:JSON.stringify(card(1))},{type:'history',card_id:101,data:JSON.stringify(card(1))}];
 const adapter={version:1,open:async()=>({scope,session:String(++session)}),context:()=>({scope,session:String(session)}),get:async(p,q)=>{
    reads.push([p,clone(q)]);
    if(p==='user')return {status:200,user:{username:'verified',reg_date:1}};
    if(p==='bookmarks')return {status:200,items:[{id:7,count:2,updated:1}]};
    if(p==='bookmarks/7')return {status:200,folder:{id:7},items:[{id:1,type:'movie'},{id:2,type:'movie'}]};
    if(p==='history'){
      let rows=Array.from({length:q.page===1?50:38},(_,i)=>({item:{id:1+i%3,type:'movie'},counter:0,deleted:i%3===2?1:0}));
      if(q.page===2)rows[37]=null;
      return {status:200,history:rows,pagination:{total:2,current:q.page,perpage:50,total_items:88}};
    }
    const m=p.match(/^items\/([12])$/);assert.ok(m,p);
    return {status:200,item:{id:Number(m[1]),type:'movie',year:2022,imdb:1234560+Number(m[1])}};
 }};
 const win={document:{visibilityState:'visible'},LampaKinoPubImport:adapter,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}};
 const L={Account:{Permit:{sync:true,user:{id:5},profile:{id:1},token:'test'},Api:{load:async(p,opts,post)=>{
    if(p==='bookmarks/dump')return {version:revision,bookmarks:clone(cub)};
    assert.equal(p,'bookmarks/add');assert.equal(queue.get(post.type+':'+post.card_id),'attempted');
    assert.ok(!cub.some(x=>x.type===post.type&&x.card_id===post.card_id),'no duplicate native add');
    posts.push(clone(post));cub.push({type:post.type,card_id:post.card_id,data:post.data});revision++;return {};
 }},Bookmarks:{update:()=>{}}},Select:{show:m=>menus.push(m)}};
 function count(){let c={};for(const j of jobs.values()){c[j.target_group]||={};c[j.target_group][j.state]=(c[j.target_group][j.state]||0)+1;}return c;}
 function request(method,path,payload,jwt,done){
   assert.equal(path,'/rest/v1/rpc/lsp_kp_import_v1');const a=payload.p_action,d=clone(payload.p_data);
   actions.push([a,d]);const out=(status,x={})=>done(null,{status,...x});
   if(a==='status'&&!frozen)return out('import_none');
   if(a==='start'){
      assert.ok(!frozen);frozen=true;report=d.scan_report;for(const x of d.items)jobs.set(x.target_group+':'+x.source_id,{...x,state:'mapping'});
   }
   if(['start','status','work'].includes(a))return out('import_status',{phase,counts:count(),scan_report:report,work:a==='work'?Array.from(jobs.values()).filter(x=>['mapping','ready','uncertain'].includes(x.state)).slice(0,3).map(clone):[],review:[]});
   const j=jobs.get(d.group+':'+d.source_id);assert.ok(j,'frozen membership');
   if(a==='map'){for(const k of jobs.values())if(k.source_id===j.source_id&&k.state==='mapping'){k.state='ready';k.media_key=d.media;k.external_id=d.external_id;}return out('mapped');}
   const k=d.group+':'+Number(d.media.split(':')[2]);
   if(a==='present'){assert.ok(cub.some(x=>x.type===d.group&&x.card_id===Number(d.media.split(':')[2])));j.state='present';return out('present');}
   if(a==='claim'){assert.ok(!queue.has(k));queue.set(k,'leased');return out('leased',{fence:1});}
   if(a==='arm'){assert.equal(queue.get(k),'leased');assert.equal(d.observation,'absent');queue.set(k,'attempted');return out('attempted',{fence:1,lease_until:new Date(Date.now()+60000).toISOString()});}
   if(a==='finish'){assert.equal(queue.get(k),'attempted');assert.equal(d.observation,'present');queue.set(k,'confirmed');j.state='confirmed';return out('confirmed',{fence:1});}
   throw Error('unexpected action '+a);
 }
 const ctx={state,L,win,STOPPED:false,Date,JSON,Object,Array,Number,String,Error,validUUID:x=>/^[a-f0-9-]{36}$/.test(x),note:s=>notes.push(s),token:cb=>cb(null,'fixture'),request,
 episodeTmdb:async p=>{let m=p.match(/^find\/tt123456([12])\?/);if(m)return {movie_results:[card(Number(m[1]))],tv_results:[]};m=p.match(/^movie\/10([12])\?/);assert.ok(m,p);return card(Number(m[1]));},
 setTimeout:(f,n)=>{timers.set(++seq,{f,n});return seq;},clearTimeout:id=>timers.delete(id)};
 vm.createContext(ctx);vm.runInContext(body+'\nthis.pilot=universalFavorites;',ctx);
 async function prepare(){await ctx.pilot.kpReport();await menus.at(-1).onSelect({action:'prepare'});return menus.at(-1);}
 async function fire(){const e=Array.from(timers).find(([,x])=>[1000,45000].includes(x.n));if(!e)return false;timers.delete(e[0]);e[1].f();for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));return true;}
 return {prepare,fire,menus,notes,reads,actions,posts,jobs,getReport:()=>report,changeScope:()=>{scope='other';}};
}
test('real embedded importer scans 88 rows then delivers only missing cards after approval',async()=>{
 const f=fixture(),m=await f.prepare();assert.match(m.title,/только отсутствующие/);assert.ok(m.items.some(x=>x.title.includes('история 88')));
 assert.equal(f.actions.filter(x=>x[0]==='start').length,0);assert.equal(f.posts.length,0);
 assert.deepEqual(f.reads.filter(x=>x[0]==='history').map(x=>x[1].page),[1,2,1,2]);
 await m.onSelect({approve:true});
 assert.equal(f.getReport().history_rows,88);assert.equal(f.getReport().review_history,1);
 assert.equal(f.jobs.size,4);assert.ok([...f.jobs.values()].filter(x=>x.target_group==='history').every(x=>x.last_seen===null));
 for(let i=0;i<8;i++){if(!await f.fire())break;}
 assert.deepEqual(f.posts.map(x=>[x.type,x.card_id]),[['book',102],['history',102]]);
 assert.ok([...f.jobs.values()].every(x=>['confirmed','present'].includes(x.state)));
 assert.equal(f.actions.filter(x=>x[0]==='start').length,1);assert.equal(f.notes.length,0);
});
test('account changes between preview and approval cannot freeze or write',async()=>{
 const f=fixture(),m=await f.prepare();f.changeScope();await m.onSelect({approve:true});
 assert.equal(f.actions.filter(x=>x[0]==='start').length,0);assert.equal(f.posts.length,0);
 assert.ok(f.notes.some(x=>x.includes('scope_changed')));
});
