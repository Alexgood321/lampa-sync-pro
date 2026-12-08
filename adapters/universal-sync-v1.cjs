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
  function validateItem(x){
    if(!object(x)||!id(x.sourceId)||!media(x.mediaKey)||!["verified_external_id","manual_confirmed"].includes(x.mappingEvidence)||!id(x.group)||!id(x.generation))return false;
    return ["book","wath","history","like"].includes(x.group);
  }
  function itemKey(x){return JSON.stringify([x.group,x.sourceId]);}
  function snapshot(s){
    if(!object(s)||!account(s.account)||!positive(s.revision)||s.complete!==true||s.authenticated!==true||!Array.isArray(s.items)||s.items.length>20000)throw Error("incomplete_snapshot");
    const rows=new Map();
    for(const x of s.items){
      if(!validateItem(x))throw Error("unverified_item");
      const k=itemKey(x);if(rows.has(k))throw Error("duplicate_source_item");
      rows.set(k,x);
    }
    return rows;
  }
  function detect(previous,current){
    const now=snapshot(current);
    if(previous===null)return {baseline:true,additions:[]};
    const old=snapshot(previous);
    if(scope(previous.account)!==scope(current.account))throw Error("scope_changed");
    if(current.revision<=previous.revision)throw Error("stale_snapshot");
    const additions=[];
    for(const [k,x] of now){
      const p=old.get(k);
      if(p&&p.mediaKey!==x.mediaKey)throw Error("mapping_changed");
      if(!p||p.generation!==x.generation)additions.push({...x});
    }
    return {baseline:false,additions};
  }
  function planBookmark({source,target,item,route,cap,visited,receipt,readback}){
    if(!account(source)||!account(target)||source.owner!==target.owner||scope(source)===scope(target))return {status:"blocked",reason:"scope"};
    if(!validateItem(item))return {status:"blocked",reason:"mapping"};
    if(target.service!=="cub")return {status:"blocked",reason:"target_adapter_not_implemented"};
    const kind=item.group==="history"?"history":"favorite";
    if(!allowed(route,cap,kind,"push"))return {status:"blocked",reason:"capability"};
    if(!Array.isArray(visited)||visited.length>16||visited.some(v=>typeof v!=="string"))return {status:"blocked",reason:"provenance"};
    if(visited.includes(scope(target)))return {status:"blocked",reason:"cycle"};
    const key=JSON.stringify([scope(source),scope(target),item.group,item.sourceId,item.generation,item.mediaKey]);
    const deliveryKey=JSON.stringify([scope(target),item.group,item.mediaKey]);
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
