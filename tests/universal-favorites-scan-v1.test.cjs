'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const core=require('../adapters/universal-favorites-scan-v1.cjs');
async function runCases(core,check){
 const ctx=()=>({scope:"hd1",session:"s1",accountVerified:true}), idx={authenticated:true,complete:true,collections:[{id:"1",count:3},{id:"2",count:0}]};
 const rows=ids=>ids.map(sourceId=>({sourceId,identityVerified:true}));
 const pg=(c,p,ids,next,count)=>({authenticated:true,complete:true,collectionId:c,page:p,expectedCount:count,next,rawCount:ids.length,rows:rows(ids)});
 const defaultPage=async(c,p)=>c==="2"?pg(c,p,[],false,0):p===1?pg(c,p,["10","11"],true,3):pg(c,p,["12"],false,3);
 const f=(opts={})=>core.scan({context:ctx,index:async()=>idx,page:defaultPage,collections:["1"],...opts});
 const throws=async(fn,msg)=>{try{await fn();return false;}catch(e){return e.message===msg;}};
 const cases=[
 ["two full passes with exact totals",async()=>{const r=await f();return r.requests===8&&r.collections[0].ids.join(",")==="10,11,12";}],
 ["explicit empty category",async()=>{const r=await f({collections:["2"]});return r.collections[0].ids.length===0;}],
 ["same content in separate collections",async()=>{const r=await f({collections:["1","2"]});return r.collections.length===2;}],
 ["unverified account",()=>throws(()=>f({context:()=>({...ctx(),accountVerified:false})}),"account_unverified")],
 ["account change",()=>{let n=0;return throws(()=>f({context:()=>({...ctx(),session:++n>3?"s2":"s1"})}),"scope_changed");}],
 ["index unauthorized",()=>throws(()=>f({index:async()=>({...idx,authenticated:false})}),"index_unverified")],
 ["missing collection",()=>throws(()=>f({collections:["3"]}),"collection_missing")],
 ["duplicate category",()=>throws(()=>f({index:async()=>({...idx,collections:[idx.collections[0],idx.collections[0]]})}),"index_invalid")],
 ["network failure",()=>throws(()=>f({page:async()=>{throw Error("network");}}),"request_failed")],
 ["raw parse skip",()=>throws(()=>f({page:async()=>({...pg("1",1,["10"],false,3),rawCount:2})}),"page_unverified")],
 ["unverified provider identity",()=>throws(()=>f({page:async()=>({...pg("1",1,["10"],false,3),rows:[{sourceId:"10",identityVerified:false}]})}),"identity_unverified")],
 ["wrong page",()=>throws(()=>f({page:async()=>pg("1",2,["10"],false,3)}),"page_unverified")],
 ["truncated page",()=>throws(()=>f({page:async()=>pg("1",1,["10"],false,3)}),"count_mismatch")],
 ["duplicate across pages",()=>throws(()=>f({page:async(c,p)=>p===1?pg(c,p,["10","11"],true,3):pg(c,p,["11"],false,3)}),"duplicate_page_row")],
 ["empty intermediate page",()=>throws(()=>f({page:async()=>pg("1",1,[],true,3)}),"empty_intermediate_page")],
 ["next beyond count",()=>throws(()=>f({page:async()=>pg("1",1,["10","11","12"],true,3)}),"unexpected_next")],
 ["page bound",()=>throws(()=>f({maxPages:1}),"page_limit")],
 ["request budget",()=>throws(()=>f({maxRequests:2}),"request_budget")],
 ["index changed during pass",()=>{let i=0;return throws(()=>f({index:async()=>++i===1?idx:{...idx,collections:[{id:"1",count:4},{id:"2",count:0}]}}),"index_changed");}],
 ["equal counts but replaced card between passes",()=>{let i=0;return throws(()=>f({page:async(c,p)=>{i++;return p===2&&i===4?pg(c,p,["13"],false,3):defaultPage(c,p);}}),"snapshot_changed");}],
 ["order changes without membership change",async()=>{let i=0;const r=await f({page:async(c,p)=>{i++;return i===3?pg(c,p,["11","10"],true,3):defaultPage(c,p);}});return r.complete;}]
 ];for(const [name,fn] of cases)await check(name,fn);
}
test('complete favorites scans',async t=>{await runCases(core,async(name,fn)=>{await t.test(name,async()=>assert.equal(await fn(),true));});});
