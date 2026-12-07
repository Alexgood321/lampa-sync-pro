'use strict';

// Pure, disconnected v1 contract. No player subscriptions, storage or network.
// Canonical identity must be established by the future trusted resolver; this
// validates its representation, not the truth of a TMDB/provider mapping.
const VERSION = 1;
const ID = /^[1-9]\d{0,11}$/;
const ZERO_ID = /^(0|[1-9]\d{0,11})$/;
const MEDIA = /^tmdb:(movie|tv):[1-9]\d{0,11}$/;
const EPISODE = /^s(0|[1-9]\d{0,2}):e([1-9]\d{0,3})$/;
const TYPES = new Set(['started','progress','paused','stopped','completed']);
const FIELDS = ['schema','kind','media_key','episode_key','source_recipe',
  'position_seconds','duration_seconds','external'];
const RECIPE = ['film_id','season_id','episode_id','translator_id','voice_label'];
function plain(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
}
function exact(x, fields) {
  return plain(x) && Reflect.ownKeys(x).length === fields.length &&
    fields.every(k => Object.prototype.hasOwnProperty.call(x,k) &&
      Object.prototype.hasOwnProperty.call(Object.getOwnPropertyDescriptor(x,k),'value'));
}
function matches(re,x) { return typeof x === 'string' && re.test(x); }
function seconds(x) { return Number.isInteger(x) && x >= 0 && x <= 86400; }
function reject(reason) { return {ok:false,reason}; }

function validate(input) {
  // All fields required; unknown fields (including URLs and auth data) rejected.
  if (!exact(input,FIELDS) || input.schema !== VERSION) return reject('schema');
  if (!TYPES.has(input.kind) || typeof input.external !== 'boolean') return reject('kind');
  if (!matches(MEDIA,input.media_key)) return reject('media_identity');
  const movie = input.media_key.indexOf('tmdb:movie:') === 0;
  if (movie ? input.episode_key !== 'movie' : !matches(EPISODE,input.episode_key))
    return reject('episode_identity');
  const r = input.source_recipe;
  if (!exact(r,RECIPE) || !matches(ID,r.film_id) ||
      !matches(ZERO_ID,r.translator_id) ||
      typeof r.voice_label !== 'string' || r.voice_label.length > 100 ||
      /[\x00-\x1f\x7f]/.test(r.voice_label) || /(?:https?:\/\/|magnet:|bearer\s)/i.test(r.voice_label))
    return reject('source_recipe');
  if (movie ? (r.season_id !== '0' || r.episode_id !== '0') :
      (!matches(ZERO_ID,r.season_id) || !matches(ID,r.episode_id)))
    return reject('source_episode');
  const p=input.position_seconds, d=input.duration_seconds;
  if (!seconds(p) || !seconds(d) || (p>0 && d===0) || (d>0 && p>d+30))
    return reject('timecode');
  // No unsupported external progress or inferred completion in v1.
  if (input.external && (input.kind!=='started' || p!==0 || d!==0))
    return reject('external_untracked');
  if (input.kind==='started' && (p!==0 || d!==0)) return reject('start_timecode');
  if (input.kind==='completed' && (d<60 || p/d<0.9)) return reject('completion_evidence');
  const event = {schema:VERSION,kind:input.kind,media_key:input.media_key,
    episode_key:input.episode_key,source_kind:'hdrezka',
    source_recipe:{film_id:r.film_id,season_id:r.season_id,episode_id:r.episode_id,
      translator_id:r.translator_id,voice_label:r.voice_label},
    position_seconds:p,duration_seconds:d};
  // Sync Pro alone assigns event_id/device_id/device_seq/base_revision/session.
  return {ok:true,event,external:input.external};
}

module.exports={VERSION,validate};
