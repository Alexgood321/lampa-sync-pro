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
  // A transliteration is not a contradiction. Compare only names in a
  // shared known script. Uncomparable names never count as positive evidence.
  function script(v){
    const latin=/[a-z\u00c0-\u024f]/i.test(v),cyr=/[\u0400-\u052f]/.test(v);
    return latin&&!cyr?"latin":cyr&&!latin?"cyrillic":"";
  }
  function enrichHistoryItem(item,detail){
    if(!item||!detail||detail.identityVerified!==true||detail.sourceId!==item.sourceId)return null;
    const k=["movie","tv"].includes(detail.kind)?detail.kind:"";
    const y=/^(18|19|20)\d{2}$/.test(detail.year||"")?detail.year:"";
    if(k&&item.kind&&k!==item.kind||y&&item.year&&y!==item.year)return null;
    return {...item,kind:item.kind||k,year:item.year||y};
  }
  async function resolve(item,detail,get,valid,report,allowAliasRecovery){
    function fail(code){if(typeof report==="function")report(code);return null;}
    if(!valid())return fail("scope_changed");
    if(!item||!detail||detail.identityVerified!==true||detail.sourceId!==item.sourceId)return fail("source_identity_missing");
    if(detail.imdbConflict!==false)return fail("imdb_conflict");
    if(detail.imdbId!==null)return fail("external_id_not_verified");
    if(!["movie","tv"].includes(item.kind)||!/^(18|19|20)\d{2}$/.test(item.year))return fail("source_type_year_missing");
    const original=norm(detail.originalTitle);
    const aliases=String(item.title||"").split(/\s*\/\s*/).map(s=>s.trim()).filter(Boolean);
    const localized=aliases.map(norm).filter(x=>x&&x!==original);
    if(!original||original.length<3||!aliases.length||aliases.length>4)return fail('source_title_missing');
    const queries=[detail.originalTitle.trim(),...aliases].filter((x,i,a)=>a.findIndex(y=>norm(y)===norm(x))===i);
    if(queries.length>4)return fail('search_limit');
    const hits=new Map(),alternate=new Map();
    let originalHit=false,aliasHit=false;
    const kind=item.kind;
    for(const q of queries){
      let pages=null,total=null,received=0;
      const seen=new Set(),matched=new Set();
      for(let page=1;page<=(pages===null?1:pages);page++){
        if(!valid())return fail("scope_changed");
        const r=await get("search/"+kind+"?query="+encodeURIComponent(q)+(kind==="movie"?"&year=":"&first_air_date_year=")+item.year+"&page="+page,norm(q)===original?"en-US":"ru-RU");
        if(!valid()||!r||!Array.isArray(r.results)||!integer(r.page)||r.page!==page||!integer(r.total_pages)||r.total_pages>3||
            !integer(r.total_results)||r.total_results>60||(r.total_results>0&&r.total_pages<1)||
            (pages!==null&&(pages!==r.total_pages||total!==r.total_results)))return fail('search_pagination_unverified');
        pages=r.total_pages;total=r.total_results;
        for(const row of r.results){
          const id=cardId(row);
          if(!id||seen.has(id))return fail('search_duplicate_or_invalid_id');
          seen.add(id);received++;
          if((row.source&&row.source!=="tmdb")||(row.media_type&&row.media_type!==kind))continue;
          if(yearOf(row,kind)!==item.year)continue;
          if(origOf(row,kind)!==original){
            if(allowAliasRecovery&&localized.includes(localOf(row,kind)))alternate.set(id,row);
            continue;
          }
          hits.set(id,row);matched.add(id);
        }
      }
      if(received!==total)return fail('search_incomplete');
      if(matched.size>1)return fail('multiple_exact_matches');
      if(norm(q)===original){if(matched.size!==1&&!allowAliasRecovery)return fail('original_not_found');originalHit=matched.size===1;}
      else if(matched.size===1)aliasHit=true;
    }
    if(!valid())return fail("scope_changed");
    const alternateRecovery=allowAliasRecovery&&hits.size===0&&alternate.size===1;
    if(hits.size===0&&!alternateRecovery)return fail(alternate.size>1?"multiple_exact_matches":"original_not_found");
    if(hits.size>1||allowAliasRecovery&&hits.size===1&&[...alternate.keys()].some(id=>!hits.has(id)))return fail("multiple_exact_matches");
    const [id,hit]=[...(alternateRecovery?alternate:hits)][0];
    const full=await get(kind+"/"+id+"?append_to_response=external_ids,credits,alternative_titles,translations","ru-RU");
    if(!valid()||!full||cardId(full)!==id||yearOf(full,kind)!==item.year||!alternateRecovery&&origOf(full,kind)!==original||
        (full.source&&full.source!=="tmdb")||(full.media_type&&full.media_type!==kind))return fail("details_disagree");
    // Search and details must agree on original title and year. The local
    // title is a separate check, not just another spelling of the original.
    const alt=full.alternative_titles;
    const names=[localOf(hit,kind),localOf(full,kind)];
    if(alt){
      const a=kind==="movie"?alt.titles:alt.results;
      if(Array.isArray(a))a.forEach(x=>{if(x&&x.iso_3166_1==="RU")names.push(norm(x.title));});
    }
    const translations=full.translations&&full.translations.translations;
    if(Array.isArray(translations))translations.forEach(x=>{
      if(x&&x.iso_639_1==="ru"&&x.data)names.push(norm(kind==="movie"?x.data.title:x.data.name));
    });
    const localMatch=localized.some(x=>names.includes(x));
    const altOriginal=[];
    if(alt){const a=kind==="movie"?alt.titles:alt.results;if(Array.isArray(a))a.forEach(x=>{if(x)altOriginal.push(norm(x.title));});}
    if(Array.isArray(translations))translations.forEach(x=>{if(x&&x.data)altOriginal.push(norm(kind==="movie"?x.data.title:x.data.name));});
    if(alternateRecovery&&(!localMatch||!altOriginal.includes(original)))return fail("original_not_found");
    const directors=Array.isArray(detail.directors)?detail.directors.map(norm).filter(Boolean):[];
    const crew=full.credits&&Array.isArray(full.credits.crew)?full.credits.crew.filter(x=>x&&x.job==="Director").flatMap(x=>[norm(x.name),norm(x.original_name)]).filter(Boolean):[];
    const directorMatch=directors.some(x=>crew.includes(x));
    const durationKnown=kind==="movie"&&integer(detail.runtime)&&detail.runtime>=20&&integer(full.runtime)&&full.runtime>=20;
    const runtimeMatch=durationKnown&&Math.abs(detail.runtime-full.runtime)<=2;
    // Reject contradictory independent metadata rather than falling back.
    const comparable=directors.some(d=>script(d)&&crew.some(n=>script(n)===script(d)));
    if(comparable&&!directorMatch)return fail("director_conflict");
    // A modest cut/version difference is not an identity contradiction when
    // both exact titles, exact year/type and the director independently agree.
    const cutMatch=allowAliasRecovery&&directorMatch&&localMatch&&!alternateRecovery&&(originalHit||aliasHit)&&durationKnown&&Math.abs(detail.runtime-full.runtime)<=Math.min(20,Math.max(3,Math.floor(full.runtime*.15)));
    if(durationKnown&&!runtimeMatch&&!cutMatch)return fail("runtime_conflict");
    // When a local search alias is not indexed, exact localized metadata
    // on the full card plus a matching duration can corroborate the unique
    // original-title search. An incomplete search or conflicting ID still fails.
    if(alternateRecovery){
      if(!directorMatch&&!runtimeMatch)return fail("corroboration_missing");
      return {card:full,kind:kind,media:"tmdb:"+kind+":"+id,method:"verified_alternate_title"};
    }
    if(!originalHit&&!(allowAliasRecovery&&aliasHit&&localMatch&&(runtimeMatch||directorMatch)))return fail("original_not_found");
    if(!(localMatch&&(aliasHit||runtimeMatch||cutMatch))&&!(directorMatch&&runtimeMatch))return fail("corroboration_missing");
    return {card:full,kind:kind,media:"tmdb:"+kind+":"+id,method:localMatch&&aliasHit?"original_local_year":localMatch&&runtimeMatch?"original_local_runtime":"original_director_runtime"};
  }
  return Object.freeze({resolve,enrichHistoryItem});
}
module.exports=createMetadataResolver();
