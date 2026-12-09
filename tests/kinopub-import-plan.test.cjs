'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const core=require('../adapters/kinopub-import-plan.cjs');
const item=(id,type='serial')=>({sourceId:String(id),providerType:type});
const scan=(memberships,history)=>({status:'observed',accountStableDuringRead:true,memberships,history});
test('one shot dedupes folder memberships and histories, excludes deletions',()=>{
 const r=core.plan(scan([item(1),item(1),item(2,'movie')],[{...item(1),lastSeen:100,deleted:false},{...item(1),lastSeen:200,deleted:false},{...item(3),lastSeen:300,deleted:true}]));
 assert.equal(r.length,3);assert.equal(r.find(x=>x.target_group==='history').last_seen,200);
 assert.equal(r.filter(x=>x.target_group==='book').length,2);
});
test('unknown deletion and conflicting source type fail closed',()=>{
 assert.throws(()=>core.plan(scan([item(1)],[{...item(1),lastSeen:1}])),/history_unverified/);
 assert.throws(()=>core.plan(scan([item(1)],[{...item(1,'movie'),lastSeen:1,deleted:false}])),/source_type_conflict/);
});
test('only exact IMDb, media type and year; numeric IDs not aliases',()=>{
 const j={source_id:'5',provider_type:'serial'},d={id:5,type:'serial',imdb:123456,year:2022};
 const f={tv_results:[{id:77}],movie_results:[]},full={id:77,first_air_date:'2022-01-01',external_ids:{imdb_id:'tt0123456'}};
 assert.equal(core.proof(j,d,f,full).media,'tmdb:tv:77');
 assert.equal(core.proof(j,d,{...f,movie_results:[{id:77}]},full),null);
 assert.equal(core.proof(j,d,f,{...full,first_air_date:'2021-01-01'}),null);
 assert.equal(core.proof(j,{...d,id:6},f,full),null);
});
test('embedded core parity',()=>{
 const s=fs.readFileSync(require.resolve('../adapters/kinopub-import-plan.cjs'),'utf8').replace(/\nmodule\.exports=createKinoImportPlan\(\);\s*$/,'');
 assert.ok(fs.readFileSync(require.resolve('../lampa-sync-pro.js'),'utf8').includes(s));
});

test('card-only plan preserves missing dates, deduplicates and reports excluded rows',()=>{
 const r=core.prepare({...scan([item(1),item(1),item(2,'movie')],[{...item(1),deleted:false,lastSeen:null},{...item(1),deleted:false,lastSeen:200},{...item(3,'movie'),deleted:false,lastSeen:null},{...item(4),deleted:true},{...item(5),deleted:null,quarantined:true,reason:'deletion_marker_unknown'},{...item(2),deleted:false,lastSeen:100}]),historyMode:'cards'});
 assert.equal(r.items.length,3);assert.equal(r.items.find(x=>x.source_id==='3').last_seen,null);
 assert.equal(r.report.history_rows,6);assert.equal(r.report.deleted_history,1);assert.equal(r.report.review_book,1);assert.equal(r.report.review_history,2);assert.equal(r.report.unknown_history_dates,2);
});
test('unknown list type may be resolved only by exact authenticated detail and IMDb proof',()=>{
 const j={source_id:'5',provider_type:'unknown'},d={id:5,type:'3D',imdb:123456,year:2022};
 const f={tv_results:[],movie_results:[{id:77}]},full={id:77,release_date:'2022-01-01',external_ids:{imdb_id:'tt0123456'}};
 assert.equal(core.proof(j,d,f,full).media,'tmdb:movie:77');assert.equal(core.proof(j,{...d,id:6},f,full),null);
 assert.equal(core.proof({...j,provider_type:'serial'},d,f,full),null);
});

test('exact verified IMDb permits missing year but never a contradictory one',()=>{
 const j={source_id:'5',provider_type:'serial'},d={id:5,type:'serial',imdb:123456};
 const f={tv_results:[{id:77}],movie_results:[]},full={id:77,first_air_date:'2022-01-01',external_ids:{imdb_id:'tt0123456'}};
 assert.equal(core.proof(j,d,f,full).media,'tmdb:tv:77');
 assert.equal(core.proof(j,{...d,year:2021},f,full),null);
 assert.equal(core.proof(j,d,f,{...full,external_ids:{imdb_id:'tt9999999'}}),null);
});

test('metadata fallback requires two distinct explicit bilingual titles and exact provider type',()=>{
 const j={source_id:'5',provider_type:'serial'},d={id:5,type:'serial',title:'Сериал / Series',year:2022,imdb:0};
 assert.equal(core.metadataInput(j,d).detail.originalTitle,'Series');
 for(const bad of [{imdb:123456},{imdb:'bad'},{title:'Only one title'},{title:'Series / Series'},{title:'A / B / C'},{year:0},{id:6},{type:'movie'}])assert.equal(core.metadataInput(j,{...d,...bad}),null);
});
