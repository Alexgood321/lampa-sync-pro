'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const core=require('../adapters/universal-metadata-resolver.cjs');
const item={sourceId:'123',title:'Русское название / Другое название',kind:'movie',year:'2026'};
const detail={sourceId:'123',identityVerified:true,imdbConflict:false,imdbId:null,originalTitle:'Original Film',directors:[],runtime:null};
const card={id:100,title:'Русское название',original_title:'Original Film',release_date:'2026-01-01',source:'tmdb'};
function f(opts={}){
 const calls=[];
 const get=async path=>{calls.push(path);return path.startsWith('search/')?{page:1,total_pages:1,total_results:1,results:[card],...opts.search}:({...card,...opts.full});};
 return {calls,run:()=>core.resolve({...item,...opts.item},{...detail,...opts.detail},get,()=>opts.valid!==false)};
}
test('distinct original and localized title, type and year, complete search, full card agreement',async()=>{const h=f();const r=await h.run();assert.equal(r.media,'tmdb:movie:100');assert.equal(r.method,'original_local_year');assert.equal(h.calls.length,4);});
test('not unique original title and year',async()=>assert.equal(await f({search:{total_results:2,results:[card,{...card,id:101}]}}).run(),null));
test('partial search is never considered unique',async()=>assert.equal(await f({search:{total_results:2}}).run(),null));
test('wrong original title, wrong year, wrong kind, conflicting external evidence rejected',async()=>{for(const opts of [{full:{original_title:'Other'}},{full:{release_date:'2025-01-01'}},{full:{media_type:'tv'}},{detail:{imdbConflict:true}},{detail:{imdbId:'tt1234567'}},{detail:{identityVerified:false}},{detail:{originalTitle:''}},{valid:false}])assert.equal(await f(opts).run(),null);});
test('original title alone is insufficient',async()=>assert.equal(await f({item:{title:'Original Film'}}).run(),null));
test('original title with exact director and runtime can resolve untranslated title',async()=>{const r=await f({item:{title:'Original Film'},detail:{directors:['Person'],runtime:101},full:{runtime:100,credits:{crew:[{job:'Director',name:'Person'}]}}}).run();assert.equal(r.method,'original_director_runtime');});
test('conflicting director or duration blocks even matching titles',async()=>{assert.equal(await f({detail:{directors:['Other']},full:{credits:{crew:[{job:'Director',name:'Person'}]}}}).run(),null);assert.equal(await f({detail:{runtime:100},full:{runtime:130}}).run(),null);});
test('all queries must resolve same identity, including later result pages',async()=>{let calls=0;const get=async path=>{if(!path.startsWith('search/'))return card;calls++;return {page:1,total_pages:1,total_results:1,results:[{...card,id:calls===2?101:100}]};};assert.equal(await core.resolve(item,detail,get,()=>true),null);});
test('second page exact competitor blocks auto mapping',async()=>{const get=async path=>({page:path.endsWith('page=1')?1:2,total_pages:2,total_results:2,results:[{...card,id:path.endsWith('page=1')?100:101}]});assert.equal(await core.resolve(item,detail,get,()=>true),null);});

test('unindexed alternate alias does not block original plus independently found localized title',async()=>{const get=async path=>!path.startsWith('search/')?card:path.includes(encodeURIComponent('Другое название'))?{page:1,total_pages:0,total_results:0,results:[]}:{page:1,total_pages:1,total_results:1,results:[card]};const r=await core.resolve(item,detail,get,()=>true);assert.equal(r.media,'tmdb:movie:100');});
test('all localized aliases missing from search cannot auto approve title alone',async()=>{const get=async path=>!path.startsWith('search/')?card:path.includes(encodeURIComponent('Original Film'))?{page:1,total_pages:1,total_results:1,results:[card]}:{page:1,total_pages:0,total_results:0,results:[]};assert.equal(await core.resolve(item,detail,get,()=>true),null);});

test('cross-script director names do not contradict otherwise exact bilingual identity',async()=>{
 const r=await f({detail:{directors:['Мервин ЛеРой'],runtime:138},full:{runtime:138,credits:{crew:[{job:'Director',name:'Mervyn LeRoy',original_name:'Mervyn LeRoy'}]}}}).run();
 assert.equal(r.method,'original_local_year');
});
test('uncomparable director alone cannot corroborate original title',async()=>{
 assert.equal(await f({item:{title:'Original Film'},detail:{directors:['Мервин ЛеРой'],runtime:138},full:{runtime:138,credits:{crew:[{job:'Director',name:'Mervyn LeRoy'}]}}}).run(),null);
});
test('exact original and RU translation plus matching runtime when alias search is empty',async()=>{
 const get=async(path,lang)=>{
   if(!path.startsWith('search/')){assert.equal(lang,'ru-RU');return {...card,title:'Original Film',runtime:138,translations:{translations:[{iso_639_1:'ru',data:{title:'Русское название'}}]}};}
   if(path.includes(encodeURIComponent('Original Film'))){assert.equal(lang,'en-US');return {page:1,total_pages:1,total_results:1,results:[{...card,title:'Original Film'}]};}
   assert.equal(lang,'ru-RU');return {page:1,total_pages:0,total_results:0,results:[]};
 };
 const r=await core.resolve(item,{...detail,runtime:138},get,()=>true);assert.equal(r.method,'original_local_runtime');
 assert.equal(await core.resolve(item,detail,get,()=>true),null);
});
test('specific refusal codes for incomplete results, conflicts and missing source metadata',async()=>{
 let reason;
 const run=(d,get)=>core.resolve(item,d,get,()=>true,x=>reason=x);
 assert.equal(await run({...detail,imdbConflict:true},async()=>{throw Error('must not fetch');}),null);assert.equal(reason,'imdb_conflict');
 assert.equal(await run(detail,async()=>({page:1,total_pages:1,total_results:2,results:[card]})),null);assert.equal(reason,'search_incomplete');
 assert.equal(await run({...detail,directors:['Другой режиссёр']},async p=>p.startsWith('search/')?{page:1,total_pages:1,total_results:1,results:[card]}:{...card,credits:{crew:[{job:'Director',name:'Мервин ЛеРой'}]}}),null);assert.equal(reason,'director_conflict');
});

test('verified detail fills missing type/year but never overrides conflicting source evidence',()=>{
 assert.equal(core.enrichHistoryItem({...item,kind:'',year:''},{...detail,kind:'movie',year:'2026'}).kind,'movie');
 assert.equal(core.enrichHistoryItem({...item,kind:'',year:''},{...detail,kind:'movie',year:'2026'}).year,'2026');
 assert.equal(core.enrichHistoryItem(item,{...detail,kind:'tv',year:'2026'}),null);
 assert.equal(core.enrichHistoryItem(item,{...detail,kind:'movie',year:'2025'}),null);
});
test('unindexed original query requires exact alias plus independent corroboration',async()=>{
 const get=async p=>!p.startsWith('search/')?{...card,runtime:100}:p.includes(encodeURIComponent('Original Film'))?{page:1,total_pages:0,total_results:0,results:[]}:{page:1,total_pages:1,total_results:1,results:[card]};
 assert.equal(await core.resolve(item,detail,get,()=>true,undefined,true),null);
 const r=await core.resolve(item,{...detail,runtime:100},get,()=>true,undefined,true);
 assert.equal(r.media,'tmdb:movie:100');
});

test('history-only exact alternate original title plus independent director identifies otherwise missed work',async()=>{
 const candidate={...card,original_title:'Canonical Original'};
 const get=async p=>p.startsWith('search/')?{page:1,total_pages:1,total_results:1,results:[candidate]}:{...candidate,alternative_titles:{titles:[{iso_3166_1:'US',title:'Original Film'}]},credits:{crew:[{job:'Director',name:'Person'}]}};
 assert.equal((await core.resolve(item,{...detail,directors:['Person']},get,()=>true,undefined,true)).method,'verified_alternate_title');
 assert.equal(await core.resolve(item,detail,get,()=>true,undefined,true),null);
 assert.equal(await core.resolve(item,{...detail,directors:['Other']},get,()=>true,undefined,true),null);
});
test('modest runtime variance needs exact bilingual metadata and exact director',async()=>{
 const get=async p=>p.startsWith('search/')?{page:1,total_pages:1,total_results:1,results:[card]}:{...card,runtime:100,credits:{crew:[{job:'Director',name:'Person'}]}};
 assert.equal((await core.resolve(item,{...detail,directors:['Person'],runtime:110},get,()=>true,undefined,true)).media,'tmdb:movie:100');
 assert.equal(await core.resolve(item,{...detail,runtime:110},get,()=>true,undefined,true),null);
 assert.equal(await core.resolve(item,{...detail,directors:['Person'],runtime:140},get,()=>true,undefined,true),null);
});
