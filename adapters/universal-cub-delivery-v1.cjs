'use strict';
const {targetReadback,normalizeCardShape}=require('./universal-read-v1.cjs');
function createExecutor(readback,normalize){
 "use strict";
 const bounded=(v,max=128)=>typeof v==="string"&&v.length>0&&v.length<=max&&/^[A-Za-z0-9_.:-]+$/.test(v);
 const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
 const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
 const text=(x,max)=>typeof x==="string"&&x.trim().length>0&&x.length<=max;
 function sanitize(card,media){
   const m=typeof media==="string"&&media.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
   if(!m||!obj(card)||card.source!=="tmdb"||String(card.id)!==m[2])return null;
   const shape=normalize(card);
   if(shape.conflict||shape.kind!==m[1])return null;
   card=shape.card;
   const tv=m[1]==="tv",primary=tv?"name":"title",original=tv?"original_name":"original_title",date=tv?"first_air_date":"release_date";
   if(!text(card[primary],250)||!text(card[original],250)||!text(card[date],10)||!/^\d{4}-\d{2}-\d{2}$/.test(card[date])||
       (tv?card.original_title:card.original_name))return null;
   const out={id:Number(m[2]),source:"tmdb",[primary]:card[primary],[original]:card[original],[date]:card[date]};
   for(const k of ["poster_path","backdrop_path"]){if(typeof card[k]==="string"&&/^\/[A-Za-z0-9_.-]{1,200}$/.test(card[k]))out[k]=card[k];}
   return out;
 }
 async function deliver({queue,cub,context,binding,card,media,group="book",worker,enabled=false,capabilityVerified=false,legacyHistoryVerified=false,legacyBookVerified=false}){
   // Isolated pilot only. Actual caller must prove binding/mapping and validate
   // the capabilities on this profile. No automatic history or reverse writer.
   if(enabled!==true||capabilityVerified!==true||(group!=="book"&&!(group==="history"&&legacyHistoryVerified===true)))return {status:"disabled",posted:false};
   if(!obj(binding)||!uuid(binding.owner)||!bounded(binding.target)||!bounded(binding.cubAccount)||!bounded(binding.cubProfile)||!uuid(worker)||
      typeof queue!=="function"||!obj(cub)||typeof cub.dump!=="function"||typeof cub.add!=="function"||typeof context!=="function")
     return {status:"invalid_binding",posted:false};
   const safe=sanitize(card,media);if(!safe)return {status:"invalid_card",posted:false};
   function ctx(){try{return context();}catch(_){return null;}}
   const initial=ctx();
   if(!initial||initial.owner!==binding.owner||initial.target!==binding.target||initial.cubAccount!==binding.cubAccount||
       initial.cubProfile!==binding.cubProfile||!text(initial.sessionEpoch,256))return {status:"scope_changed",posted:false};
   function same(){const c=ctx();return !!c&&["owner","target","cubAccount","cubProfile","sessionEpoch"].every(k=>c[k]===initial[k]);}
   let fence=null,posted=false;
   const result=status=>({status,posted});
   async function step(action,extra={}){
     if(!same())throw Error("scope_changed");
     const r=await queue({action,target:binding.target,group,media,worker,fence,...extra});
     if(!same())throw Error("scope_changed");
     if(!obj(r)||typeof r.status!=="string")throw Error("queue_unknown");
     return r;
   }
   async function observe(){
     if(!same())throw Error("scope_changed");
     let raw;try{raw=await cub.dump();}catch(e){if(!same())throw Error("scope_changed");return {state:"unknown",reason:e&&e.message==="cub_read_timeout"?"readback_timeout":"readback_dump_failed"};}
     if(!same())throw Error("scope_changed");
     return readback(raw,media,group,safe,legacyBookVerified?{legacyBook:true}:undefined);
   }
   function validRevision(v){return Number.isSafeInteger(v)&&v>=0;}
   try{
     const claim=await step("claim");
     if(claim.status!=="leased")return result(claim.status);
     if(!Number.isSafeInteger(claim.fence)||claim.fence<1)return result("queue_unknown");
     fence=claim.fence;
     const before=await observe();
     if(!["present","absent"].includes(before.state)||!validRevision(before.version)){
       const reason=before.state==="conflict"?(group==="history"||legacyBookVerified?before.detail||before.reason||"readback_conflict":"readback_conflict"):before.reason||
         (["present","absent"].includes(before.state)?"readback_revision_invalid":"readback_unknown");
       let deferred=false;
       if(group==="history"){
         try{const r=await step("defer",{observation:reason});deferred=r.status==="deferred";}catch(_){if(!same())throw Error("scope_changed");}
       }
       return {...result("readback_blocked"),reason,deferred};
     }
     if(before.state==="present"){
       const receipt=await step("observe",{revision:before.version,observation:"present"});
       return result(receipt.status==="confirmed"&&receipt.fence===fence?"confirmed":"unconfirmed");
     }
     const armed=await step("arm",{revision:before.version,observation:"absent"});
     if(armed.status!=="attempted"||armed.fence!==fence)return result("arm_unconfirmed");
     // Durable attempt must have committed before the only permitted POST.
     // Even if it times out, never send a second POST in this operation.
     if(!same())return result("scope_changed");
     posted=true;
     try{await cub.add({type:group,data:JSON.stringify(safe),card_id:safe.id,id:0});}catch(_){/* read back even on timeout */}
     if(!same())return result("scope_changed");
     const after=await observe();
     const finalObservation=after.state==="present"&&validRevision(after.version)&&after.version>=before.version?"present":
       ["absent","conflict"].includes(after.state)?after.state:"unknown";
     const receipt=await step("finish",{revision:validRevision(after.version)?after.version:null,observation:finalObservation});
     return result(finalObservation==="present"&&receipt.status==="confirmed"&&receipt.fence===fence?"confirmed":"uncertain");
   }catch(e){return result(e&&e.message==="scope_changed"?"scope_changed":posted?"uncertain":"unconfirmed");}
 }
 return Object.freeze({deliver,sanitize});
}
module.exports=createExecutor(targetReadback,normalizeCardShape);
