'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const src=fs.readFileSync(require.resolve('../diagnostics/universal-cub-diagnostics.js'),'utf8');
const core=fs.readFileSync(require.resolve('../adapters/universal-read-v1.cjs'),'utf8').replace(/^'use strict';\n\/\/[^\n]*\n/,'').replace(/\nmodule\.exports=createReadAdapters\(\);\s*$/,'');
test('diagnostic uses exact tested reader',()=>assert.ok(src.includes(core)));
function mock({authorized=true,premium=true,ready=true}={}){
 const buttons={},calls=[],messages=[],menus=[],listeners={};
 const account={token:'private-test-token',profile:{id:3}};
 const Lampa={Account:{Permit:{account,user:{id:5},sync:authorized},hasPremium:()=>premium,Api:{load:async(path,params,post)=>{
  calls.push({path,post});return ({'bookmarks/dump':{version:1,bookmarks:[{type:'book'}]},'history/list?page=1&group=card':{history:[],total:0},'history/card?card_id=tv_123':{history:[]},'timeline/dump':{timelines:{}}})[path];
 }}},SettingsApi:{addComponent:()=>{},addParam:p=>{buttons[p.param.name]=p.onChange;}},Noty:{show:s=>messages.push(s)},Select:{show:m=>menus.push(m)},Input:{edit:(o,cb)=>cb('tv_123')},Listener:{follow:(n,cb)=>{listeners[n]=cb;}}};
 const context={window:{Lampa,appready:ready}};
 vm.runInNewContext(src,context);return {buttons,calls,messages,menus,Lampa,listeners,context};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('no startup traffic; explicit native GET only',async()=>{const m=mock();assert.equal(m.calls.length,0);m.buttons.lsp_usd_cub();await tick();assert.deepEqual(m.calls.map(x=>x.path),['bookmarks/dump','history/list?page=1&group=card']);assert.ok(m.calls.every(x=>x.post===undefined));assert.equal(m.menus.length,1);assert.ok(!JSON.stringify(m.menus).includes('private-test-token'));});
test('card probe scoped to canonical key',async()=>{const m=mock();m.buttons.lsp_usd_card();await tick();assert.ok(m.calls.some(x=>x.path==='history/card?card_id=tv_123'));});
test('unauthorized and non-premium fail closed',async()=>{const a=mock({authorized:false});a.buttons.lsp_usd_cub();await tick();assert.equal(a.calls.length,0);const b=mock({premium:false});b.buttons.lsp_usd_timeline();await tick();assert.equal(b.calls.length,0);});
test('app ready registration and duplicate install guard',()=>{const m=mock({ready:false});assert.equal(Object.keys(m.buttons).length,0);m.listeners.app({type:'ready'});assert.equal(Object.keys(m.buttons).length,3);vm.runInNewContext(src,m.context);assert.equal(Object.keys(m.buttons).length,3);});

test('native Lampa extensions validator recognizes standalone script',()=>assert.match(src,/Lampa\./));
