'use strict';
// Pure planner only. No storage, network, credentials or runtime hooks.
function createCore(){
  "use strict";
  const kinds = new Set(["favorite","history","episode","progress","completion","collection","deletion"]);
  const directions = new Set(["off","push","pull","both"]);
  const id = v => typeof v==="string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
  const object = v => v!==null && typeof v==="object" && !Array.isArray(v);
  const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
  const media = v => typeof v==="string" && /^tmdb:(movie|tv):[1-9]\d{0,14}$/.test(v);
  const positive = n => Number.isSafeInteger(n) && n>0;
  function account(a){return object(a)&&id(a.service)&&id(a.account)&&id(a.profile)&&id(a.owner);}
  function scope(a){if(!account(a))throw Error("invalid_scope");return JSON.stringify([a.owner,a.service,a.account,a.profile]);}
  function allowed(route,cap,kind,way){
    if(!kinds.has(kind)||!object(route)||!own(route,kind)||!directions.has(route[kind])||!object(cap))return false;
    if(way!=="push"&&way!=="pull")return false;
    const mode=route[kind];
    const read=way==="push"?"sourceRead":"targetRead",write=way==="push"?"targetWrite":"sourceWrite";
    return (mode===way||mode==="both")&&own(cap,read)&&own(cap,write)&&Array.isArray(cap[read])&&Array.isArray(cap[write])&&cap[read].includes(kind)&&cap[write].includes(kind);
  }
  function validMembership(x){
    return object(x)&&id(x.sourceId)&&id(x.generation)&&["book","wath","history","like"].includes(x.group);
  }
  function validateItem(x){
    return validMembership(x)&&media(x.mediaKey)&&["verified_external_id","manual_confirmed"].includes(x.mappingEvidence);
  }
  function pendingItem(x){
    return validMembership(x)&&x.mediaKey===null&&x.mappingEvidence==="pending";
  }
  function safeItem(x){
    return {sourceId:x.sourceId,mediaKey:x.mediaKey,mappingEvidence:x.mappingEvidence,group:x.group,generation:x.generation};
  }
  function itemKey(x){return JSON.stringify([x.group,x.sourceId]);}
  function snapshot(s){
    if(!object(s)||!account(s.account)||!positive(s.revision)||s.complete!==true||s.authenticated!==true||!Array.isArray(s.items)||s.items.length>20000)throw Error("incomplete_snapshot");
    const rows=new Map();
    for(const x of s.items){
      if(!validateItem(x)&&!pendingItem(x))throw Error("unverified_item");
      const k=itemKey(x);if(rows.has(k))throw Error("duplicate_source_item");
      rows.set(k,safeItem(x));
    }
    return rows;
  }
  function detect(previous,current){
    const now=snapshot(current);
    if(previous===null)return {baseline:true,additions:[],pendingMapping:[],conflicts:[]};
    const old=snapshot(previous);
    if(scope(previous.account)!==scope(current.account))throw Error("scope_changed");
    if(current.revision<=previous.revision)throw Error("stale_snapshot");
    const additions=[],pendingMapping=[],conflicts=[];
    for(const [k,x] of now){
      const p=old.get(k);
      if(p&&validateItem(p)&&p.mediaKey!==x.mediaKey){
        conflicts.push({previous:p,current:x,reason:"mapping_changed"});continue;
      }
      // A mapping resolution alone is not a new membership event. A durable
      // pending observation (if any) must be resolved separately by the caller.
      if(p&&p.generation===x.generation)continue;
      if(pendingItem(x))pendingMapping.push(x);
      else additions.push(x);
    }
    return {baseline:false,additions,pendingMapping,conflicts};
  }
  function planBookmark({source,target,item,route,cap,visited,receipt,readback,targetLedger}){
    if(!account(source)||!account(target)||source.owner!==target.owner||scope(source)===scope(target))return {status:"blocked",reason:"scope"};
    if(!validateItem(item))return {status:"blocked",reason:"mapping"};
    if(target.service!=="cub")return {status:"blocked",reason:"target_adapter_not_implemented"};
    const kind=item.group==="history"?"history":"favorite";
    if(!allowed(route,cap,kind,"push"))return {status:"blocked",reason:"capability"};
    if(!Array.isArray(visited)||visited.length>16||visited.some(v=>typeof v!=="string"))return {status:"blocked",reason:"provenance"};
    if(visited.includes(scope(target)))return {status:"blocked",reason:"cycle"};
    const key=JSON.stringify([scope(source),scope(target),item.group,item.sourceId,item.generation,item.mediaKey]);
    const deliveryKey=JSON.stringify([scope(target),item.group,item.mediaKey]);
    // A destination-wide ledger is required even if this source never sent
    // the item. This prevents a second source from resurrecting CUB deletions.
    if(!object(targetLedger)||targetLedger.deliveryKey!==deliveryKey||!["clear","suppressed","uncertain"].includes(targetLedger.state))return {status:"blocked",reason:"target_ledger_required"};
    if(targetLedger.state==="suppressed")return {status:"skip",reason:"target_suppressed",key,deliveryKey};
    if(targetLedger.state==="uncertain")return {status:"hold",reason:"target_uncertain",key,deliveryKey};
    if(receipt&&receipt.key!==key)return {status:"blocked",reason:"receipt_scope"};
    if(receipt&&["confirmed","suppressed"].includes(receipt.state))return {status:"skip",reason:"already_handled",key,deliveryKey};
    if(!object(readback)||readback.fresh!==true||readback.targetScope!==scope(target)||readback.mediaKey!==item.mediaKey||readback.group!==item.group||!["present","absent","conflict","unknown"].includes(readback.state))return {status:"blocked",reason:"readback_required"};
    if(readback.state==="present")return {status:"observed",key,deliveryKey};
    if(readback.state!=="absent")return {status:"blocked",reason:"ambiguous_target"};
    if(receipt&&receipt.state==="attempted")return {status:"hold",reason:"ambiguous_attempt",key,deliveryKey};
    if(receipt&&receipt.state!=="pending")return {status:"blocked",reason:"receipt_state"};
    return {status:"intent",key,deliveryKey,kind,group:item.group,mediaKey:item.mediaKey,sourceScope:scope(source),targetScope:scope(target),visited:[...visited,scope(source),scope(target)]};
  }
  return Object.freeze({scope,allowed,detect,planBookmark});
}
module.exports = createCore();
