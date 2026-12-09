function createKinoImportPlan(){
 function fail(code){throw Error(code);}
 function plan(scan){
   if(!scan||scan.status!=='observed'||scan.accountStableDuringRead!==true||!Array.isArray(scan.memberships)||!Array.isArray(scan.history))fail('snapshot_unverified');
   var rows=new Map(),types=new Map();
   function add(x,g,last){
     if(!x||! /^[1-9]\d{0,11}$/.test(x.sourceId||'')||! /^[a-zA-Z0-9_-]{1,40}$/.test(x.providerType||''))fail('source_identity_missing');
     if(types.has(x.sourceId)&&types.get(x.sourceId)!==x.providerType)fail('source_type_conflict');
     types.set(x.sourceId,x.providerType);
     var k=g+':'+x.sourceId,old=rows.get(k);
     if(!old||last>old.last_seen)rows.set(k,{source_id:x.sourceId,target_group:g,provider_type:x.providerType,last_seen:last});
   }
   scan.memberships.forEach(function(x){add(x,'book',null);});
   scan.history.forEach(function(x){
     if(x.deleted===true)return;
     if(x.deleted!==false||!Number.isSafeInteger(x.lastSeen)||x.lastSeen<1)fail('history_unverified');
     add(x,'history',x.lastSeen);
   });
   if(rows.size>6000)fail('scan_limit');
   return Array.from(rows.values()).sort(function(a,b){return a.target_group.localeCompare(b.target_group)||((a.last_seen||0)-(b.last_seen||0))||a.source_id.localeCompare(b.source_id);});
 }
 function kind(t){
   return ['movie','film','documovie','animation','short'].includes(t)?'movie':['serial','tv','series','docuserial','tvshow'].includes(t)?'tv':'';
 }
 function imdb(x){
   var s=String(x==null?'':x).replace(/^tt/i,'');
   if(!/^\d{1,12}$/.test(s)||Number(s)<1)return '';
   return 'tt'+String(Number(s)).padStart(7,'0');
 }
 function proof(item,detail,found,full){
   var k=kind(item.provider_type),ext=detail&&imdb(detail.imdb);
   if(!k||!detail||String(detail.id)!==item.source_id||detail.type!==item.provider_type||!ext||! /^(19|20)\d{2}$/.test(String(detail.year||'')))return null;
   if(!found||!Array.isArray(found.movie_results)||!Array.isArray(found.tv_results))return null;
   var candidates=found.movie_results.map(function(c){return {kind:'movie',card:c};}).concat(found.tv_results.map(function(c){return {kind:'tv',card:c};}));
   if(candidates.length!==1||candidates[0].kind!==k||!full||String(full.id)!==String(candidates[0].card.id)||! /^[1-9]\d{0,11}$/.test(String(full.id))||
     (full.media_type&&full.media_type!==k)||imdb(full.external_ids&&full.external_ids.imdb_id)!==ext||
     String(full[k==='tv'?'first_air_date':'release_date']||'').slice(0,4)!==String(detail.year))return null;
   return {media:'tmdb:'+k+':'+full.id,external_id:ext,kind:k,card:Object.assign({},full,{source:'tmdb'})};
 }
 return Object.freeze({plan:plan,kind:kind,imdb:imdb,proof:proof});
}
module.exports=createKinoImportPlan();
