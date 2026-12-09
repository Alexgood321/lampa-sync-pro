'use strict';
// Universal Sync CUB diagnostic v0.1.1; read-only, no persistence.
function createReadAdapters(){
 "use strict";
 const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
 const n=(x,max=Number.MAX_SAFE_INTEGER)=>{if(typeof x==="string"&&/^(0|[1-9]\d{0,15})$/.test(x))x=Number(x);return Number.isSafeInteger(x)&&x>=0&&x<=max?x:null;};
 const pos=x=>{const v=n(x);return v!==null&&v>0?v:null;};
 const fail=code=>{throw Error(code);};
 function parse(raw){
   if(typeof raw==="string"){if(raw.length>4000000)fail("response_limit");try{raw=JSON.parse(raw.replace(/^\uFEFF/,""));}catch(_){fail("invalid_json");}}
   if(!obj(raw)||raw.success===false||raw.secuses===false)fail("invalid_response");
   return raw;
 }
 function kp(raw){const r=parse(raw);if(n(r.status)!==200)fail("provider_rejected");return r;}
 function page(raw,list,wanted,knownCount=null){
   const r=kp(raw),p=r.pagination;
   if(!Array.isArray(r[list])||!obj(p))fail("pagination_unverified");
   const reported=n(p.total,20000),current=pos(p.current),size=pos(p.perpage);
   // Folder lists have an independently declared cardinality. Some versions
   // of the bookmark endpoint omit total_items. Do not invent a history count.
   const supplied=p.total_items!==undefined&&p.total_items!==null;
   const count=supplied?n(p.total_items,20000):knownCount;
   if(reported===null||current!==wanted||!size||size>1000||count===null||
      (knownCount!==null&&count!==knownCount))fail("pagination_invalid");
   const total=Math.ceil(count/size);
   // Accept total as page count or item count only when independently
   // corroborated by the count and exact per-page cardinality.
   if((reported!==total&&reported!==count&&!(count===0&&reported===1))||wanted>Math.max(1,total))fail("pagination_invalid");
   const expected=count===0?0:Math.min(size,count-(wanted-1)*size);
   if(r[list].length!==expected)fail("page_incomplete");
   return {rows:r[list],total,current,size,count,reported};
 }
 function kpItem(row){
   if(!obj(row)||!pos(row.id)||typeof row.type!=="string"||!row.type||row.type.length>40)fail("item_invalid");
   // Provider ID, never a TMDB ID; unsupported types remain unmapped.
   return {sourceId:String(pos(row.id)),providerType:row.type,mediaKey:null,mappingEvidence:"pending"};
 }
 function kpHistory(row){
   if(!obj(row)||!obj(row.item)||!obj(row.media)||!pos(row.media.id))fail("history_invalid");
   const item=kpItem(row.item);
   const counter=pos(row.counter),first=pos(row.first_seen),last=pos(row.last_seen);
   if(typeof row.deleted!=="boolean"||!counter||!first||!last||last<first)fail("history_identity_invalid");
   const episode=pos(row.media.number),season=n(row.media.snumber,10000);
   const time=n(row.time,86400),duration=n(row.media.duration,86400);
   return {...item,mediaId:String(pos(row.media.id)),counter,firstSeen:first,lastSeen:last,deleted:row.deleted,
     providerSeason:season,providerEpisode:episode,observedTime:time,observedDuration:duration,
     // History.time is not yet a verified playback checkpoint or completion.
     confirmedCheckpoint:false,eventIdentity:null};
 }
 // Card membership is different evidence from a playback checkpoint.
 // Preserve the strict history reader for future episode/timeline ingestion.
 function kpCardItem(row){
   if(!obj(row)||!pos(row.id)||! /^[1-9]\d{0,11}$/.test(String(pos(row.id))))return {sourceId:null,providerType:null,quarantined:true,reason:"item_identity_missing"};
   const t=typeof row.type==="string"&&/^[a-zA-Z0-9_-]{1,40}$/.test(row.type)?row.type.toLowerCase():"unknown";
   return {sourceId:String(pos(row.id)),providerType:t,mediaKey:null,mappingEvidence:"pending"};
 }
 function kpCardHistory(row){
   const item=kpCardItem(obj(row)?row.item:null);
   if(item.quarantined)return {...item,deleted:null,lastSeen:null};
   const flag=row.deleted;
   const deleted=flag===true||flag===1||flag==="1"||flag==="true"?true:
     flag===false||flag===0||flag==="0"||flag==="false"||!Object.prototype.hasOwnProperty.call(row,"deleted")?false:null;
   const first=pos(row.first_seen),last=pos(row.last_seen);
   const lastSeen=last&&last<=999999999999&&(!first||last>=first)?last:null;
   const media=obj(row.media)?row.media:{};
   // Missing/zero counter, first_seen, media ID and timing are not needed
   // for membership. Unknown explicit deletion markers are quarantined.
   return {...item,deleted,lastSeen,firstSeen:first,mediaId:pos(media.id)?String(pos(media.id)):null,
     counter:n(row.counter),providerSeason:n(media.snumber,10000),providerEpisode:pos(media.number),
     observedTime:n(row.time,86400),observedDuration:n(media.duration,86400),confirmedCheckpoint:false,eventIdentity:null,
     ...(deleted===null?{quarantined:true,reason:"deletion_marker_unknown"}:{})};
 }
 function folderList(raw){
   const r=kp(raw);if(!Array.isArray(r.items)||r.items.length>500)fail("folders_invalid");
   const seen=new Set(),out=[];
   for(const f of r.items){if(!obj(f)||!pos(f.id)||n(f.count,20000)===null||n(f.updated)===null)fail("folder_invalid");
     const id=String(pos(f.id));if(seen.has(id))fail("duplicate_folder");seen.add(id);out.push({id,count:n(f.count),updated:n(f.updated)});}
   return out.sort((a,b)=>a.id.localeCompare(b.id));
 }
 function guard(get,context,limit){
   if(typeof get!=="function"||typeof context!=="function")fail("transport_missing");
   const initial=context();if(!initial||typeof initial.scope!=="string"||!initial.scope||typeof initial.session!=="string"||!initial.session)fail("not_authorized");
   let calls=0;
   function check(){const c=context();if(!c||c.scope!==initial.scope||c.session!==initial.session)fail("scope_changed");}
   async function read(path,params){check();if(++calls>limit)fail("request_budget");let r;try{r=await get(path,params||{});}catch(_){fail("request_failed");}check();return r;}
   return {read,check,calls:()=>calls};
 }
 async function collectPages(read,path,list,normalize,opts={}){
   const max=opts.maxPages||20, perpage=opts.perpage||50;
   let first=null,all=[],seen=new Set(),signatures=[];
   function unique(rows){return rows.map(normalize);}
   function key(x){return list==="history"?JSON.stringify([x.sourceId,x.mediaId,x.firstSeen,x.lastSeen,x.counter]):x.sourceId;}
   for(let i=1;i<=max;i++){
     const p=page(await read(path,{page:i,perpage}),list,i,opts.knownCount==null?null:opts.knownCount);
     if(!first){first=p;if(p.total>max||p.count>2000)fail("scan_limit");}
     if(first.total!==p.total||first.count!==p.count||first.size!==p.size||first.reported!==p.reported)fail("scan_changed");
     const normalized=unique(p.rows);
     signatures.push(JSON.stringify(normalized));
     for(const x of normalized){const k=key(x);if(!opts.cardOnly&&seen.has(k))fail("duplicate_page_row");seen.add(k);all.push(x);}
     if(i===Math.max(1,p.total)){
       if(all.length!==p.count)fail("scan_incomplete");
       // Card-only imports can legitimately contain multiple history rows
       // for the same work. Re-read every page, including the final page.
       for(let j=1;j<=(opts.cardOnly?Math.max(1,p.total):1);j++){
         const again=page(await read(path,{page:j,perpage}),list,j,opts.knownCount==null?null:opts.knownCount);
         if(again.total!==first.total||again.count!==first.count||again.size!==first.size||again.reported!==first.reported||
            JSON.stringify(unique(again.rows))!==signatures[j-1])fail("scan_changed");
       }
       return all;
     }
   }
   fail("scan_limit");
 }
 async function kinoPubRead({get,context,selectedFolders=[],history=true,maxPages=20,historyMode="strict"}){
   if(!Array.isArray(selectedFolders)||selectedFolders.length>10||new Set(selectedFolders).size!==selectedFolders.length||
      selectedFolders.some(x=>typeof x!=="string"||!pos(x))||!Number.isInteger(maxPages)||maxPages<1||maxPages>20)fail("scan_options");
   if(!["strict","cards"].includes(historyMode))fail("scan_options");
   const cardOnly=historyMode==="cards",normalizeItem=cardOnly?kpCardItem:kpItem;
   const g=guard(get,context,cardOnly?500:80);
   const before=kp(await g.read("user")).user;
   if(!obj(before)||typeof before.username!=="string"||!before.username.trim()||before.username.length>250)fail("account_unverified");
   const folders=folderList(await g.read("bookmarks")),memberships=[];
   for(const id of selectedFolders){
     const f=folders.find(x=>x.id===id);if(!f)fail("folder_missing");
     if(f.count>2000)fail("scan_limit");
     const path="bookmarks/"+id,raw=kp(await g.read(path,{page:1,perpage:50}));
     if(!obj(raw.folder)||String(pos(raw.folder.id))!==id||!Array.isArray(raw.items))fail("folder_mismatch");
     let rows;
     if(obj(raw.pagination)&&raw.items.length!==f.count){
       rows=await collectPages(async(p,q)=>{const r=kp(await g.read(p,q));if(!obj(r.folder)||String(pos(r.folder.id))!==id)fail("folder_mismatch");return r;},path,"items",normalizeItem,{maxPages,knownCount:f.count,cardOnly});
     }else{
       // Documentation also describes an unpaginated folder result. Count and a
       // second read are required; never infer completeness from a short page.
       rows=raw.items.map(normalizeItem);
       const second=kp(await g.read(path,{page:1,perpage:50}));
       if(!obj(second.folder)||String(pos(second.folder.id))!==id||!Array.isArray(second.items)||
          JSON.stringify(second.items.map(normalizeItem))!==JSON.stringify(rows))fail("scan_changed");
     }
     if(rows.length!==f.count||!cardOnly&&new Set(rows.map(x=>x.sourceId)).size!==rows.length)fail("folder_incomplete");
     for(const item of rows)memberships.push({folderId:id,...item});
   }
   const observations=history?await collectPages(g.read,"history","history",cardOnly?kpCardHistory:kpHistory,{maxPages,cardOnly}):[];
   if(JSON.stringify(folderList(await g.read("bookmarks")))!==JSON.stringify(folders))fail("scan_changed");
   const after=kp(await g.read("user")).user;
   if(!obj(after)||before.username!==after.username||before.reg_date!==after.reg_date)fail("scope_changed");
   g.check();
   // No username, token, raw provider body, media URL, or inferred history event.
   return {status:"observed",accountStableDuringRead:true,folders,memberships,history:observations,historyMode,requests:g.calls(),
     authoritativeSnapshot:false,productionWrite:false};
 }
 function hdFavoritesPage(input){
   // Contract for HDRezka's own DOM adapter. No HTML/network code here; the
   // caller must prove authenticated account and raw cardinality independently.
   if(!obj(input)||input.authenticated!==true||input.accountVerified!==true||input.collectionMarker!==true||
      typeof input.categoryId!=="string"||!pos(input.categoryId)||!pos(input.page)||
      n(input.expectedCount,20000)===null||typeof input.next!=="boolean"||
      !Array.isArray(input.items)||n(input.rawCount,20000)!==input.items.length)fail("hd_page_unverified");
   const rows=input.items.map(x=>{
     if(!obj(x)||!pos(x.filmId)||x.filmIdVerified!==true)fail("hd_identity_unverified");
     return {sourceId:String(pos(x.filmId)),mediaKey:null,mappingEvidence:"pending"};
   });
   if(new Set(rows.map(x=>x.sourceId)).size!==rows.length)fail("duplicate_page_row");
   return {categoryId:input.categoryId,page:pos(input.page),expectedCount:n(input.expectedCount),next:input.next,rows};
 }
 function hdContinue(input){
   if(!obj(input)||input.authenticated!==true||input.accountVerified!==true||input.resumeMarker!==true||
      !Array.isArray(input.items)||n(input.rawCount,20000)!==input.items.length)fail("hd_resume_unverified");
   return input.items.map(x=>{
     if(!obj(x)||!pos(x.filmId)||x.filmIdVerified!==true||typeof x.watched!=="boolean")fail("hd_identity_unverified");
     // Display labels are not provider IDs or verified TMDB episode mapping.
     return {sourceId:String(pos(x.filmId)),seasonLabel:pos(x.seasonLabel),episodeLabel:pos(x.episodeLabel),
       observedWatchedMarker:x.watched,observedTime:null,confirmedCheckpoint:false,eventIdentity:null};
   });
 }
 function cubDump(raw){
   const r=parse(raw);const version=n(r.version);
   if(version===null||!Array.isArray(r.bookmarks)||r.bookmarks.length>10000)fail("cub_dump_invalid");
   return {version,rows:r.bookmarks};
 }
 // Lampa Card extends series with movie-shaped aliases (title,
 // original_title, release_date). Utils.clearCard persists both sets.
 // Only remove aliases proved equal to the canonical series fields.
 // Do not mutate caller-owned cards or guess a provider namespace.
 function normalizeCardShape(input){
   if(!obj(input))return {card:null,kind:"",conflict:true,mirrored:false};
   const card={...input},has=x=>typeof x==="string"&&x.trim().length>0;
   const equal=(a,b)=>has(a)&&has(b)&&a.normalize("NFKC").trim()===b.normalize("NFKC").trim();
   const explicit=[card.media_type,card.type].filter(x=>["tv","movie"].includes(x));
   const wrong=()=>({card:null,kind:"",conflict:true,mirrored:false});
   if(explicit.length===2&&explicit[0]!==explicit[1])return wrong();
   if(card.media_type&& !["tv","movie"].includes(card.media_type))return wrong();
   const hasTv=has(card.original_name)||has(card.first_air_date)||explicit.includes("tv");
   let mirrored=false;
   if(hasTv){
     if(explicit.includes("movie"))return wrong();
     for(const [alias,canonical] of [["original_title","original_name"],["release_date","first_air_date"],["title","name"]]){
       if(!has(card[alias]))continue;
       if(equal(card[alias],card[canonical])){delete card[alias];mirrored=true;continue;}
       if(alias==="title"&&!has(card[canonical]))continue;
       return wrong();
     }
     return {card,kind:has(card.original_name)?"tv":"",conflict:false,mirrored};
   }
   if(has(card.name))return wrong();
   return {card,kind:has(card.original_title)?"movie":"",conflict:false,mirrored};
 }
 function targetReadback(raw,mediaKey,group,expected,options){
   const m=typeof mediaKey==="string"&&mediaKey.match(/^tmdb:(movie|tv):([1-9]\d{0,11})$/);
   if(!m||!["book","wath","history","like"].includes(group))return {state:"unknown"};
   let d;try{d=cubDump(raw);}catch(_){return {state:"unknown"};}
   let matches=0;
   const conflict=(reason,detail)=>({state:"conflict",version:d.version,reason,...(detail?{detail}:{} )});
   const norm=x=>typeof x==="string"?x.normalize("NFKC").toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\p{N}]/gu,""):"";
   const canonical=normalizeCardShape(expected);
   if(!canonical.conflict&&canonical.card)expected=canonical.card;
   const legacy=(group==="history"||group==="book"&&options&&options.legacyBook===true)&&!canonical.conflict&&obj(expected)&&String(expected.id)===m[2]&&expected.source==="tmdb";
   const tv=m[1]==="tv",orig=tv?"original_name":"original_title",local=tv?"name":"title",date=tv?"first_air_date":"release_date";
   function legacyDetail(card){
     if(!legacy||!obj(card)||![undefined,null,"","tmdb","cub"].includes(card.source))return "readback_conflict_legacy";
     const other=tv?"original_title":"original_name",otherDate=tv?"release_date":"first_air_date";
     if(card[other]||card[otherDate]||card.media_type&&card.media_type!==m[1]||card.type&&["movie","tv"].includes(card.type)&&card.type!==m[1])return "readback_conflict_legacy_kind";
     const year=String(card[date]||"").slice(0,4),wanted=String(expected[date]||"").slice(0,4);
     const oldOriginal=norm(card[orig]),wantedOriginal=norm(expected[orig]),oldLocal=norm(card[local]),wantedLocal=norm(expected[local]);
     const exactOriginal=oldOriginal.length>=3&&oldOriginal===wantedOriginal;
     const exactLocal=oldLocal.length>=3&&oldLocal===wantedLocal;
     const known=["tmdb","cub"].includes(card.source);
     if(!/^(18|19|20)\d{2}$/.test(year)||! /^(18|19|20)\d{2}$/.test(wanted)){
       // Only an explicitly typed known namespace plus two distinct exact
       // titles can recover a missing date. Never assume a date for unknown source.
       if(!card[date]&&known&&exactOriginal&&exactLocal&&wantedOriginal!==wantedLocal&&
         (card.media_type===m[1]||card.type===m[1]))return "";
       return "readback_conflict_legacy_year_missing";
     }
     if(year!==wanted)return "readback_conflict_legacy_year";
     if(oldOriginal)return exactOriginal?"":"readback_conflict_legacy_original";
     if(known&&exactLocal)return "";
     return oldLocal?"readback_conflict_legacy_local":"readback_conflict_legacy_title_missing";
   }
   for(const row of d.rows){
     if(!obj(row)||typeof row.type!=="string"||!row.type||!["string","number"].includes(typeof row.card_id)||!String(row.card_id).trim())return {state:"unknown"};
     let card=row.data;
     if(typeof card==="string"){try{card=JSON.parse(card);}catch(_){card=null;}}
     function alias(x){if(!["string","number"].includes(typeof x)||!String(x).trim())return "";const v=Number(x);return Number.isSafeInteger(v)&&v>0?String(v):"";}
     const id=String(row.card_id),embedded=alias(card&&card.id);
     if(id!==m[2]&&alias(row.card_id)!==m[2]&&embedded!==m[2]){
       if(!/^[1-9]\d{0,11}$/.test(id)&&(!obj(card)||!["string","number"].includes(typeof card.id)||!String(card.id).trim()))return {state:"unknown"};
       continue;
     }
     if(id!==m[2]||!obj(card)||String(card.id)!==m[2])return conflict("readback_conflict_alias");
     const shape=normalizeCardShape(card);
     if(shape.conflict)return conflict("readback_conflict_type","readback_conflict_legacy_kind");
     card=shape.card;
     const kind=shape.kind;
     if(kind&&kind!==m[1])return conflict("readback_conflict_type");
     if(shape.mirrored&&legacy){
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_legacy",why);
     }
     if(!["tmdb","cub"].includes(card.source)){
       if(![undefined,null,""].includes(card.source))return conflict("readback_conflict_source");
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_legacy",why);
     }else if(kind!==m[1]){
       const why=legacyDetail(card);if(why)return conflict("readback_conflict_type",why);
     }
     if(legacy&&(card.media_type&&card.media_type!==m[1]||card.type&&["movie","tv"].includes(card.type)&&card.type!==m[1]))return conflict("readback_conflict_type");
     if(row.type===group)matches++;
   }
   return matches>1?conflict("readback_conflict_duplicate"):{state:matches===1?"present":"absent",version:d.version};
 }
 async function cubProbe({get,context,cardKey=null,timeline=false}){
   if(cardKey!==null&&(typeof cardKey!=="string"||!/^(movie|tv)_[1-9]\d{0,11}$/.test(cardKey)))fail("card_key_invalid");
   const g=guard(get,context,4);
   const d=cubDump(await g.read("bookmarks/dump",{dataType:"text"}));
   const groups={book:0,wath:0,history:0,like:0,other:0};
   for(const row of d.rows){if(!obj(row)||typeof row.type!=="string")fail("cub_row_invalid");groups[Object.prototype.hasOwnProperty.call(groups,row.type)?row.type:"other"]++;}
   const h=parse(await g.read("history/list?page=1&group=card"));
   if(!Array.isArray(h.history)||h.history.length>1000)fail("cub_history_invalid");
   let episodeRows=0,timeRows=0;
   for(const row of h.history){if(!obj(row))fail("cub_history_row");if(pos(row.season)&&pos(row.episode))episodeRows++;if(row.watched_at!==undefined&&row.watched_at!==null)timeRows++;}
   let cardHistory=null,timelineCount=null;
   if(cardKey){const r=parse(await g.read("history/card?card_id="+cardKey));if(!Array.isArray(r.history)||r.history.length>1000)fail("cub_card_history_invalid");cardHistory=r.history.length;}
   if(timeline){const r=parse(await g.read("timeline/dump",{dataType:"text"}));if(!obj(r.timelines)||Object.keys(r.timelines).length>20000)fail("cub_timeline_invalid");timelineCount=Object.keys(r.timelines).length;}
   g.check();
   return {version:d.version,bookmarks:d.rows.length,groups,historyFirstPage:h.history.length,historyTotal:n(h.total),historyEpisodeRows:episodeRows,historyDateRows:timeRows,cardHistory,timelineCount,productionWrite:false};
 }
 return Object.freeze({kinoPubRead,hdFavoritesPage,hdContinue,normalizeCardShape,targetReadback,cubProbe});
}

// Standalone diagnostic, not part of Sync Pro runtime. No automatic requests.
(function(win){
 'use strict';
 var L=win.Lampa, registered=false,busy=false,previous=null;
 if(!L||win.__lsp_universal_cub_diag_v1)return;
 win.__lsp_universal_cub_diag_v1=true;
 var core=createReadAdapters();
 function ctx(){
   var p=L.Account&&L.Account.Permit;
   var a=p&&p.account,u=p&&p.user,profile=a&&a.profile;
   if(!p||!p.sync||!a||!u||!profile||!u.id||!profile.id||typeof a.token!=='string'||!a.token)return null;
   return {scope:JSON.stringify([String(u.id),String(profile.id)]),session:a.token};
 }
 function notify(s){if(L.Noty&&L.Noty.show)L.Noty.show('Universal Sync: '+s);}
 function count(v){return v===null?'не предоставлено':String(v);}
 function display(r,change,premium){
   var rows=[
    'Закладки: '+r.groups.book,'Позже: '+r.groups.wath,'История (закладки): '+r.groups.history,
    'Нравится: '+r.groups.like,'Другие группы: '+r.groups.other,
    'Всего закладок: '+r.bookmarks,'Ревизия: '+r.version,
    'Подробная история, всего: '+count(r.historyTotal),
    'Записей на первой странице: '+r.historyFirstPage,
    'Сезон и серия на первой странице: '+r.historyEpisodeRows,
    'Дата просмотра на первой странице: '+r.historyDateRows,
    'Premium: '+(premium?'активен':'нет / не подтверждён')];
   if(r.cardHistory!==null)rows.push('Просмотров выбранной карточки: '+r.cardHistory);
   if(r.timelineCount!==null)rows.push('Записей Timeline: '+r.timelineCount);
   if(change!==null)rows.push('Изменение числа просмотров карточки: '+(change>0?'+':'')+change);
   rows.push('Режим: только чтение; запись не проверена');
   if(L.Select&&L.Select.show)L.Select.show({title:'Universal Sync — CUB',items:rows.map(function(title){return {title:title};}),onSelect:function(){}});
   else notify('Закладки '+r.bookmarks+', история '+count(r.historyTotal)+', Timeline '+count(r.timelineCount));
 }
 function run(cardKey,timeline){
   if(busy)return notify('Проверка уже запущена');
   var initial=ctx();if(!initial)return notify('Включите синхронизацию CUB и войдите в аккаунт');
   if(!L.Account.Api||typeof L.Account.Api.load!=='function')return notify('API CUB недоступен');
   var premium=typeof L.Account.hasPremium==='function'&&Boolean(L.Account.hasPremium());
   if(timeline&&!premium)return notify('Premium не подтверждён, Timeline не запрашиваем');
   var stage='CUB';busy=true;
   notify('Проверка только чтением');
   function get(path,params){
     // Fixed read-only paths from the verified native API. No arbitrary URL or POST.
     if(path!=='bookmarks/dump'&&path!=='history/list?page=1&group=card'&&path!=='timeline/dump'&&
        !/^history\/card\?card_id=(?:movie|tv)_[1-9]\d{0,11}$/.test(path))return Promise.reject(Error('route_blocked'));
     stage=path.split('?')[0];return L.Account.Api.load(path,params||{});
   }
   core.cubProbe({get:get,context:ctx,cardKey:cardKey,timeline:timeline}).then(function(r){
     var c=ctx();if(!c||c.scope!==initial.scope||c.session!==initial.session)throw Error('scope_changed');
     var change=null;
     if(cardKey&&previous&&previous.scope===c.scope&&previous.key===cardKey)change=r.cardHistory-previous.count;
     if(cardKey)previous={scope:c.scope,key:cardKey,count:r.cardHistory};
     display(r,change,premium);
   }).catch(function(e){
     var safe=['scope_changed','not_authorized','request_failed','cub_dump_invalid','cub_history_invalid','cub_card_history_invalid','cub_timeline_invalid','invalid_response','invalid_json','response_limit','card_key_invalid','cub_row_invalid','cub_history_row'];
     notify(stage+': '+(safe.indexOf(e&&e.message)>=0?e.message:'проверка не пройдена'));
   }).then(function(){busy=false;},function(){busy=false;});
 }
 function boot(){
   if(registered||!L.SettingsApi||!L.SettingsApi.addComponent||!L.SettingsApi.addParam)return;
   registered=true;
   win.Lampa.SettingsApi.addComponent({component:'lsp_universal_diag',name:'Universal Sync: диагностика'});
   function button(name,title,description,fn){L.SettingsApi.addParam({component:'lsp_universal_diag',param:{name:name,type:'button'},field:{name:title,description:description},onChange:fn});}
   button('lsp_usd_cub','Проверить CUB','Закладки и подробная история; только чтение',function(){run(null,false);});
   button('lsp_usd_card','История конкретной карточки','Введите movie_123 или tv_123. Повторный запуск показывает разницу количества просмотров.',function(){
     if(!L.Input||!L.Input.edit)return notify('Ввод недоступен');
     L.Input.edit({value:'',title:'Ключ TMDB: movie_123 / tv_123',free:true,nosave:true},function(value){
       var key=String(value||'').trim();if(!/^(movie|tv)_[1-9]\d{0,11}$/.test(key))return notify('Неверный ключ');
       run(key,false);
     });
   });
   button('lsp_usd_timeline','Проверить Timeline','Чтение дампа таймкодов при активном CUB Premium',function(){run(null,true);});
 }
 if(win.appready)boot();
 else if(L.Listener&&L.Listener.follow)L.Listener.follow('app',function(e){if(e&&e.type==='ready')boot();});
})(window);
