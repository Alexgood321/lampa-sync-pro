'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../adapters/universal-cub-delivery-v1.cjs');
async function runTests(core,check){
 const owner="11111111-1111-1111-1111-111111111111",worker="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
 const binding={owner,target:"binding1",cubAccount:"account1",cubProfile:"profile1"};
 const card={source:"tmdb",id:100,title:"Movie",original_title:"Movie",release_date:"2026-01-01",poster_path:"/a.jpg",secret:"discard"};
 const raw=(rows=[],version=10)=>({bookmarks:rows,version});
 const present=raw([{type:"book",card_id:100,data:card}],11);
 const fixture=(opts={})=>{
   const calls=[],payloads=[];
   let ctx={...binding,sessionEpoch:"epoch1"},reads=0;
   const statuses={claim:"leased",observe:"confirmed",arm:"attempted",finish:"confirmed",...opts.statuses};
   const queue=async a=>{calls.push(a.action);if(opts.queueHook)await opts.queueHook(a,()=>{ctx={...ctx,sessionEpoch:"epoch2"};});
     return {status:statuses[a.action],fence:opts.fence===undefined?1:opts.fence};};
   const cub={dump:async()=>{calls.push("dump");return (opts.dumps||[raw(),present])[reads++];},
     add:async p=>{calls.push("add");payloads.push(p);if(opts.addHook)await opts.addHook(()=>{ctx={...ctx,sessionEpoch:"epoch2"};});}};
   return {calls,payloads,run:(extra={})=>core.deliver({queue,cub,context:()=>ctx,binding,card,media:"tmdb:movie:100",worker,enabled:true,capabilityVerified:true,...extra})};
 };
 const cases=[
 ["default off never touches queue",async()=>{const f=fixture();return (await f.run({enabled:false})).status==="disabled"&&f.calls.length===0;}],
 ["unverified capability",async()=>{const f=fixture();return (await f.run({capabilityVerified:false})).status==="disabled"&&f.calls.length===0;}],
 ["history requires separate explicit capability",async()=>{const f=fixture();return (await f.run({group:"history"})).status==="disabled"&&f.calls.length===0;}],
 ["explicit legacy history capability uses history only",async()=>{const f=fixture({dumps:[raw(),raw([{type:"history",card_id:100,data:card}],11)]});const r=await f.run({group:"history",legacyHistoryVerified:true});return r.status==="confirmed"&&f.payloads.length===1&&f.payloads[0].type==="history";}],
 ["invalid account binding",async()=>{const f=fixture();return (await f.run({context:()=>({...binding,cubProfile:"other",sessionEpoch:"e"})})).status==="scope_changed"&&f.calls.length===0;}],
 ["card identity mismatch",async()=>{const f=fixture();return (await f.run({media:"tmdb:tv:100"})).status==="invalid_card"&&f.calls.length===0;}],
 ["successful exact order",async()=>{const f=fixture();const r=await f.run();return r.status==="confirmed"&&r.posted&&f.calls.join(",")==="claim,dump,arm,add,dump,finish";}],
 ["allowlisted payload excludes secret",async()=>{const f=fixture();await f.run();const p=f.payloads[0];return p.type==="book"&&p.card_id===100&&p.id===0&&!JSON.parse(p.data).secret;}],
 ["present skips write",async()=>{const f=fixture({dumps:[present]});return (await f.run()).status==="confirmed"&&f.calls.join(",")==="claim,dump,observe";}],
 ["busy never reads or sends",async()=>{const f=fixture({statuses:{claim:"busy"}});return (await f.run()).status==="busy"&&f.calls.join(",")==="claim";}],
 ["uncertain never retries",async()=>{const f=fixture({statuses:{claim:"uncertain"}});return (await f.run()).status==="uncertain"&&f.payloads.length===0;}],
 ["suppressed never retries",async()=>{const f=fixture({statuses:{claim:"suppressed"}});return (await f.run()).status==="suppressed"&&f.payloads.length===0;}],
 ["invalid fence",async()=>{const f=fixture({fence:0});return (await f.run()).status==="queue_unknown"&&f.payloads.length===0;}],
 ["bad dump never sends",async()=>{const f=fixture({dumps:[{}]});return (await f.run()).status==="readback_blocked"&&f.payloads.length===0;}],
 ["alias collision never sends",async()=>{const f=fixture({dumps:[raw([{type:"history",card_id:100,data:{id:100,source:"tmdb",original_name:"TV"}}])]});return (await f.run()).status==="readback_blocked"&&f.payloads.length===0;}],
 ["history conflict releases only pre-POST lease",async()=>{const f=fixture({statuses:{defer:"deferred"},dumps:[raw([{type:"history",card_id:100,data:{id:100,source:"tmdb",original_name:"TV"}}])]});const r=await f.run({group:"history",legacyHistoryVerified:true});return r.status==="readback_blocked"&&r.reason==="readback_conflict_type"&&r.deferred&&f.calls.join(",")==="claim,dump,defer"&&f.payloads.length===0;}],
 ["history invalid dump never arms",async()=>{const f=fixture({statuses:{defer:"deferred"},dumps:[{}]});const r=await f.run({group:"history",legacyHistoryVerified:true});return r.reason==="readback_unknown"&&r.deferred&&f.payloads.length===0;}],
 ["history failed release never arms",async()=>{const f=fixture({statuses:{defer:"stale_fence"},dumps:[{}]});const r=await f.run({group:"history",legacyHistoryVerified:true});return r.status==="readback_blocked"&&!r.deferred&&f.payloads.length===0;}],
 ["failed arm never sends",async()=>{const f=fixture({statuses:{arm:"stale_fence"}});return (await f.run()).status==="arm_unconfirmed"&&f.payloads.length===0;}],
 ["lost arm response never sends",async()=>{const f=fixture({queueHook:a=>{if(a.action==="arm")throw Error("timeout");}});return (await f.run()).status==="unconfirmed"&&f.payloads.length===0;}],
 ["profile changed during arm",async()=>{const f=fixture({queueHook:(a,change)=>{if(a.action==="arm")change();}});return (await f.run()).status==="scope_changed"&&f.payloads.length===0;}],
 ["POST timeout confirmed via fresh readback",async()=>{const f=fixture({addHook:()=>{throw Error("timeout");}});return (await f.run()).status==="confirmed"&&f.payloads.length===1;}],
 ["POST timeout absent remains uncertain",async()=>{const f=fixture({dumps:[raw(),raw([],11)],addHook:()=>{throw Error("timeout");},statuses:{finish:"uncertain"}});return (await f.run()).status==="uncertain"&&f.payloads.length===1;}],
 ["stale readback never claims confirmed",async()=>{const f=fixture({dumps:[raw([],12),present]});return (await f.run()).status==="uncertain"&&f.payloads.length===1;}],
 ["profile changed after POST prevents wrong readback",async()=>{const f=fixture({addHook:change=>change()});return (await f.run()).status==="scope_changed"&&f.calls.join(",")==="claim,dump,arm,add";}],
 ["finish lost response not confirmed",async()=>{const f=fixture({queueHook:a=>{if(a.action==="finish")throw Error("timeout");}});return (await f.run()).status==="uncertain"&&f.payloads.length===1;}]
 ];
 for(const [name,fn] of cases)await check(name,fn);
}
test('isolated CUB delivery',async t=>{await runTests(core,async(name,fn)=>{await t.test(name,async()=>assert.equal(await fn(),true));});});

test('mirrored Lampa series sanitizer and positive readback never duplicate an existing card',async()=>{
 const tv={id:100,source:"tmdb",name:"Сериал",original_name:"Series",first_air_date:"2021-01-01"};
 const native={...tv,title:tv.name,original_title:tv.original_name,release_date:tv.first_air_date};
 assert.deepEqual(core.sanitize(native,"tmdb:tv:100"),tv);
 assert.equal(core.sanitize({...native,original_title:"Unrelated"},"tmdb:tv:100"),null);
 const owner="11111111-1111-1111-1111-111111111111",worker="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
 const binding={owner,target:"binding1",cubAccount:"account1",cubProfile:"profile1"};
 const calls=[];
 const r=await core.deliver({enabled:true,capabilityVerified:true,legacyHistoryVerified:true,group:"history",card:tv,media:"tmdb:tv:100",worker,binding,context:()=>({...binding,sessionEpoch:"epoch1"}),
 queue:async a=>{calls.push(a.action);return {status:a.action==="claim"?"leased":"confirmed",fence:1};},
 cub:{dump:async()=>({version:10,bookmarks:[{type:"history",card_id:100,data:native}]}),add:async()=>{throw Error("must not POST");}}});
 assert.equal(r.status,"confirmed");assert.equal(r.posted,false);assert.deepEqual(calls,["claim","observe"]);
});
