'use strict';
function createScanner(){
 "use strict";
 const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
 const id=x=>typeof x==="string"&&/^[1-9]\d{0,11}$/.test(x);
 const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=20000;
 const fail=s=>{throw Error(s);};
 async function scan({context,index,page,collections,maxRequests=80,maxPages=20}){
   if(typeof context!=="function"||typeof index!=="function"||typeof page!=="function"||!Array.isArray(collections)||!collections.length||collections.length>10||new Set(collections).size!==collections.length||collections.some(x=>!id(x))||!Number.isInteger(maxRequests)||maxRequests<1||maxRequests>100||!Number.isInteger(maxPages)||maxPages<1||maxPages>30)fail("scan_options");
   const initial=context();
   if(!obj(initial)||typeof initial.scope!=="string"||!initial.scope||typeof initial.session!=="string"||!initial.session||initial.accountVerified!==true)fail("account_unverified");
   let requests=0;
   function check(){const c=context();if(!obj(c)||c.scope!==initial.scope||c.session!==initial.session||c.accountVerified!==true)fail("scope_changed");}
   async function read(fn,...args){check();if(++requests>maxRequests)fail("request_budget");let r;try{r=await fn(...args);}catch(_){fail("request_failed");}check();return r;}
   function normIndex(r){
     if(!obj(r)||r.authenticated!==true||r.complete!==true||!Array.isArray(r.collections)||r.collections.length>100)fail("index_unverified");
     const seen=new Set(),out=[];
     for(const c of r.collections){if(!obj(c)||!id(c.id)||!count(c.count)||seen.has(c.id))fail("index_invalid");seen.add(c.id);out.push({id:c.id,count:c.count});}
     return out.sort((a,b)=>a.id.localeCompare(b.id));
   }
   function normPage(r,c,p){
     if(!obj(r)||r.authenticated!==true||r.complete!==true||r.collectionId!==c.id||r.page!==p||r.expectedCount!==c.count||typeof r.next!=="boolean"||!Array.isArray(r.rows)||!count(r.rawCount)||r.rawCount!==r.rows.length)fail("page_unverified");
     const out=[];
     for(const x of r.rows){
       if(!obj(x)||!id(x.sourceId)||x.identityVerified!==true)fail("identity_unverified");
       out.push(x.sourceId);
     }
     return {ids:out,next:r.next};
   }
   async function pass(){
     const before=normIndex(await read(index)),all=[];
     for(const cid of collections){
       const c=before.find(x=>x.id===cid);if(!c)fail("collection_missing");
       const seen=new Set();let done=false;
       for(let p=1;p<=maxPages;p++){
         const r=normPage(await read(page,cid,p),c,p);
         if(!r.ids.length&&r.next)fail("empty_intermediate_page");
         for(const v of r.ids){if(seen.has(v))fail("duplicate_page_row");seen.add(v);}
         if(seen.size>c.count)fail("count_mismatch");
         if(!r.next){if(seen.size!==c.count)fail("count_mismatch");done=true;break;}
         if(seen.size===c.count)fail("unexpected_next");
       }
       if(!done)fail("page_limit");
       all.push({collectionId:cid,ids:[...seen].sort()});
     }
     const after=normIndex(await read(index));
     if(JSON.stringify(before)!==JSON.stringify(after))fail("index_changed");
     return all.sort((a,b)=>a.collectionId.localeCompare(b.collectionId));
   }
   const first=await pass(),second=await pass();
   if(JSON.stringify(first)!==JSON.stringify(second))fail("snapshot_changed");
   check();
   // Stronger than one page, still not an atomic server snapshot. Binding and
   // identityVerified must be supplied by an independently verified adapter.
   return {complete:true,authenticated:true,scope:initial.scope,collections:second,requests};
 }
 return Object.freeze({scan});
}
module.exports=createScanner();
