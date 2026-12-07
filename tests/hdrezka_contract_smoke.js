'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {validate,VERSION}=require('../adapters/hdrezka-v1.cjs');
function event(overrides={},recipe={}) {
  return {...{schema:1,kind:'started',media_key:'tmdb:tv:123',
    episode_key:'s1:e2',position_seconds:0,duration_seconds:0,external:false},
    ...overrides,source_recipe:{film_id:'12345',season_id:'1',episode_id:'2',
      translator_id:'7',voice_label:'Студия',...recipe}};
}
test('versioned metadata-only event; canonical numbers distinct from provider ids',()=>{
  const x=event({episode_key:'s3:e8'},{season_id:'121',episode_id:'782'});
  const r=validate(x);assert.equal(VERSION,1);assert.equal(r.ok,true);
  assert.equal(r.event.source_kind,'hdrezka');
  assert.equal(r.event.episode_key,'s3:e8');
  assert.equal(r.event.source_recipe.episode_id,'782');
  assert.notEqual(r.event.source_recipe,x.source_recipe);
  assert.equal('external' in r.event,false);
  assert.equal('device_seq' in r.event,false);
});
test('film and special episode zero season allowed but no zero episode',()=>{
  assert.equal(validate(event({media_key:'tmdb:movie:42',episode_key:'movie'},{season_id:'0',episode_id:'0'})).ok,true);
  assert.equal(validate(event({episode_key:'s0:e1'},{season_id:'0'})).ok,true);
  assert.equal(validate(event({episode_key:'s1:e0'})).ok,false);
  assert.equal(validate(event({media_key:'tmdb:movie:42',episode_key:'movie'})).ok,false);
  assert.equal(validate(event({media_key:'tmdb:tv:42',episode_key:'movie'})).ok,false);
});
test('unknown metadata and attempts to set device, revision, URL or token rejected',()=>{
  for(const key of ['url','token','cookie','device_id','event_id','base_revision','playback_session_id','user_id','completion_basis']){
    assert.equal(validate(event({[key]:'test'})).ok,false,key);
    assert.equal(validate(event({},{[key]:'test'})).ok,false,key);
  }
  assert.equal(validate(event({},{voice_label:'https://example.invalid/token'})).ok,false);
});
test('rejects unverified provider-only identity formats, malformed ids and version mismatch',()=>{
  for(const key of ['provider:rezka:123','tmdb:tv:0','tmdb:tv:001','tmdb:tv:1234567890123','imdb:tt123','unknown']){
    assert.equal(validate(event({media_key:key})).ok,false,key);
  }
  for(const key of ['','-1','1.2','1234567890123',1,'01']){
    assert.equal(validate(event({},{film_id:key})).ok,false,String(key));
  }
  assert.equal(validate(event({schema:2})).ok,false);
});
test('strict finite integral timecodes and no invented duration',()=>{
  for(const p of [-1,86401,NaN,Infinity,1.3,'10']){
    assert.equal(validate(event({kind:'progress',position_seconds:p,duration_seconds:100})).ok,false);
  }
  assert.equal(validate(event({kind:'progress',position_seconds:131,duration_seconds:100})).ok,false);
  assert.equal(validate(event({kind:'progress',position_seconds:1,duration_seconds:0})).ok,false);
  assert.equal(validate(event({kind:'progress',position_seconds:50,duration_seconds:100})).ok,true);
  assert.equal(validate(event({kind:'started',position_seconds:50,duration_seconds:100})).ok,false);
});
test('external launch only: no progress or completion inference',()=>{
  assert.equal(validate(event({external:true})).ok,true);
  for(const kind of ['progress','paused','stopped','completed']){
    assert.equal(validate(event({external:true,kind,position_seconds:90,duration_seconds:100})).ok,false);
  }
});
test('completion requires actual evidence of 90 percent and minimum duration',()=>{
  assert.equal(validate(event({kind:'completed',position_seconds:89,duration_seconds:100})).ok,false);
  assert.equal(validate(event({kind:'completed',position_seconds:90,duration_seconds:100})).ok,true);
  assert.equal(validate(event({kind:'completed',position_seconds:30,duration_seconds:30})).ok,false);
  assert.equal(validate(event({kind:'marked_complete'})).ok,false);
});
test('malformed objects and accessor fields rejected without invoking getter',()=>{
  for(const x of [null,undefined,[],true,'{}',{}])assert.equal(validate(x).ok,false);
  const x=event();Object.defineProperty(x,'kind',{get(){throw new Error('must not evaluate');},enumerable:true});
  assert.equal(validate(x).ok,false);
  const y=event();y[Symbol('hidden')]='extra';assert.equal(validate(y).ok,false);
  const z=event();delete z.source_recipe.voice_label;assert.equal(validate(z).ok,false);
});
