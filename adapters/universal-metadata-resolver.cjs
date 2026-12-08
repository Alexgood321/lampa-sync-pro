'use strict';
function createMetadataResolver(){
  function norm(v){
    return typeof v==="string"?v.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[\s.,:;!?«»“”"'()\[\]{}\-_–—]+/g,""):"";
  }
  function integer(v){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;}
  function yearOf(c,kind){return String(kind==="movie"?c.release_date||"":c.first_air_date||"").slice(0,4);}
  function origOf(c,kind){return norm(kind==="movie"?c.original_title:c.original_name);}
  function localOf(c,kind){return norm(kind==="movie"?c.title:c.name);}
  function cardId(c){return c&&/^[1-9]\d{0,11}$/.test(String(c.id))?String(c.id):null;}
  async function resolve(item,detail,get,valid){
    if(!item||!detail||detail.identityVerified!==true||detail.sourceId!==item.sourceId||
        detail.imdbConflict!==false||detail.imdbId!==null||!["movie","tv"].includes(item.kind)||
        !/^(19|20)\d{2}$/.test(item.year)||!valid())return null;
    const original=norm(detail.originalTitle);
    const aliases=String(item.title||"").split(/\s*\/\s*/).map(s=>s.trim()).filter(Boolean);
    const localized=aliases.map(norm).filter(x=>x&&x!==original);
    if(!original||original.length<3||!aliases.length||aliases.length>4)return null;
    const queries=[detail.originalTitle.trim(),...aliases].filter((x,i,a)=>a.findIndex(y=>norm(y)===norm(x))===i);
    if(queries.length>4)return null;
    const hits=new Map();
    let originalHit=false,aliasHit=false;
    const kind=item.kind;
    for(const q of queries){
      let pages=null,total=null,received=0;
      const seen=new Set(),matched=new Set();
      for(let page=1;page<=(pages===null?1:pages);page++){
        if(!valid())return null;
        const r=await get("search/"+kind+"?query="+encodeURIComponent(q)+(kind==="movie"?"&year=":"&first_air_date_year=")+item.year+"&page="+page);
        if(!valid()||!r||!Array.isArray(r.results)||!integer(r.page)||r.page!==page||!integer(r.total_pages)||r.total_pages>3||
            !integer(r.total_results)||r.total_results>60||(r.total_results>0&&r.total_pages<1)||
            (pages!==null&&(pages!==r.total_pages||total!==r.total_results)))return null;
        pages=r.total_pages;total=r.total_results;
        for(const row of r.results){
          const id=cardId(row);
          if(!id||seen.has(id))return null;
          seen.add(id);received++;
          if((row.source&&row.source!=="tmdb")||(row.media_type&&row.media_type!==kind))continue;
          if(yearOf(row,kind)!==item.year||origOf(row,kind)!==original)continue;
          hits.set(id,row);matched.add(id);
        }
      }
      if(received!==total||matched.size>1)return null;
      if(norm(q)===original){if(matched.size!==1)return null;originalHit=true;}
      else if(matched.size===1)aliasHit=true;
    }
    if(hits.size!==1||!originalHit||!valid())return null;
    const [id,hit]=[...hits][0];
    const full=await get(kind+"/"+id+"?append_to_response=external_ids,credits,alternative_titles");
    if(!valid()||!full||cardId(full)!==id||yearOf(full,kind)!==item.year||origOf(full,kind)!==original||
        (full.source&&full.source!=="tmdb")||(full.media_type&&full.media_type!==kind))return null;
    // Search and details must agree on original title and year. The local
    // title is a separate check, not just another spelling of the original.
    const alt=full.alternative_titles;
    const names=[localOf(hit,kind),localOf(full,kind)];
    if(alt){
      const a=kind==="movie"?alt.titles:alt.results;
      if(Array.isArray(a))a.forEach(x=>{if(x&&x.iso_3166_1==="RU")names.push(norm(x.title));});
    }
    const localMatch=localized.some(x=>names.includes(x));
    const directors=Array.isArray(detail.directors)?detail.directors.map(norm).filter(Boolean):[];
    const crew=full.credits&&Array.isArray(full.credits.crew)?full.credits.crew.filter(x=>x&&x.job==="Director").flatMap(x=>[norm(x.name),norm(x.original_name)]).filter(Boolean):[];
    const directorMatch=directors.some(x=>crew.includes(x));
    const durationKnown=kind==="movie"&&integer(detail.runtime)&&detail.runtime>=20&&integer(full.runtime)&&full.runtime>=20;
    const runtimeMatch=durationKnown&&Math.abs(detail.runtime-full.runtime)<=2;
    // Reject contradictory independent metadata rather than falling back.
    if(directors.length&&crew.length&&!directorMatch)return null;
    if(durationKnown&&!runtimeMatch)return null;
    if(!(localMatch&&aliasHit)&&!(directorMatch&&runtimeMatch))return null;
    return {card:full,kind:kind,media:"tmdb:"+kind+":"+id,method:localMatch&&aliasHit?"original_local_year":"original_director_runtime"};
  }
  return Object.freeze({resolve});
}
module.exports=createMetadataResolver();
