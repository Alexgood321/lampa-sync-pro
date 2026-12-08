'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../adapters/universal-sync-v1.cjs');
function runCases(core,check){
 const a={owner:"user1",service:"hdrezka",account:"hd1",profile:"main"},b={owner:"user1",service:"cub",account:"cub1",profile:"p1"};
 const x={sourceId:"123",mediaKey:"tmdb:movie:100",mappingEvidence:"manual_confirmed",group:"book",generation:"g1"};
 const s=(revision,items,extra={})=>({account:a,revision,items,complete:true,authenticated:true,...extra});
 const route={favorite:"push",history:"push"},cap={sourceRead:["favorite","history"],targetWrite:["favorite","history"]};
 const rb={fresh:true,targetScope:core.scope(b),mediaKey:x.mediaKey,group:x.group,state:"absent"};
 const ledger=(item=x,target=b,state="clear")=>({deliveryKey:JSON.stringify([core.scope(target),item.group,item.mediaKey]),state});
 const p={source:a,target:b,item:x,route,cap,visited:[],readback:rb,targetLedger:ledger()};
 const throws=(fn,reason)=>{try{fn();return false}catch(e){return e.message===reason}};
 const cases=[
 ["initial snapshot emits no imports",()=>core.detect(null,s(1,[x])).additions.length===0],
 ["new item only",()=>core.detect(s(1,[]),s(2,[x])).additions.length===1],
 ["unchanged item",()=>core.detect(s(1,[x]),s(2,[x])).additions.length===0],
 ["explicit new generation",()=>core.detect(s(1,[x]),s(2,[{...x,generation:"g2"}])).additions.length===1],
 ["removal produces no outbound deletion",()=>core.detect(s(1,[x]),s(2,[])).additions.length===0],
 ["incomplete snapshot",()=>throws(()=>core.detect(s(1,[x]),s(2,[],{complete:false})),"incomplete_snapshot")],
 ["unauthenticated snapshot",()=>throws(()=>core.detect(null,s(1,[],{authenticated:false})),"incomplete_snapshot")],
 ["account switch",()=>throws(()=>core.detect(s(1,[]),s(2,[x],{account:{...a,account:"hd2"}})),"scope_changed")],
 ["stale snapshot",()=>throws(()=>core.detect(s(2,[]),s(1,[x])),"stale_snapshot")],
 ["duplicate source",()=>throws(()=>core.detect(null,s(1,[x,x])),"duplicate_source_item")],
 ["mapping change isolated",()=>{const r=core.detect(s(1,[x]),s(2,[{...x,mediaKey:"tmdb:tv:100"},{...x,sourceId:"456"}]));return r.conflicts.length===1&&r.additions.length===1;}],
 ["unverified mapping",()=>throws(()=>core.detect(null,s(1,[{...x,mappingEvidence:"title_only"}])),"unverified_item")],
 ["push allowed",()=>core.allowed(route,cap,"favorite","push")],
 ["reverse disabled",()=>!core.allowed(route,cap,"favorite","pull")],
 ["both requires read/write in direction",()=>!core.allowed({favorite:"both"},cap,"favorite","pull")],
 ["reverse capability supported by policy",()=>core.allowed({favorite:"both"},{targetRead:["favorite"],sourceWrite:["favorite"]},"favorite","pull")],
 ["no delete capability",()=>!core.allowed({deletion:"both"},cap,"deletion","push")],
 ["new intent",()=>core.planBookmark(p).status==="intent"],
 ["already present",()=>core.planBookmark({...p,readback:{...rb,state:"present"}}).status==="observed"],
 ["collision",()=>core.planBookmark({...p,readback:{...rb,state:"conflict"}}).status==="blocked"],
 ["missing fresh evidence",()=>core.planBookmark({...p,readback:{...rb,fresh:false}}).status==="blocked"],
 ["readback wrong profile",()=>core.planBookmark({...p,readback:{...rb,targetScope:"other"}}).status==="blocked"],
 ["confirmed not resurrected",()=>{const q=core.planBookmark(p);return core.planBookmark({...p,receipt:{key:q.key,state:"confirmed"}}).status==="skip"}],
 ["attempt unknown never blind retry",()=>{const q=core.planBookmark(p);return core.planBookmark({...p,receipt:{key:q.key,state:"attempted"}}).status==="hold"}],
 ["attempt accepted readback",()=>{const q=core.planBookmark(p);return core.planBookmark({...p,receipt:{key:q.key,state:"attempted"},readback:{...rb,state:"present"}}).status==="observed"}],
 ["cycle blocked",()=>core.planBookmark({...p,visited:[core.scope(b)]}).reason==="cycle"],
 ["owner isolation",()=>core.planBookmark({...p,target:{...b,owner:"user2"}}).reason==="scope"],
 ["same numeric movie/tv separated",()=>{const y={...x,mediaKey:"tmdb:tv:100"};return core.planBookmark(p).deliveryKey!==core.planBookmark({...p,item:y,readback:{...rb,mediaKey:y.mediaKey},targetLedger:ledger(y)}).deliveryKey}],
 ["cross-source same target lock",()=>core.planBookmark(p).deliveryKey===core.planBookmark({...p,source:{...a,service:"kinopub",account:"kp1"}}).deliveryKey],
 ["cross-source independent event identity",()=>core.planBookmark(p).key!==core.planBookmark({...p,source:{...a,service:"kinopub",account:"kp1"}}).key],
 ["history capability separate",()=>core.planBookmark({...p,item:{...x,group:"history"},route:{favorite:"push"},readback:{...rb,group:"history"}}).reason==="capability"],
 ["not a CUB write adapter",()=>core.planBookmark({...p,target:{...b,service:"kinopub"}}).reason==="target_adapter_not_implemented"],
 ["invalid group",()=>core.planBookmark({...p,item:{...x,group:"arbitrary"}}).reason==="mapping"],
 ["receipt scope mismatch",()=>core.planBookmark({...p,receipt:{key:"foreign",state:"confirmed"}}).reason==="receipt_scope"],
 ["unknown baseline does not replay",()=>{const y={...x,mediaKey:null,mappingEvidence:"pending"};return core.detect(s(1,[y]),s(2,[x])).additions.length===0;}],
 ["unknown addition isolated",()=>{const y={...x,sourceId:"456",mediaKey:null,mappingEvidence:"pending"};const r=core.detect(s(1,[]),s(2,[x,y]));return r.additions.length===1&&r.pendingMapping.length===1;}],
 ["unmapped intent blocked",()=>core.planBookmark({...p,item:{...x,mediaKey:null,mappingEvidence:"pending"}}).reason==="mapping"],
 ["snapshot strips unrelated fields",()=>!Object.hasOwn(core.detect(s(1,[]),s(2,[{...x,extra:"do not retain"}])).additions[0],"extra")],
 ["destination ledger required",()=>core.planBookmark({...p,targetLedger:null}).reason==="target_ledger_required"],
 ["destination ledger scope",()=>core.planBookmark({...p,targetLedger:{deliveryKey:"foreign",state:"clear"}}).reason==="target_ledger_required"],
 ["cross-source deletion suppression",()=>core.planBookmark({...p,source:{...a,service:"kinopub",account:"kp1"},targetLedger:ledger(x,b,"suppressed")}).reason==="target_suppressed"],
 ["destination uncertainty holds",()=>core.planBookmark({...p,targetLedger:ledger(x,b,"uncertain")}).status==="hold"],
 ["new source generation does not bypass target suppression",()=>core.planBookmark({...p,item:{...x,generation:"g2"},targetLedger:ledger(x,b,"suppressed")}).reason==="target_suppressed"]
 ];
 for(const [name,fn] of cases)check(name,fn);
}
runCases(core,(name,fn)=>test(name,()=>assert.equal(fn(),true)));
