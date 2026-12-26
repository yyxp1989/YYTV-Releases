const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findUpcomingSeason } = require('../hongguo-account-actions.cjs');

const title = '全球死考：刚下刑场你让我去考试';
const seasons = [{ id: '10001', title: title + '一季', season: 1 }, { id: '10002', title: title + '二季', season: 2 }];
const work = (series_id, season_index, pending = false) => ({
  series_id, season_index, content_type: pending ? 1007 : 1004,
  title: title + ['','一季', '二季', '三季'][season_index],
  ...(pending ? { subscribe_item: { item_id: series_id } } : {}),
});
const plan = (...video_data) => ({ code: 0, data: [{ show_type: 547, video_data }] });

test('an unlisted upcoming season must attach to the verified series and survive identical titles', async () => {
  const related = {
    '10002': plan(work('10001', 1), work('10003', 3, true), work('20003', 3)),
    '10001': plan(work('10002', 2), work('10003', 3, true)),
    '10003': plan(work('10001', 1), work('10002', 2)),
  };
  const next = () => findUpcomingSeason('10002', seasons, {
    fetchRelated: async id => related[id],
    publicDetails: async id => ({ success: true, series_id: id, series_group_id: id === '10003' ? null : '90001' }),
  });
  assert.equal((await next()).itemId, '10003');
  related['10003'] = plan(work('20001', 1), work('20002', 2), work('10002', 2));
  assert.equal(await next(), null);
  related['10003'] = plan(work('10002', 2));
  related['10002'] = plan(work('10001', 1), work('10003', 3, true), work('20003', 3, true));
  assert.equal(await next(), null);
});

test('uses the verified previous season when related works contains many first seasons of other adaptations', async () => {
  const otherFirstSeasons = Array.from({ length: 6 }, (_, i) => work(String(20001 + i), 1));
  const pending = work('10003', 3, true);
  const related = {
    '10002': plan(work('10001', 1), pending, ...otherFirstSeasons),
    '10001': plan(work('10002', 2), pending),
    '10003': plan(work('10001', 1), work('10002', 2)),
  };
  const checked = [];
  const lookup = () => findUpcomingSeason('10002', seasons, {
    fetchRelated: async id => related[id],
    publicDetails: async id => {
      checked.push(id);
      return id === '10003' ? null : { success: true, series_id: id, series_group_id: '90001' };
    },
  });
  assert.equal((await lookup()).itemId, '10003');
  assert.equal(checked.some(id => id.startsWith('2')), false);
  related['10003'] = plan(otherFirstSeasons[0], work('10002', 2));
  assert.equal(await lookup(), null, 'a reverse link to the verified previous season is still required');
});

test('renamed seasons are verified by group and episode IDs even when title search found only the current season', async () => {
  const current = { id: '10002', title: '公路求生榜一说她要走到公路尽头第二季', season: 2 };
  const previous = { ...work('10001', 1), title: '公路求生榜一说他要走到公路尽头' };
  const upcoming = { ...work('10003', 3, true), title: '公路求生榜一说他要走到公路尽头第三季' };
  const airedCurrent = { ...work(current.id, 2), title: current.title };
  const related = {
    [current.id]: plan(previous, upcoming),
    [previous.series_id]: plan(airedCurrent, upcoming),
    [upcoming.series_id]: plan(previous, airedCurrent),
  };
  const next = () => findUpcomingSeason(current.id, [current], {
    fetchRelated: async id => related[id],
    publicDetails: async id => id === upcoming.series_id ? null
      : { success: true, series_id: id, series_group_id: '90001' },
  });
  assert.equal((await next()).itemId, upcoming.series_id);
  related[upcoming.series_id] = plan(work('20001', 1), airedCurrent);
  assert.equal(await next(), null);
});

test('an official matching group permits a first-season sequel, while a different group blocks it', async () => {
  const current = seasons[0];
  let nextGroup = '90001';
  const lookup = () => findUpcomingSeason(current.id, [current], {
    albumSeasons: seasons.map(row => ({ id: row.id, number: row.season })),
    fetchRelated: async () => plan(work('10002', 2, true)),
    publicDetails: async id => ({ success: true, series_id: id, series_group_id: id === current.id ? '90001' : nextGroup }),
  });
  assert.equal((await lookup()).itemId, '10002');
  nextGroup = '90002';
  assert.equal(await lookup(), null);
});

test('with no public group the album must identify both seasons without conflicts', async () => {
  const current = seasons[0];
  const first = { id: current.id, number: 1 };
  const second = { id: '10002', number: 2 };
  const lookup = albumSeasons => findUpcomingSeason(current.id, [current], {
    albumSeasons,
    fetchRelated: async () => plan(work(second.id, 2, true)),
    publicDetails: async () => ({ success: false }),
  });
  assert.equal((await lookup([first, second])).itemId, second.id);
  assert.equal(await lookup([second]), null);
  assert.equal(await lookup([first, { ...second, id: '20002' }]), null);
  assert.equal(await lookup([first, second, { ...second, id: '20002' }]), null);
  assert.equal(await lookup([first, second, { ...second, number: 3 }]), null);
});
