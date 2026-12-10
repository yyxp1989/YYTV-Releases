const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseEpisodeDirectory } = require('../hongguo/episode-directory.cjs');

// The V5 detail response preserves 19-digit ids as strings before this parser runs.
const detail = {
  series_id: '9007199254740993',
  series_title: '测试短剧',
  series_cover: 'series-cover',
  video_list: [
    { vid: '9007199254740995', vid_index: '2', title: '正片', duration: 67, episode_cover: 'episode-cover' },
    { vid: '9007199254740994', vid_index: 1, locked: true },
  ],
};

test('episode directory supports all three response layouts and preserves precise IDs', () => {
  const sid = '9007199254740993';
  for (const data of [
    { video_data: detail },
    { [sid]: { video_data: detail } },
    { video_detail_data: { [sid]: { video_data: detail } } },
  ]) {
    const list = parseEpisodeDirectory({ code: 0, data }, sid);
    assert.equal(list.series_id, sid);
    assert.deepEqual(list.episodes.map(row => [row.vid, row.vid_index, row.title, row.cover]), [
      ['9007199254740994', 1, '第1集', 'series-cover'],
      ['9007199254740995', 2, '正片', 'episode-cover'],
    ]);
    assert.equal(list.episodes[0].locked, true);
    assert.equal(list.episodes[1].duration, 67);
  }
});

test('safe-integer ids keep the same shape as preserved strings', () => {
  const list = parseEpisodeDirectory({ code: '0', data: { video_data: {
    video_list: [{ vid: 7697465535398677, vid_index: 2 }, { vid: 42, vid_index: 1 }],
  } } }, '1');
  assert.deepEqual(list.episodes.map(row => row.vid), ['42', '7697465535398677']);
});

test('malformed rows are skipped and missing indices preserve original row positions', () => {
  const video_list = [
    { vid: 'opaque-value' },
    { vid: '12' },
    { vid: '12', vid_index: 3 },
    { vid: '14', vid_index: 2 },
    { vid: ['15'] },
    { vid: '16', vid_index: 0 },
  ];
  const list = parseEpisodeDirectory({ code: '0', data: { video_data: { video_list } } }, '1');
  assert.deepEqual(list.episodes.map(row => [row.vid, row.vid_index]), [['12', 2], ['16', 6]]);
});

test('missing, unusable, and different-series responses fail closed', () => {
  const parse = video_data => parseEpisodeDirectory({ code: 0, data: { video_data } }, '1');
  assert.throws(() => parse(undefined), /缺少分集列表/);
  assert.throws(() => parse({ video_list: [{ vid: 'opaque' }] }), /没有可用编号/);
  assert.throws(() => parse({ series_id: '2', video_list: [{ vid: '11' }] }), /剧集不一致/);
  assert.throws(() => parse({ video_list: [{ vid: '11', series_id: '2' }] }), /剧集不一致/);
  assert.throws(() => parseEpisodeDirectory({ code: 110, data: {} }, '1'), /暂不可用/);
});
