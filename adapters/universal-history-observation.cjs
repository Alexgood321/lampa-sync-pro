'use strict';
function createHistoryObservation(){
  const id=v=>typeof v==="string"&&/^[1-9]\d{0,11}$/.test(v);
  const number=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
  function row(r){
    if(!r||!id(r.sourceId)||typeof r.rowId!=="string"||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(r.rowId)||
       typeof r.title!=="string"||!r.title||r.title.length>200||typeof r.year!=="string"||!(r.year===""||/^(19|20)\d{2}$/.test(r.year))||
       !["","movie","tv"].includes(r.kind)||typeof r.voice!=="string"||r.voice.length>100||typeof r.dateLabel!=="string"||r.dateLabel.length>100||
       typeof r.watchedMarker!=="boolean"||(r.sourceDateMs!==null&&!number(r.sourceDateMs,1,Number.MAX_SAFE_INTEGER)))throw Error("history_row_invalid");
    if((r.season===null)!==(r.episode===null)||(r.season!==null&&(r.kind!=="tv"||!number(r.season,0,999)||!number(r.episode,1,9999))))throw Error("history_episode_invalid");
    return {rowId:r.rowId,sourceId:r.sourceId,title:r.title,year:r.year,kind:r.kind,season:r.season,episode:r.episode,voice:r.voice,dateLabel:r.dateLabel,watchedMarker:r.watchedMarker,sourceDateMs:r.sourceDateMs};
  }
  function validate(d){
    if(!d||d.v!==1||!Array.isArray(d.binding)||d.binding.length!==5||typeof d.enabled!=="boolean"||
       !number(d.revision,0,Number.MAX_SAFE_INTEGER)||!number(d.scannedAt,0,Number.MAX_SAFE_INTEGER)||
       !Array.isArray(d.seen)||d.seen.length>20000||!Array.isArray(d.rows)||d.rows.length>3000||
       !Array.isArray(d.pending)||d.pending.length>20000||!Array.isArray(d.changes)||d.changes.length>3000)throw Error("history_journal_invalid");
    if(d.quarantinedRows!==undefined&&(!Array.isArray(d.quarantinedRows)||d.quarantinedRows.length>20000||new Set(d.quarantinedRows).size!==d.quarantinedRows.length||d.quarantinedRows.some(x=>typeof x!=='string'||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(x))))throw Error('history_journal_invalid');
    const seen=new Set(),pending=new Set(),rows=new Set();
    d.seen.forEach(v=>{if(!id(v)||seen.has(v))throw Error("history_journal_invalid");seen.add(v);});
    d.rows.forEach(v=>{const r=row(v);if(rows.has(r.rowId)||!seen.has(r.sourceId))throw Error("history_journal_invalid");rows.add(r.rowId);});
    d.pending.forEach(v=>{const r=row(v);if(!seen.has(r.sourceId)||pending.has(r.sourceId)||!number(v.previousScanMs,1,Number.MAX_SAFE_INTEGER))throw Error("history_journal_invalid");pending.add(r.sourceId);});
    d.changes.forEach(row);
    return d;
  }
  function snapshotPayload(snap){
    if(!snap||snap.snapshotProof!==2||!Array.isArray(snap.items)||!Array.isArray(snap.quarantine)||!snap.diagnostics||
       snap.diagnostics.acceptedRows!==snap.items.length||snap.diagnostics.skippedRows!==snap.quarantine.length||
       snap.diagnostics.rawRows!==snap.items.length+snap.quarantine.length||!number(snap.diagnostics.rawRows,1,3000))throw Error("history_proof_invalid");
    const keys=new Set(),rows=snap.items.map(v=>{
      const r=row(v);if(keys.has(r.rowId))throw Error("history_proof_invalid");keys.add(r.rowId);
      return {row_id:r.rowId,source_id:r.sourceId,quarantined:false,kind:r.kind,season:r.season,episode:r.episode,watched_marker:r.watchedMarker,date_label:r.dateLabel,source_date_ms:r.sourceDateMs};
    });
    const reasons={};
    for(const q of snap.quarantine){
      if(!q||typeof q.rowId!=="string"||!/^videosave[a-zA-Z0-9_-]{1,80}$/.test(q.rowId)||keys.has(q.rowId)||
         !["missing_title","missing_link","invalid_url"].includes(q.reason)||(q.sourceId!==null&&(!id(q.sourceId)||q.reason!=="missing_title")))throw Error("history_proof_invalid");
      keys.add(q.rowId);reasons[q.reason]=(reasons[q.reason]||0)+1;
      rows.push({row_id:q.rowId,source_id:q.sourceId,quarantined:true,reason:q.reason});
    }
    for(const k of ["missing_title","missing_link","invalid_url"])if((reasons[k]||0)!==((snap.diagnostics.reasons||{})[k]||0))throw Error("history_proof_invalid");
    return {proof:2,raw_rows:rows.length,rows};
  }
  function advance(d,snap,now){
    validate(d);
    if(!snap||snap.mode!=="continue_observation"||snap.fullHistory!==false||snap.authenticated!==true||
       !Array.isArray(snap.items)||snap.items.length<1||snap.items.length>3000||!number(now,1,Number.MAX_SAFE_INTEGER)||now<d.scannedAt)throw Error("history_snapshot_rejected");
    const current=snap.items.map(row),rowIds=new Set(),seen=new Set(d.seen),prior=new Map(d.rows.map(x=>[x.rowId,x])),pending=new Map(d.pending.map(x=>[x.sourceId,x])),changes=[],newItems=new Map();
    const q=snap.snapshotProof===2?snapshotPayload(snap).rows.filter(r=>r.quarantined):[];
    const priorQ=new Set(Array.isArray(d.quarantinedRows)?d.quarantinedRows:[]);
    for(const r of q){if(r.source_id)seen.add(r.source_id);priorQ.add(r.row_id);}
    if(priorQ.size>20000)throw Error("history_journal_limit");
    for(const r of current){
      if(rowIds.has(r.rowId))throw Error("history_duplicate_row");rowIds.add(r.rowId);
      const old=prior.get(r.rowId);
      if(old&&old.sourceId!==r.sourceId)throw Error("history_row_conflict");
      if(d.revision>0&&(!old||old.season!==r.season||old.episode!==r.episode||old.watchedMarker!==r.watchedMarker||old.sourceDateMs!==r.sourceDateMs))changes.push(r);
      if(d.revision>0&&!seen.has(r.sourceId)&&!priorQ.has(r.rowId)){
        const v=newItems.get(r.sourceId);
        if(!v||(r.sourceDateMs||0)>(v.sourceDateMs||0))newItems.set(r.sourceId,r);
      }
    }
    // A broad change is not a license to import the old library.
    if(newItems.size>20&&snap.snapshotProof!==2)throw Error("history_delta_limit");
    for(const r of current)seen.add(r.sourceId);
    for(const [sid,r] of newItems)pending.set(sid,{...r,previousScanMs:d.scannedAt});
    if(seen.size>20000||pending.size>20000)throw Error("history_journal_limit");
    return validate({...d,revision:d.revision+1,scannedAt:now,seen:[...seen].sort(),rows:current,pending:[...pending.values()],changes,quarantinedRows:[...priorQ].sort()});
  }
  function canAuto(r,now){return !!r&&number(r.sourceDateMs,1,Number.MAX_SAFE_INTEGER)&&number(r.previousScanMs,1,Number.MAX_SAFE_INTEGER)&&r.sourceDateMs>r.previousScanMs&&r.sourceDateMs<=now+120000&&r.sourceDateMs>=now-2592000000;}
  return Object.freeze({advance,validate,canAuto,snapshotPayload});
}
module.exports=createHistoryObservation();
