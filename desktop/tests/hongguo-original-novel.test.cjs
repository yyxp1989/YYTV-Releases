const { test } = require('node:test');
const assert = require('node:assert/strict');
const { originalNovel } = require('../hongguo-original-novel.cjs');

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
