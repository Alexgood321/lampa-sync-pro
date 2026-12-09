'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../adapters/universal-read-v1.cjs');
async function runTests(core,check){
 const ctx=()=>({scope:"test",session:"ephemeral"}), user={status:200,user:{username:"test-account",reg_date:1}}, folder={status:200,items:[{id:7,count:1,updated:5}]}, item={id:123,type:"serial",private:"ignore"}, history={counter:1,first_seen:10,last_seen:20,time:140,deleted:false,item,media:{id:99,number:4,snumber:2,duration:2000}};
 const hist={status:200,history:[history],pagination:{total:1,current:1,perpage:50,total_items:1}};
 const folderPage={status:200,folder:{id:7},items:[item]};
 const transport=over=>async(path,params)=>{if(over&&Object.hasOwn(over,path)){let x=over[path];return typeof x==="function"?x(params):x;}return ({user,bookmarks:folder,"bookmarks/7":folderPage,history:hist})[path];};
 const scan=(over,extra={})=>core.kinoPubRead({get:transport(over),context:ctx,selectedFolders:["7"],...extra});
 const throws=async(fn,reason)=>{try{await fn();return false;}catch(e){return e.message===reason;}};
 const hd={authenticated:true,accountVerified:true,collectionMarker:true,categoryId:"7",page:1,expectedCount:1,next:false,rawCount:1,items:[{filmId:123,filmIdVerified:true}]};
 const cont={authenticated:true,accountVerified:true,resumeMarker:true,rawCount:1,items:[{filmId:123,filmIdVerified:true,seasonLabel:2,episodeLabel:4,watched:true}]};
 const movie={type:"book",card_id:100,data:JSON.stringify({id:100,source:"tmdb",original_title:"Film"})};
 const tv={type:"book",card_id:100,data:{id:100,source:"tmdb",original_name:"Show"}};
 const dump=rows=>({version:"42",bookmarks:rows});
 const cubGet=async path=>({"bookmarks/dump":dump([movie]),"history/list?page=1&group=card":{history:[{season:2,episode:3,watched_at:"2026-01-01"}],total:1},"history/card?card_id=tv_100":{history:[{}]},"timeline/dump":{timelines:{"a":{}}}})[path];
 const cases=[
 ["KinoPub valid authenticated scan",async()=>{const r=await scan();return r.memberships.length===1&&r.history.length===1&&!r.authoritativeSnapshot&&!r.productionWrite;}],
 ["KinoPub no private fields",async()=>{const r=await scan();return !JSON.stringify(r).includes("test-account")&&!JSON.stringify(r).includes("private");}],
 ["KinoPub provider identity not TMDB",async()=>{const r=await scan();return r.memberships[0].mediaKey===null&&r.memberships[0].sourceId==="123";}],
 ["KinoPub history is observation, not confirmed progress",async()=>{const r=await scan();return r.history[0].observedTime===140&&r.history[0].providerEpisode===4&&!r.history[0].confirmedCheckpoint&&r.history[0].eventIdentity===null;}],
 ["KinoPub auth rejection",()=>throws(()=>scan({user:{status:401}}),"provider_rejected")],
 ["KinoPub folder without total_items uses independent count",async()=>{const r=await scan({bookmarks:{status:200,items:[{id:7,count:2,updated:5}]},"bookmarks/7":p=>({status:200,folder:{id:7},items:[{...item,id:p.page}],pagination:{total:2,current:p.page,perpage:1}})});return r.memberships.length===2;}],
 ["KinoPub complete folder with partial pagination",async()=>{const r=await scan({"bookmarks/7":{...folderPage,pagination:{total:1,current:1}}});return r.memberships.length===1;}],
 ["KinoPub folder contradictory total_items fails",()=>throws(()=>scan({bookmarks:{status:200,items:[{id:7,count:2,updated:5}]},"bookmarks/7":{...folderPage,pagination:{total:1,current:1,perpage:1,total_items:1}}}),"pagination_invalid")],
 ["KinoPub history total as item count",async()=>{const r=await scan({history:p=>({status:200,history:[{...history,media:{...history.media,id:90+p.page}},{...history,media:{...history.media,id:100+p.page}}].slice(0,p.page===2?1:2),pagination:{total:3,current:p.page,perpage:2,total_items:3}})});return r.history.length===3;}],
 ["KinoPub missing history count still fails",()=>throws(()=>scan({history:{...hist,pagination:{total:1,current:1,perpage:50}}}),"pagination_invalid")],
 ["KinoPub folder count mismatch",()=>throws(()=>scan({"bookmarks/7":{...folderPage,items:[]}}),"folder_incomplete")],
 ["KinoPub folder id mismatch",()=>throws(()=>scan({"bookmarks/7":{...folderPage,folder:{id:8}}}),"folder_mismatch")],
 ["KinoPub missing history pagination",()=>throws(()=>scan({history:{status:200,history:[history]}}),"pagination_unverified")],
 ["KinoPub incomplete page",()=>throws(()=>scan({history:{...hist,history:[]}}),"page_incomplete")],
 ["KinoPub history field not items",()=>throws(()=>scan({history:{...hist,history:null,items:[history]}}),"pagination_unverified")],
 ["KinoPub invalid history timestamp",()=>throws(()=>scan({history:{...hist,history:[{...history,last_seen:5}]}}),"history_identity_invalid")],
 ["KinoPub deletion retained only as observation",async()=>{const r=await scan({history:{...hist,history:[{...history,deleted:true}]}});return r.history[0].deleted&&!r.history[0].confirmedCheckpoint;}],
 ["KinoPub changed session",async()=>{let calls=0;return throws(()=>scan(null,{context:()=>({scope:"test",session:++calls>2?"changed":"old"})}),"scope_changed");}],
 ["KinoPub changing history first page",async()=>{let i=0;return throws(()=>scan({history:()=>++i===1?hist:{...hist,history:[{...history,last_seen:21}]}}),"scan_changed");}],
 ["KinoPub stable empty history",async()=>{const r=await scan({history:{status:200,history:[],pagination:{total:0,current:1,perpage:50,total_items:0}}});return r.history.length===0;}],
 ["KinoPub page limit",()=>throws(()=>scan({history:{...hist,pagination:{total:2,current:1,perpage:1,total_items:2}}},{maxPages:1}),"scan_limit")],
 ["HDRezka verified member normalized",()=>core.hdFavoritesPage(hd).rows[0].sourceId==="123"],
 ["HDRezka no account evidence",()=>throws(()=>core.hdFavoritesPage({...hd,accountVerified:false}),"hd_page_unverified")],
 ["HDRezka parser skipped card",()=>throws(()=>core.hdFavoritesPage({...hd,rawCount:2}),"hd_page_unverified")],
 ["HDRezka URL alone insufficient",()=>throws(()=>core.hdFavoritesPage({...hd,items:[{filmId:123,filmIdVerified:false}]}),"hd_identity_unverified")],
 ["HDRezka resume not completed",()=>{const r=core.hdContinue(cont)[0];return r.seasonLabel===2&&r.episodeLabel===4&&r.observedWatchedMarker&&!r.confirmedCheckpoint&&r.observedTime===null;}],
 ["HDRezka resume marker required",()=>throws(()=>core.hdContinue({...cont,resumeMarker:false}),"hd_resume_unverified")],
 ["CUB present",()=>core.targetReadback(dump([movie]),"tmdb:movie:100","book").state==="present"],
 ["CUB absent",()=>core.targetReadback(dump([]),"tmdb:movie:100","book").state==="absent"],
 ["CUB typed collision",()=>core.targetReadback(dump([tv]),"tmdb:movie:100","book").state==="conflict"],
 ["CUB cross-group collision",()=>core.targetReadback(dump([{...tv,type:"history"}]),"tmdb:movie:100","book").state==="conflict"],
 ["CUB numeric alias collision",()=>core.targetReadback(dump([{...movie,card_id:"0100"}]),"tmdb:movie:100","book").state==="conflict"],
 ["CUB opaque embedded alias",()=>core.targetReadback(dump([{...movie,card_id:"opaque"}]),"tmdb:movie:100","book").state==="conflict"],
 ["CUB unresolved opaque row",()=>core.targetReadback(dump([{type:"book",card_id:"opaque",data:"invalid"}]),"tmdb:movie:100","book").state==="unknown"],
 ["CUB duplicate target",()=>core.targetReadback(dump([movie,movie]),"tmdb:movie:100","book").state==="conflict"],
 ["CUB broken dump not absent",()=>core.targetReadback({bookmarks:[]},"tmdb:movie:100","book").state==="unknown"],
 ["CUB probe only counts",async()=>{const r=await core.cubProbe({get:cubGet,context:ctx,cardKey:"tv_100",timeline:true});return r.bookmarks===1&&r.historyEpisodeRows===1&&r.timelineCount===1&&r.cardHistory===1&&!r.productionWrite;}],
 ["CUB scope changes block result",async()=>{let i=0;return throws(()=>core.cubProbe({get:cubGet,context:()=>({scope:"test",session:++i>2?"changed":"old"})}),"scope_changed");}],
 ["CUB rejects arbitrary card path",()=>throws(()=>core.cubProbe({get:cubGet,context:ctx,cardKey:"../other"}),"card_key_invalid")],
 ["CUB unknown response not success",()=>throws(()=>core.cubProbe({get:async()=>({}),context:ctx}),"cub_dump_invalid")]
 ];
 for(const [name,fn] of cases)await check(name,fn);
}
test('read-only provider contracts',async t=>{await runTests(core,async(name,fn)=>{await t.test(name,async()=>assert.equal(await fn(),true));});});

test('history legacy card fallback requires matching independently obtained metadata',()=>{
 const expected={id:100,source:"tmdb",original_title:"Film",title:"Фильм",release_date:"2021-01-01"};
 const row=data=>({type:"history",card_id:100,data});
 const dump=bookmarks=>({version:10,bookmarks});
 const check=data=>core.targetReadback(dump([row(data)]),"tmdb:movie:100","history",expected);
 assert.equal(check({id:100,original_title:"Film",release_date:"2021-02-01"}).state,"present");
 assert.equal(check({id:100,original_title:"Other",release_date:"2021-02-01"}).reason,"readback_conflict_legacy");
 assert.equal(check({id:100,source:"kp",original_title:"Film",release_date:"2021-02-01"}).reason,"readback_conflict_source");
 assert.equal(check({id:100,source:"tmdb",title:"Фильм",release_date:"2021-02-01"}).state,"present");
 assert.equal(check({id:100,source:"tmdb",title:"Фильм",release_date:"2022-02-01"}).state,"conflict");
 assert.equal(check({id:100,title:"Фильм",release_date:"2021-02-01"}).state,"conflict");
 assert.equal(check({id:100,source:"tmdb",original_name:"TV",first_air_date:"2021-01-01"}).reason,"readback_conflict_type");
 assert.equal(core.targetReadback(dump([row({id:100,original_title:"Film",release_date:"2021-02-01"})]),"tmdb:movie:100","book",expected).state,"conflict");
});

test('card-only history accepts zero counter, missing first/last/media, numeric deletion and isolates bad rows',async()=>{
 const rows=[
   {item:{id:123,type:'serial'},counter:0,last_seen:200,deleted:0},
   {item:{id:124,type:'movie'},deleted:'false',counter:0},
   {item:{id:125,type:'serial'},deleted:1},
   {item:{id:126,type:'serial'},deleted:null},
   null,
   {item:{id:127},first_seen:400,last_seen:100}
 ];
 const response={status:200,history:rows,pagination:{total:1,current:1,perpage:50,total_items:rows.length}};
 const read=async p=>p==='user'?{status:200,user:{username:'x',reg_date:1}}:p==='bookmarks'?{status:200,items:[]}:response;
 const r=await core.kinoPubRead({get:read,context:()=>({scope:'a',session:'b'}),historyMode:'cards'});
 assert.equal(r.history.length,6);assert.equal(r.history[0].lastSeen,200);assert.equal(r.history[1].lastSeen,null);
 assert.equal(r.history[2].deleted,true);assert.equal(r.history[3].quarantined,true);assert.equal(r.history[4].quarantined,true);
 assert.equal(r.history[5].providerType,'unknown');assert.equal(r.history[5].lastSeen,null);
 assert.ok(r.history.every(x=>!x.confirmedCheckpoint));
});
test('card-only scan reads both pages twice, verifies 88 raw rows and rejects second-page change',async()=>{
 const make=(changed=false)=>{let visits={};return async(p,q)=>{
   if(p==='user')return {status:200,user:{username:'a',reg_date:1}};
   if(p==='bookmarks')return {status:200,items:[]};
   let page=q.page;visits[page]=(visits[page]||0)+1;
   let history=Array.from({length:page===1?50:38},(_,i)=>({item:{id:1+(page-1)*50+i,type:'serial'},counter:0,deleted:0}));
   if(changed&&page===2&&visits[page]===2)history[37].item.id=999;
   return {status:200,history,pagination:{current:page,total:2,perpage:50,total_items:88}};
 };};
 const opts={context:()=>({scope:'a',session:'b'}),historyMode:'cards'};
 const r=await core.kinoPubRead({...opts,get:make()});assert.equal(r.history.length,88);assert.equal(r.requests,8);
 await assert.rejects(()=>core.kinoPubRead({...opts,get:make(true)}),/scan_changed/);
});

test('legacy diagnostic differentiates absent date, wrong date and wrong original; no source is guessed',()=>{
 const c={id:100,source:"tmdb",original_title:"Film",title:"Фильм",release_date:"2021-01-01"};
 const check=(data,group="history",options)=>core.targetReadback({version:10,bookmarks:[{type:group,card_id:100,data}]},"tmdb:movie:100",group,c,options);
 assert.equal(check({id:100,original_title:"Film"}).detail,"readback_conflict_legacy_year_missing");
 assert.equal(check({id:100,original_title:"Film",release_date:"2022-01-01"}).detail,"readback_conflict_legacy_year");
 assert.equal(check({id:100,original_title:"Other",release_date:"2021-01-01"}).detail,"readback_conflict_legacy_original");
 assert.equal(check({id:100,source:"tmdb",media_type:"movie",title:"Фильм",original_title:"Film"}).state,"present");
 assert.equal(check({id:100,source:"tmdb",media_type:"movie",title:"Фильм",original_title:"Film"},"book",{legacyBook:true}).state,"present");
 assert.equal(check({id:100,original_title:"Film",release_date:"2021-01-01"},"book",{legacyBook:true}).state,"present");
 assert.equal(check({id:100,source:"foreign",original_title:"Film",release_date:"2021-01-01"}).state,"conflict");
});

test('native Lampa mirrored series aliases are normalized without changing source object',()=>{
 const tv={id:100,source:"tmdb",name:"Сериал",original_name:"Series",first_air_date:"2021-01-01"};
 const native={...tv,title:tv.name,original_title:tv.original_name,release_date:tv.first_air_date};
 const raw=(data,group="history")=>({version:10,bookmarks:[{type:group,card_id:100,data}]});
 const shape=core.normalizeCardShape(native);
 assert.equal(shape.kind,"tv");assert.equal(shape.mirrored,true);assert.equal(shape.card.original_title,undefined);assert.equal(native.original_title,"Series");
 assert.equal(core.targetReadback(raw(native),"tmdb:tv:100","history",tv).state,"present");
 assert.equal(core.targetReadback(raw(native,"book"),"tmdb:tv:100","book",tv,{legacyBook:true}).state,"present");
 assert.equal(core.targetReadback(raw(native),"tmdb:movie:100","history").state,"conflict");
 assert.equal(core.targetReadback(raw({...native,original_title:"Other"}),"tmdb:tv:100","history",tv).state,"conflict");
 assert.equal(core.targetReadback(raw({...native,release_date:"2022-01-01"}),"tmdb:tv:100","history",tv).state,"conflict");
 assert.equal(core.targetReadback(raw({...native,media_type:"movie"}),"tmdb:tv:100","history",tv).state,"conflict");
 assert.equal(core.targetReadback(raw({...native,source:"kp"}),"tmdb:tv:100","history",tv).state,"conflict");
 assert.equal(core.targetReadback(raw(native),"tmdb:tv:100","history",{...tv,original_name:"Other"}).state,"conflict");
 assert.equal(core.targetReadback({version:10,bookmarks:[...raw(native).bookmarks,...raw(native).bookmarks]},"tmdb:tv:100","history",tv).state,"conflict");
});
