// Read the existing file-origin preferences without rewriting the previous player's data.
function shortPlayerPreferences(storage) {
  function read(key) {
    try {
      const value = JSON.parse(storage.getItem(key));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  const previous = read('hongguo:playback-preferences');
  const danmaku = read('hongguo:comment-danmaku:v1');
  const picture = read('hongguo:video-enhancement');
  const saved = read('yytv-player-prefs');
  const number = (v, lo, hi, fallback) => {
    const n = typeof v === 'string' && v.trim() ? Number(v) : v;
    return Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
  };
  const quality = saved.quality ?? storage.getItem('hongguo:online-quality');
  const mode = saved.enhance ?? (picture.mode === 'anime4k' ? 'anime' : 'off');
  return {
    ...saved,
    rate:Math.round(4 * number(saved.rate ?? previous.rate,.25,4,1)) / 4,
    vol:number(saved.vol ?? previous.volume,0,1,.5),
    muted:(saved.muted ?? previous.muted) === true,
    quality:['auto','720p','1080p'].includes(quality) ? quality : 'auto',
    enhance:mode === 'anime' ? 'anime' : 'off',
    animeLevel:['S','M','L'].includes(saved.animeLevel) ? saved.animeLevel : 'S',
    animeMode:['standard','soft','denoise'].includes(saved.animeMode) ? saved.animeMode : 'standard',
    font:number(saved.font ?? danmaku.fontSize,16,32,22),
    opacity:number(saved.opacity ?? danmaku.opacity / 100,.15,1,.8),
    danmaku:(saved.danmaku ?? danmaku.enabled) === true,
  };
}
if (typeof module !== 'undefined') module.exports = { shortPlayerPreferences };
