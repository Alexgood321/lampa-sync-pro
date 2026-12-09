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
