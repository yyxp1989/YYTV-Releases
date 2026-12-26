const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Hongguo } = require('../hongguo.cjs');
const { adjacentSeason, coreSeasonRows, findVerifiedSeasons, didFinishEpisode, episodeCompletions, parseSeason, normalizeDownloads, progressIndex, seriesCompletion, setManualCompletion } = require('../hongguo-playback.cjs');

const parse = value => {
  const title = String(value || '');
  const match = /^(.*?)第(\d+)季$/.exec(title);
  return { base: match ? match[1] : title, season: match ? Number(match[2]) : 1, explicit: !!match };
};
const entry = (series_id, series_title) => ({ series_id, series_title });

const publicDetail = (series_id, series_title, series_group_id) => ({
  success: true, series_id, series_title, series_group_id,
});

test('Core seasons omit reservations and refuse conflicting IDs for the same season', () => {
  const current = { id: '7697459724635098174', title: '全球终考第1季', multiSeason: true, relatedAlbumId: '900' };
  const one = { id: current.id, title: current.title, number: 1, episodes: 785 };
  const two = { id: '7703760419889876030', title: '全球终考第2季', number: 2, episodes: 250 };
  const pending = { id: '7711182077240036377', title: '全球终考第3季', number: 3, episodes: 1 };
  const links = [{ seriesId: pending.id, pending: true, season: 3 }];
  assert.deepEqual(coreSeasonRows([pending, two, one], current, parse, links).map(row => row.id), [one.id, two.id]);
  assert.equal(coreSeasonRows([one, two, { ...two, id: '990' }], current, parse, links), null);
  assert.equal(coreSeasonRows([one, two], { ...current, relatedAlbumId: '' }, parse, links), null);
  assert.deepEqual(coreSeasonRows([one, { ...two, title: two.title + '（完结篇）' }], current, parse, []).map(row => row.season), [1, 2]);
  const finale = { ...two, title: two.title + '完结' };
  const finaleLink = [{ seriesId: finale.id, season: 2, playable: true, pending: false }];
  assert.deepEqual(coreSeasonRows([one, finale], current, parse, finaleLink).map(row => row.season), [1, 2]);
  assert.equal(parseSeason(finale.title, parse).season, 2);
});

test('Core supplies all six seasons from either the fifth season or the unnumbered finale', async () => {
  const title = '全球躲猫猫：到底谁才是诡异啊！';
  const relatedAlbumId = '7663422725028842520';
  const items = [
    { id: '7662283974860885016', title, number: 1, episodes: 51 },
    { id: '7665936054410562622', title: title + '第2季', number: 2, episodes: 134 },
    { id: '7667556448867470398', title: title + '第3季', number: 3, episodes: 188 },
    { id: '7675707953000746008', title: title + '第4季', number: 4, episodes: 158 },
    { id: '7688934039184493630', title: title + '第5季', number: 5, episodes: 240 },
    { id: '7709610133659077694', title: title + '完结篇', number: 6, episodes: 145 },
  ];
  const [fifth, finale] = items.slice(-2);
  const lookups = [];
  const actions = [];
  const foreign = { ...items[0], id: '7678653433812880446', episodes: 424 };
  const host = Object.assign(Object.create(Hongguo.prototype), {
    seasonTitle: parse,
    lvguo: {
      directoryFor: async id => ({ ...items.find(row => row.id === id), multiSeason: true, relatedAlbumId }),
      seriesSeasons: async id => { lookups.push(id); return items; },
    },
    invoke: async (name, id) => {
      actions.push(name);
      return { code: 0, data: [{ show_type: 547, video_data: [...items, foreign].filter(row => row.id !== id).map(row => ({
        series_id: row.id, title: row.title, season_index: row.number, content_type: 1004,
      })) }] };
    },
  });
  for (const current of [fifth, finale]) {
    const result = await host.loadVerifiedSeasons(current.id);
    assert.equal(result.key, 'album:' + relatedAlbumId);
    assert.equal(result.partial, false);
    assert.deepEqual(result.rows.map(({ id, season }) => [id, season]), items.map(row => [row.id, row.number]));
    assert.equal(adjacentSeason(result.rows, fifth.id).id, finale.id);
    assert.equal(result.rows.at(-1).title, finale.title);
  }
  assert.deepEqual(lookups, [fifth.id, finale.id]);
  assert.deepEqual(actions, ['yytv-related-works', 'yytv-related-works']);
  assert.equal(parseSeason(finale.title, parse).explicit, false);
});

test('the playback progress index preserves legacy, automatic, manual, and newly added episode states', () => {
  const episodes = [1, 2].map(index => ({ vid_index: index }));
  const series = [
    { series_id: '131', episodes, total: 2 },
    { series_id: '141', episodes },
    { series_id: '151', episodes },
    { series_id: '161', episodes, forgotten: true },
    { series_id: '171', episodes: [...episodes, { vid_index: 3 }] },
    { series_id: '181', episodes },
  ];
  const playback = {
    '131': { vid_index: 2, watched: true, updatedAt: 1000, completedEpisode: 2 },
    '141': { yytvManualCompletedEpisodes: [1, 2] },
    '151': { vid_index: 1, currentTime: 32, updatedAt: 1000, knownTotal: 3 },
    '161': { yytvManualCompletedEpisodes: [1, 2] },
    '171': { vid_index: 2, watched: true, updatedAt: 1000, completedEpisode: 2, yytvManualCompletedEpisodes: [1, 2] },
    '181': { vid_index: 1, watched: true },
  };
  assert.deepEqual(progressIndex(series, playback), {
    '131': { episode: 2, total: 2, completed: true },
    '141': { episode: 0, total: 2, completed: true },
    '151': { episode: 1, total: 3, completed: false },
    '171': { episode: 2, total: 3, completed: false },
  });
});

test('verified related seasons share one request and retain partial results and failures for sixty seconds', async () => {
  const host = Object.create(Hongguo.prototype);
  const requests = [];
  host.loadVerifiedSeasons = async seriesId => {
    requests.push(seriesId);
    if (seriesId === '99') throw new Error('offline');
    return { rows: [{ id: '11', season: 1 }, { id: '33', season: 3 }], partial: true };
  };
  const start = Date.now();
  const request = host.playerSeasons({ id: '11' });
  assert.equal(host.playerSeasons({ id: '11' }), request);
  await request;
  host.refreshPlayerSeasons();
  assert.equal(host.playerSeasons({ id: '33' }), request);
  assert(host.seasonRequests.get('33').expires >= start + 60000);
  assert.deepEqual(requests, ['11']);
  host.seasonRequests.get('11').expires = Date.now() - 1;
  await host.playerSeasons({ id: '33' });
  assert.equal(host.playerSeasons({ id: '11' }), host.playerSeasons({ id: '33' }));
  const failed = host.playerSeasons({ id: '99' });
  assert.deepEqual(await failed, { rows: [], partial: true });
  assert.equal(host.playerSeasons({ id: '99' }), failed);
  assert.deepEqual(requests, ['11', '33', '99']);
});

test('details and the episode picker show the Core album reservation for 欺骗神明！', async () => {
  const first = { id: '7714832793766743065', title: '欺骗神明！', number: 1, episodes: 571 };
  const second = { id: '7716040035484568600', title: '欺骗神明！第二季', number: 2, episodes: 0 };
  const target = { id: first.id };
  const host = Object.assign(Object.create(Hongguo.prototype), {
    playerTarget: target,
    window: {},
    seasonTitle: parse,
    lvguo: {
      directoryFor: async () => ({ id: first.id, title: first.title, count: first.episodes, multiSeason: true, relatedAlbumId: '7716040172667685950' }),
      seriesSeasons: async () => [first, second],
    },
    library: { reservationState: async () => 'login' },
    invoke: async name => {
      if (name === 'get-public-details') return { success: false };
      assert.equal(name, 'yytv-related-works');
      return { code: 0, data: [{ show_type: 547, video_data: [{
        series_id: second.id, title: second.title, season_index: 2, content_type: 1007,
        subscribe_item: { item_id: second.id },
      }] }] };
    },
  });
  const { rows } = await host.playerAction('seasons');
  assert.deepEqual(rows.map(row => row.id), [first.id]);
  const detail = await host.seasonReservationInfo(first.id);
  assert.equal(detail.id, second.id);
  assert.equal(detail.title, second.title);
  assert.equal(detail.season, 2);
  assert.equal(detail.status, 'login');
  assert.deepEqual(await host.playerAction('season-reservation'), detail);
});

test('browsing a season is read-only and playback requires a verified season and a specific playable episode', async () => {
  const target = { id: '11', episode: 9 };
  const host = Object.assign(Object.create(Hongguo.prototype), { playerTarget: target, window: {} });
  const actions = [], messages = [];
  const data = { series_id: '33', series_title: '示例短剧第3季', episodes: [{ vid_index: 1, vid: '3101', locked: true }, { vid_index: 2, vid: '3102' }, { vid_index: 3, vid: '3103' }] };
  let searches = 0;
  host.loadVerifiedSeasons = async () => { searches++; return { rows: [{ id: '11' }, { id: '33' }] }; };
  host.send = payload => messages.push(payload);
  host.invoke = async (...args) => {
    actions.push(args);
    if (args[0] === 'yytv-season-episodes') return { episodes: data.episodes, completedEpisodes: [2] };
    if (args[0] === 'search-resolve') return { success: true, data };
    if (args[0] === 'play-series') return { success: true };
    assert.fail('unexpected action');
  };
  await host.playerAction('seasons');
  assert.equal(await host.playerAction('season-episodes', '44'), null);
  assert.equal(await host.playerAction('season-episode', { seriesId: '44', episode: 3 }), null);
  assert.equal(await host.playerAction('season', '33'), null);
  const directory = await host.playerAction('season-episodes', '33');
  assert.deepEqual(directory.episodes.map(({ index }) => index), [1, 2, 3]);
  assert.deepEqual(directory.completedEpisodes, [2]);
  assert.deepEqual(actions, [['yytv-season-episodes', '33']]);
  assert.equal(host.playerTarget, target);
  assert.deepEqual(messages, []);
  assert.equal(searches, 1);
  await assert.rejects(host.playerAction('season-episode', { seriesId: '33', episode: 0 }), /无效/);
  assert.equal(await host.playerAction('season-episode', { seriesId: '33', episode: 1 }), null);
  assert.equal((await host.playerAction('season-episode', { seriesId: '33', episode: 3 })).success, true);
  assert.deepEqual(actions.filter(([name]) => name === 'play-series'), [['play-series', { seriesId: '33', vidIndex: 3, resume: false }]]);
  assert.equal(messages[0].episode, 3);
});

test('official group IDs keep separate adaptations of 全球死考 out of season lists', async () => {
  const work = '全球死考：刚下刑场你让我去考试';
  const first = '7675400266065136665', second = '7680524320346475582';
  const other = '7697459724635098174', independent = '7669257255384009752';
  const group = '7679071746556693528';
  const facts = new Map([
    [first, publicDetail(first, work + '第一季', group)],
    [second, publicDetail(second, work + '第二季', group)],
    [other, publicDetail(other, work + '第一季', '7703077109895269401')],
    [independent, publicDetail(independent, work, null)],
  ]);
  const hits = [];
  const pages = [
    { success: true, hasMore: true, results: [entry(other, work + '第一季'), entry(independent, work.replace('：', ':'))] },
    { success: true, hasMore: false, results: [entry(second, work + '第二季'), entry(second, work + '第二季')] },
  ];
  const parseChinese = title => parse(title.replace('第一季', '第1季').replace('第二季', '第2季'));
  const options = {
    detail: facts.get(first), seasonTitle: parseChinese,
    search: async (_query, page) => { hits.push(page); return pages[page - 1]; },
    publicDetails: async key => facts.get(key),
  };
  const result = await findVerifiedSeasons({ id: first, title: work + '第一季' }, options);
  assert.deepEqual(hits, [1, 2]);
  assert.equal(result.partial, false);
  assert.deepEqual(result.rows.map(row => row.id), [first, second]);
  assert.equal(adjacentSeason(result.rows, first).id, second);
  assert.equal(adjacentSeason([...result.rows, { id: '7', season: 2 }], first), null);
  assert.equal(parseSeason('某短剧故事2026', parse).explicit, false);
});

test('a standalone drama stays separate and unavailable or mismatched detail never verifies a season', async () => {
  const work = '示例剧集';
  const current = { id: '123', title: work };
  const options = {
    seasonTitle: parse,
    search: async () => ({ success: true, hasMore: false, results: [entry('456', work + '2')] }),
    publicDetails: async () => publicDetail('457', work + '2', '444'),
  };
  const independent = await findVerifiedSeasons(current, {
    ...options, detail: publicDetail('123', work, null),
    search: async () => assert.fail('a standalone title needs no name search'),
  });
  assert.deepEqual(independent, { rows: [{ id: '123', title: work, season: 1 }], partial: false });
  const mismatch = await findVerifiedSeasons(current, { ...options, detail: publicDetail('123', work, '444') });
  assert.deepEqual(mismatch, { rows: independent.rows, partial: true });
  const unavailable = await findVerifiedSeasons(current, { ...options, detail: { success: false } });
  assert.deepEqual(unavailable, mismatch);
});

test('the season list includes linked aliases and excludes pending seasons and other groups', async () => {
  const group = '444';
  const facts = new Map([
    ['101', publicDetail('101', '莞城往事：八十五块闯出亿万身家', group)],
    ['102', publicDetail('102', '莞城往事：我的房东叫红姐第2季', group)],
    ['103', publicDetail('103', '莞城往事：我的房东叫红姐第3季', group)],
    ['104', { ...publicDetail('104', '莞城往事：八十五块闯出亿万身家第4季', group), cover: 'https://example.com/s4.jpg' }],
    ['105', publicDetail('105', '莞城往事：八十五块闯出亿万身家第5季', group)],
    ['106', publicDetail('106', '莞城往事：我的房东叫红姐第6季', group)],
    ['950', publicDetail('950', '莞城往事：我的房东叫红姐第5季', '555')],
  ]);
  const seen = [];
  const result = await findVerifiedSeasons({ id: '103', title: facts.get('103').series_title }, {
    seasonTitle: parse, detail: facts.get('103'),
    relatedSeasons: async () => ['101', '102', '104', '105', '106', '950'].map(seriesId => ({
      seriesId, season: seriesId === '950' ? 5 : Number(seriesId) - 100, pending: seriesId === '106', playable: true,
      cover: seriesId === '105' ? 'http://example.com/insecure.jpg' : 'https://example.com/related.jpg', total: 48,
    })),
    search: async () => ({ success: true, hasMore: false, results: [...facts.values(),
      { ...publicDetail('105', '莞城往事：我的房东叫红姐第5季', group), cover: 'https://example.com/s5.jpg' },
    ] }),
    publicDetails: async key => { seen.push(key); return facts.get(key); },
  });
  assert.deepEqual(result.rows.map(({ id, season }) => [id, season]), [
    ['101', 1], ['102', 2], ['103', 3], ['104', 4], ['105', 5],
  ]);
  assert.equal(seen.includes('106'), false);
  assert.equal(result.rows.find(row => row.id === '102').cover, 'https://example.com/related.jpg');
  assert.equal(result.rows.find(row => row.id === '104').cover, 'https://example.com/s4.jpg');
  const fifth = result.rows.find(row => row.id === '105');
  assert.equal(fifth.seriesId, '105');
  assert.equal(fifth.cover, 'https://example.com/s5.jpg');
  assert.equal(fifth.total, 48);
  assert.deepEqual(adjacentSeason(result.rows, '103'), result.rows[3]);
});

test('the global download drawer gets only display fields from short-drama tasks', () => {
  const task = { id: 'abc', title: '第一集', status: 'downloading', progress: 12, savePath: '/private', writer: {} };
  assert.deepEqual(normalizeDownloads([task]), [{ id: 'abc', title: '第一集', status: 'downloading', progress: 12, error: '' }]);
});

test('completed episodes require an actual ending and older records confirm only the saved finale', () => {
  assert.equal(didFinishEpisode(2, 60, { duration: 60, ended: true }), true);
  assert.equal(didFinishEpisode(2, 60, { duration: 60, ended: false }), false);
  assert.equal(didFinishEpisode(2, 30, { duration: 60, ended: true }), false);
  assert.deepEqual(episodeCompletions({ completedEpisode: 42, vid_index: 35 }), [42]);
  assert.deepEqual(episodeCompletions({ completedEpisode: 42, yytvCompletedEpisodes: [2, 2, 42, 0] }), [2, 42]);
});

test('the finale preloads only the next season and playback consumes its prepared media', async () => {
  const target = { id: '11', episode: 20, recommendation: true };
  const rows = [{ id: '11', season: 1 }, { id: '22', season: 2 }, { id: '33', season: 3 }];
  const directory = [1, 2].map(vid_index => ({ vid_index, vid: String(220 + vid_index) }));
  const media = { child: {}, codec: 'h264', quality: '720p' };
  const requests = [];
  const host = Object.assign(Object.create(Hongguo.prototype), {
    playerTarget: target, playerQuality: '720p', player: { codec:'h264', fixed1080:false }, window: {},
    playerSeasons: async () => ({ rows, partial: false }),
    lvguo: { child: media.child, prepare: async (vid, quality, _signal, options) => {
      requests.push([vid, quality, options]);
      return media;
    } },
    invoke: async (name, value) => {
      if (name === 'play-series') {
        assert.deepEqual(value, { seriesId: '22', vidIndex: 1, resume: false, recommendation: true });
        host.playerTarget = { id: value.seriesId, episode: value.vidIndex };
        return { success: true };
      }
      assert.equal(value, '22');
      if (name === 'yytv-season-episodes') return { episodes: directory, completedEpisodes: [] };
      if (name === 'search-resolve') return { success: true, data: { series_id: value, series_title: '示例第2季', episodes: directory } };
      assert.equal(name, 'yytv-episode-completions');
      return [];
    },
    send: () => {},
  });
  const warm = host.prepareSeasonHandoff(target, 20);
  assert.equal(host.prepareSeasonHandoff(target, 20), warm);
  await warm;
  assert.deepEqual(requests, [['221', '720p', { prefetch: true, codec:'h264', exact1080:false, exact720: true }]]);
  assert.equal(host.playerTarget, target);
  await host.advanceSeason(target);
  const signal = new AbortController().signal;
  assert.equal(await host.preparePlayerMedia('221', '720p', signal, { prefetch: false, codec:'h264', exact720: true }), media);
  assert.equal(requests.length, 1);
  assert.equal(host.seasonHandoff, null);
});

test('season autoplay starts while completion runs and skips a next season that is already watched', async () => {
  const target = { id: '11' };
  let record;
  const recorded = new Promise(resolve => { record = resolve; });
  const started = [];
  const host = Object.assign(Object.create(Hongguo.prototype), {
    playerTarget: target, window: {},
    playerSeasons: async () => ({ rows: [{ id: '11', season: 1 }, { id: '22', season: 2 }, { id: '33', season: 3 }], partial: false }),
    resolveSeries: async seriesId => ({ seriesId, episodes: [{ index: 1, locked: false }, { index: 2, locked: false }] }),
    recordSeasonCompletion: () => recorded,
    playResolved: async (_target, detail, episode) => {
      started.push([detail.seriesId, episode]);
      return { success: true };
    },
    invoke: async (name, seriesId) => {
      assert.equal(name, 'yytv-episode-completions');
      return seriesId === '22' ? [1, 2] : [1];
    },
  });
  const handoff = host.handleEpisodeCompletion('11', 20);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [['33', 2]]);
  } finally { record(); }
  await handoff;
  host.autoplayEnabled = false;
  assert.equal(host.prepareSeasonHandoff(target, 20), undefined);
});

test('marking a short drama complete covers its current episode list and undo preserves real viewing', () => {
  const series = { total: 4, episodes: [1, 2, 3, 4].map(vid_index => ({ vid_index, locked: vid_index === 4 })) };
  const watched = { vid_index: 2, currentTime: 19, watched: true, updatedAt: 123, yytvCompletedEpisodes: [1] };
  const manual = setManualCompletion(series, watched, true);
  assert.deepEqual(seriesCompletion(series, manual), { episodes: [1, 2, 3, 4], markedWatched: true, total: 4 });
  assert.equal(manual.vid_index, 2);
  assert.equal(manual.currentTime, 19);
  assert.equal(manual.updatedAt, 123);
  assert.deepEqual(setManualCompletion(series, manual, false), watched);

  const extended = { total: 5, episodes: [...series.episodes, { vid_index: 5 }] };
  assert.deepEqual(seriesCompletion(extended, manual), { episodes: [1, 2, 3, 4], markedWatched: false, total: 5 });
  const markOnly = setManualCompletion(series, undefined, true);
  assert.equal(markOnly.watched, undefined);
  assert.equal(markOnly.vid_index, undefined);
  assert.equal(setManualCompletion(series, markOnly, false), undefined);
  assert.throws(() => setManualCompletion({ episodes: [] }, undefined, true), /先加载/);
});

test('first episode picker uses the playing directory while cloud favorites are pending', async () => {
  const host = Object.create(Hongguo.prototype);
  host.window = {};
  host.playerTarget = { id: '11' };
  host.player = { series: { ...entry('11', '测试'), episodes: [{ vid_index: 1, vid: '123' }, { vid_index: 2, locked: true }] } };
  const cloud = Promise.withResolvers();
  host.library = { data: () => cloud.promise };
  host.invoke = async channel => { assert.equal(channel, 'yytv-episode-completions'); return [1]; };
  const favorite = host.playerAction('favorite-state');
  const data = await host.playerAction('context');
  assert.deepEqual(data.completedEpisodes, [1]);
  assert.deepEqual(data.episodes.map(row => [row.index, row.locked]), [[1, false], [2, true]]);
  host.playerTarget = { id: '22' };
  cloud.resolve({ signedIn: true, rows: [{ id: '11' }] });
  assert.equal(await favorite, null);
});

test('season warmup shares the in-flight lookup, retries failed candidates and skips feed playback', async () => {
  const host = Object.create(Hongguo.prototype);
  host.window = {};
  host.playerTarget = { id: '11', recommendation: true };
  let loads = 0, checks = 0;
  host.loadVerifiedSeasons = async () => { loads++; return { rows: [{ id: '11', season: 1 }] }; };
  host.findSeasonReservation = async () => {
    if (++checks === 1) throw Error('offline');
    return { seriesId: '22' };
  };
  await host.playerAction('prepare-seasons', '11');
  host.playerTarget.recommendation = false;
  await host.playerAction('prepare-seasons', '33');
  assert.equal(loads, 0);
  await assert.rejects(host.playerAction('prepare-seasons', '11'), /offline/);
  const [, candidate] = await Promise.all([host.playerAction('prepare-seasons', '11'), host.upcomingSeason('11')]);
  assert.equal(candidate.seriesId, '22');
  assert.equal(loads, 1);
  assert.equal(checks, 2);
});
