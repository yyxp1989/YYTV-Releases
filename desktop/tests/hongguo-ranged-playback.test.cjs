const assert = require('node:assert/strict');
const { createCipheriv } = require('node:crypto');
const test = require('node:test');
const { openRangedMp4 } = require('../hongguo/ranged-mp4.cjs');
const { playbackModel, playbackAddresses, playbackRows } = require('../hongguo/play-model.cjs');

test('play models accept keyed and unwrapped variants without selecting another episode', () => {
  const vid = '765432109876543210';
  const row = { main_url: 'primary', backup_url_2: 'second', BackupPlayUrl: ['third', 'primary'],
    backup_url_list: { backup: 'fourth' }, video_meta: '{"codec_type":"hevc"}', encrypt_info: '{"encrypt":1}' };
  const model = { video_list: JSON.stringify([JSON.stringify(row)]) };
  const wrapped = { data: { 1004: { [vid]: { video_model: JSON.stringify(model) } } } };
  assert.deepEqual(playbackModel(wrapped, vid), model);
  assert.deepEqual(playbackModel({ data: { video_model_data: { [vid]: model } } }, vid), model);
  assert.deepEqual(playbackModel({ data: { video_model: model } }, vid), model);
  assert.equal(playbackModel(wrapped, '123456'), null);
  assert.equal(playbackModel({ data: { item_id: '123456', video_model: model } }, vid), null);
  const [normalized] = playbackRows(model.video_list);
  assert.equal(normalized.video_meta.codec_type, 'hevc');
  assert.equal(normalized.encrypt_info.encrypt, 1);
  assert.deepEqual(playbackAddresses(normalized), ['primary', 'second', 'third', 'fourth']);
});

const word = number => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(number);
  return bytes;
};
const box = (type, ...parts) => Buffer.concat([word(8 + parts.reduce((sum, bytes) => sum + bytes.length, 0)), Buffer.from(type), ...parts]);

function fixture() {
  const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  const iv = Buffer.from('1234567890abcdef0000000000000000', 'hex');
  const header = box('ftyp', Buffer.from('isom'), word(0));
  const before = Buffer.alloc(512 * 1024 - header.length - 16);
  const sample = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdef');
  const cipher = createCipheriv('aes-128-ctr', key, iv);
  const encrypted = Buffer.concat([sample.subarray(0, 2), cipher.update(sample.subarray(2, 19)),
    sample.subarray(19, 22), cipher.update(sample.subarray(22))]);
  const subsamples = Buffer.alloc(14);
  subsamples.writeUInt16BE(2, 0);
  subsamples.writeUInt16BE(2, 2);
  subsamples.writeUInt32BE(17, 4);
  subsamples.writeUInt16BE(3, 8);
  subsamples.writeUInt32BE(sample.length - 22, 10);
  const tenc = Buffer.alloc(24);
  tenc[6] = 1;
  tenc[7] = 8;
  const stsd = box('stsd', word(0), word(1), box('encv', Buffer.alloc(78),
    box('sinf', box('frma', Buffer.from('avc1')), box('schm', word(0), Buffer.from('cenc')), box('schi', box('tenc', tenc)))));
  const offset = header.length + 8 + before.length;
  const stbl = box('stbl', stsd,
    box('stsz', word(0), word(sample.length), word(1)), box('stco', word(0), word(1), word(offset)),
    box('stsc', word(0), word(1), word(1), word(1), word(1)),
    box('senc', word(2), word(1), iv.subarray(0, 8), subsamples));
  const input = Buffer.concat([header, box('mdat', before, encrypted, Buffer.alloc(700000)),
    box('moov', box('trak', box('mdia', box('minf', stbl))))]);
  return { input, sample, key, offset };
}

test('CENC ranges preserve offsets and join across blocks and encrypted subsamples', async () => {
  const { input, sample, key, offset } = fixture();
  const signal = new AbortController().signal;
  let downloaded = 0;
  const source = await openRangedMp4(async (start, end) => {
    const data = Buffer.from(input.subarray(start, end + 1));
    downloaded += data.length;
    return { data, size: input.length };
  }, key.toString('hex'), { signal, maxBytes: 3 * 1024 * 1024 });
  assert.equal(source.size, input.length);
  assert.ok(downloaded < input.length);
  const chunks = [];
  for await (const chunk of source.stream(offset + 3, offset + sample.length - 1, signal)) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), sample.subarray(3));
  const fileIndex = [];
  for await (const chunk of source.stream(input.length - 500, input.length - 1, signal)) fileIndex.push(chunk);
  const rewritten = Buffer.concat(fileIndex);
  assert.ok(rewritten.includes(Buffer.from('avc1')));
  assert.ok(!rewritten.includes(Buffer.from('senc')));
  assert.ok(!rewritten.includes(Buffer.from('sinf')));
});

test('invalid CENC range metadata falls back before exposing a playable stream', async () => {
  const { input, key } = fixture();
  const signal = new AbortController().signal;
  await assert.rejects(openRangedMp4(async (start, end) => ({
    data: Buffer.from(input.subarray(start, end + 1)), size: input.length + (start === 0 ? 0 : 1),
  }), key.toString('hex'), { signal, maxBytes: 3 * 1024 * 1024 }), { code: 'MP4_RANGE_UNSUPPORTED' });
});
