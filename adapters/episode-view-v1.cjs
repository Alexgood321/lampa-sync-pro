function createEpisodeViewV1(){
  function integer(v){return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;}
  function validKey(k,e){
    return /^(tmdb:(tv|movie):[1-9]\d{0,11}|imdb:tt\d{1,12}|kinopoisk:[1-9]\d{0,11})$/.test(k||'')&&
      /^(movie|s(?:0|[1-9]\d{0,2}):e[1-9]\d{0,3})$/.test(e||'')&&
      !(k.indexOf('tmdb:movie:')===0&&e!=='movie')&&!(k.indexOf('tmdb:tv:')===0&&e==='movie');
  }
  function fold(saved,events){
    var r=saved;
    for(var i=0;i<events.length;i++){
      var e=events[i],k=e.kind;
      if(k==='marked_unwatched'||k==='deleted')r={state:'reset',basis:'none',pending:true};
      else if(k==='marked_complete'||k==='completed'){
        var basis=k==='completed'?'playback':e.completion_basis==='inferred'?'inferred':'manual';
        if(r&&r.state==='completed'&&(r.basis==='manual'||basis==='inferred'&&r.basis!=='inferred'))basis=r.basis;
        r={state:'completed',basis:basis,pending:true};
      }else if(['started','progress','paused','stopped'].includes(k)){
        if(!r||r.state!=='completed')r={state:'in_progress',basis:'none',pending:true};
      }
    }
    return r;
  }
  function view(record,rows,sourceKey){
    var state=record&&record.state;
    var status=state==='completed'?(record.basis==='inferred'?'inferred':'done'):state==='in_progress'?'started':state==='reset'?'none':'unknown';
    var best=null,duplicate=false;
    // Positions are source-specific. Never take the maximum percentage or invent
    // a position for a manual/assumed completion. Display only a checked row.
    if(status==='started'&&!(record&&record.pending)){
      for(var i=0;i<rows.length;i++){
        var row=rows[i];
        if(!row||row.deleted||typeof row.source_key!=='string'||!row.source_key||
          (sourceKey&&row.source_key!==sourceKey)||!integer(row.position_seconds)||!integer(row.duration_seconds)||
          row.duration_seconds<=0||row.position_seconds>row.duration_seconds+30||
          !integer(row.updated_revision)||!['torrent','lampac','hdrezka','kinopub'].includes(row.source_kind))continue;
        if(!best||row.updated_revision>best.updated_revision){best=row;duplicate=false;}
        else if(row.updated_revision===best.updated_revision&&row.source_key!==best.source_key)duplicate=true;
      }
    }
    if(duplicate)best=null;
    return {status:status,state:state||'unknown',basis:record&&record.basis||'none',
      known:!!record,pending:!!(record&&record.pending),
      position_seconds:best?Math.min(best.position_seconds,best.duration_seconds):null,
      duration_seconds:best?best.duration_seconds:null,
      percent:status==='done'||status==='inferred'?100:best?Math.min(100,100*best.position_seconds/best.duration_seconds):null,
      source_kind:best?best.source_kind:null,source_key:best?best.source_key:null};
  }
  return Object.freeze({validKey:validKey,fold:fold,view:view});
}
module.exports=createEpisodeViewV1();
