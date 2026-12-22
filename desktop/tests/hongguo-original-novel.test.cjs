const { test } = require('node:test');
const assert = require('node:assert/strict');
const { originalNovel } = require('../hongguo-original-novel.cjs');
const { Hongguo } = require('../hongguo.cjs');

test('verified drama IDs keep their original book when the web synopsis omits it', () => {
  assert.deepEqual(originalNovel('7666404568275635224', {}, ''), {
    title: '持械入宋', author: '茶根儿', fanqieId: '7616151491132279832',
  });
  const song = { title: '持械入宋', author: '茶根儿', fanqieId: '7616151491132279832' };
  assert.deepEqual(originalNovel('7704532495357725721', {}, ''), song);
  assert.deepEqual(originalNovel('999', {
    success: true, series_id: '999', series_group_id: '7676739369444576281',
  }, ''), song);
  assert.deepEqual(originalNovel('7695285789386624025', {}, ''), {
    title: '全民躲猫猫：疯批美人她满级天眼', author: '油炸雪梨', fanqieId: '7615645509008493593',
  });
  const work = { title: '全球死考：刚下刑场你让我去考试', author: '我爱吃猫片哇', fanqieId: '7623686597409508376' };
  assert.deepEqual(originalNovel('7697459724635098174', {}, ''), work);
  assert.deepEqual(originalNovel('7683384784147450905', {}, ''), work);
});

test('inherit verified original books only for an official group belonging to the requested drama', () => {
  const detail = { success: true, series_id: '999', series_group_id: '7680171385125096473' };
  assert.equal(originalNovel('999', detail, '').fanqieId, '7615645509008493593');
  assert.equal(originalNovel('998', detail, ''), undefined);
  assert.equal(originalNovel('999', { ...detail, success: false }, ''), undefined);
});

test('uses explicit novel credits for other dramas without inventing an official book ID', () => {
  assert.deepEqual(originalNovel('123', {}, '改编自：番茄小说《在她掌中沦陷》，作者：雾起鹿鸣。'),
    { title: '在她掌中沦陷', author: '雾起鹿鸣' });
  assert.deepEqual(originalNovel('123', {}, '改编自番茄小说 IP 云九九原著《暗恋我十年不说？幸好有弹幕剧透！》。'),
    { title: '暗恋我十年不说？幸好有弹幕剧透！', author: '云九九' });
  assert.deepEqual(originalNovel('123', {}, '原著小说为《奔跑的少年》。'), { title: '奔跑的少年' });
  assert.equal(originalNovel('123', { series_title: '全球死考' }, '夜林戏称这个新副本叫《全球死考》。'), undefined);
  assert.equal(originalNovel('123', {}, '改编自漫画《某部漫画》。'), undefined);
});

test('short-drama metadata merges names with roles and keeps verified novel and popularity fields', async () => {
  const core = {
    intro: '短剧简介。',
    originalBook: '改编自番茄小说《奔跑的少年》',
    author: '原著作者',
    cast: [{ name: '演员甲', role: '角色甲' }, { name: '主创甲', role: '导演' }],
    actors: ['演员甲'],
    heat: ' 4502万 ',
    rating: '9.6分',
    plays: 14027639,
  };
  const website = {
    success: true,
    series_id: '123',
    description: '原著小说为《奔跑的少年》。',
    cast: ['演员甲', '演员乙'],
  };
  const host = Object.assign(Object.create(Hongguo.prototype), {
    lvguo: { directoryFor: async () => core },
    invoke: async () => website,
  });
  const result = await host.dramaMetadata('123');
  assert.deepEqual(result.credits, [
    { name: '演员甲', role: '角色甲' }, { name: '主创甲', role: '导演' }, { name: '演员乙', role: '' },
  ]);
  assert.deepEqual(result.originalNovel, { title: '奔跑的少年', author: '原著作者' });
  assert.deepEqual([result.heat, result.rating, result.plays], ['4502万', 9.6, 14027639]);
  website.description = '原著小说为《另一本书》。';
  assert.equal((await host.dramaMetadata('123')).originalNovel.author, undefined);
  host.lvguo.directoryFor = async () => null;
  website.rating = 8.9;
  const reader = await host.dramaMetadata('123');
  assert.deepEqual(reader.cast, ['演员甲', '演员乙']);
  assert.deepEqual([reader.heat, reader.rating, reader.plays], ['', 8.9, undefined]);
});

test('short-drama metadata uses the verified series status and the number of aired episodes', async () => {
  const seriesId = '7718365126574754878';
  const website = { success: true, series_id: seriesId, episode_label: '全100集',
    aired_episode_count: 100, series_status: 0 };
  const host = Object.assign(Object.create(Hongguo.prototype), {
    lvguo: { directoryFor: async () => ({ count: 50 }) },
    invoke: async () => website,
  });
  const ongoing = await host.dramaMetadata(seriesId);
  assert.equal(ongoing.completionStatus, 'ongoing');
  assert.equal(ongoing.episodeCount, 100);

  website.series_status = 1;
  assert.equal((await host.dramaMetadata(seriesId)).completionStatus, 'completed');

  for (const status of [2, null, undefined]) {
    website.series_status = status;
    assert.equal((await host.dramaMetadata(seriesId)).completionStatus, 'unknown');
  }
  website.series_id = '7712886624752782398';
  website.series_status = 1;
  const fallback = await host.dramaMetadata(seriesId);
  assert.equal(fallback.completionStatus, 'unknown');
  assert.equal(fallback.episodeCount, 50);
});
