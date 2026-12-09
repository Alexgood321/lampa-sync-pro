function createKinoImportPlan(){
 function fail(code){throw Error(code);}
 function prepare(scan){
   if(!scan||scan.status!=='observed'||scan.accountStableDuringRead!==true||!Array.isArray(scan.memberships)||!Array.isArray(scan.history))fail('snapshot_unverified');
   var cards=scan.historyMode==='cards',rows=new Map(),types=new Map(),conflicts=new Set();
   var report={book_rows:scan.memberships.length,history_rows:scan.history.length,deleted_history:0,review_book:0,review_history:0,unknown_history_dates:0},reasons={};
   function reject(g,why){report[g==='book'?'review_book':'review_history']++;reasons[why]=(reasons[why]||0)+1;}
   function good(x){return x&&/^[1-9]\d{0,11}$/.test(x.sourceId||'')&&/^[a-zA-Z0-9_-]{1,40}$/.test(x.providerType||'');}
   function observe(x){
     if(!good(x)||x.quarantined||x.deleted===true||x.providerType==='unknown')return;
     if(types.has(x.sourceId)&&types.get(x.sourceId)!==x.providerType)conflicts.add(x.sourceId);
     else types.set(x.sourceId,x.providerType);
   }
   if(cards){scan.memberships.forEach(observe);scan.history.forEach(observe);}
   function add(x,g,last){
     if(!good(x)||x.quarantined){if(cards)return reject(g,x&&x.reason||'source_identity_missing');fail('source_identity_missing');}
     if(cards&&conflicts.has(x.sourceId))return reject(g,'source_type_conflict');
     if(!cards&&types.has(x.sourceId)&&types.get(x.sourceId)!==x.providerType)fail('source_type_conflict');
     var t=types.get(x.sourceId)||x.providerType;if(!cards)types.set(x.sourceId,t);
     var k=g+':'+x.sourceId,old=rows.get(k);
     if(!old||last!==null&&(old.last_seen===null||last>old.last_seen))rows.set(k,{source_id:x.sourceId,target_group:g,provider_type:t,last_seen:last});
   }
   scan.memberships.forEach(function(x){add(x,'book',null);});
   scan.history.forEach(function(x){
     if(x&&x.deleted===true){report.deleted_history++;return;}
     if(cards){
       if(!x||x.quarantined||x.deleted!==false)return reject('history',x&&x.reason||'history_unverified');
       var last=Number.isSafeInteger(x.lastSeen)&&x.lastSeen>0&&x.lastSeen<=999999999999?x.lastSeen:null;
       if(last===null)report.unknown_history_dates++;
       add(x,'history',last);return;
     }
     if(x.deleted!==false||!Number.isSafeInteger(x.lastSeen)||x.lastSeen<1)fail('history_unverified');
     add(x,'history',x.lastSeen);
   });
   if(rows.size>6000)fail('scan_limit');
   var items=Array.from(rows.values()).sort(function(a,b){return a.target_group.localeCompare(b.target_group)||((a.last_seen===null?Number.MAX_SAFE_INTEGER:a.last_seen)-(b.last_seen===null?Number.MAX_SAFE_INTEGER:b.last_seen))||a.source_id.localeCompare(b.source_id);});
   return {items:items,report:report,reasons:reasons};
 }
 function plan(scan){return prepare(scan).items;}
 function kind(t){
   return ['movie','film','documovie','animation','short','3d'].includes(t)?'movie':['serial','tv','series','docuserial','tvshow'].includes(t)?'tv':'';
 }
 function detailKind(item,detail){
   if(!detail||String(detail.id)!==item.source_id||typeof detail.type!=='string')return '';
   var t=detail.type.toLowerCase();
   if(item.provider_type!=='unknown'&&item.provider_type.toLowerCase()!==t)return '';
   return kind(t);
 }
 function imdb(x){
   var s=String(x==null?'':x).replace(/^tt/i,'');
   if(!/^\d{1,12}$/.test(s)||Number(s)<1)return '';
   return 'tt'+String(Number(s)).padStart(7,'0');
 }
 function proof(item,detail,found,full){
   var k=detailKind(item,detail),ext=detail&&imdb(detail.imdb);
   const year=String(detail&&detail.year||'');
   if(!k||!ext||year&&! /^(18|19|20)\d{2}$/.test(year))return null;
   if(!found||!Array.isArray(found.movie_results)||!Array.isArray(found.tv_results))return null;
   var candidates=found.movie_results.map(function(c){return {kind:'movie',card:c};}).concat(found.tv_results.map(function(c){return {kind:'tv',card:c};}));
   if(candidates.length!==1||candidates[0].kind!==k||!full||String(full.id)!==String(candidates[0].card.id)||! /^[1-9]\d{0,11}$/.test(String(full.id))||
     (full.media_type&&full.media_type!==k)||imdb(full.external_ids&&full.external_ids.imdb_id)!==ext||
     (year&&String(full[k==='tv'?'first_air_date':'release_date']||'').slice(0,4)!==year))return null;
   return {media:'tmdb:'+k+':'+full.id,external_id:ext,kind:k,card:Object.assign({},full,{source:'tmdb'})};
 }
 function metadataInput(item,detail){
   var k=detailKind(item,detail),year=String(detail&&detail.year||'');
   if(!k||imdb(detail.imdb)||!/^(18|19|20)\d{2}$/.test(year)||typeof detail.title!=='string')return null;
   if(detail.imdb!=null&&String(detail.imdb).trim()!==''&&String(detail.imdb)!=='0')return null;
   var names=detail.title.split(/\s+\/\s+/).map(function(x){return x.trim();});
   var norm=function(x){return x.normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/[^\p{L}\p{N}]/gu,'');};
   if(names.length!==2||names.some(function(x){return x.length>200||norm(x).length<3;})||norm(names[0])===norm(names[1]))return null;
   return {item:{sourceId:item.source_id,kind:k,year:year,title:names[0]},
     detail:{sourceId:item.source_id,identityVerified:true,imdbConflict:false,imdbId:null,originalTitle:names[1],directors:[],runtime:null}};
 }
 return Object.freeze({plan:plan,prepare:prepare,kind:kind,detailKind:detailKind,imdb:imdb,proof:proof,metadataInput:metadataInput});
}
module.exports=createKinoImportPlan();
