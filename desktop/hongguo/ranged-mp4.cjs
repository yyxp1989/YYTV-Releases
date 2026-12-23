const { createDecipheriv } = require('node:crypto');

const BLOCK = 512 * 1024;
const MAX_INDEX = 4 * 1024 * 1024;
const MAX_SAMPLES = 120000;
const MAX_SPANS = 300000;
const MAX_BLOCKS = 8;

function requireLayout(condition) {
  if (!condition) throw Object.assign(new Error('此视频需要完整下载后播放'), { code: 'MP4_RANGE_UNSUPPORTED' });
}

function header(data, offset, limit) {
  requireLayout(offset + 8 <= data.length);
  let size = data.readUInt32BE(offset);
  let length = 8;
  if (size === 1) {
    requireLayout(offset + 16 <= data.length);
    size = Number(data.readBigUInt64BE(offset + 8));
    length = 16;
  } else if (!size) size = limit - offset;
  requireLayout(Number.isSafeInteger(size) && size >= length && offset + size <= limit);
  return { type: data.toString('latin1', offset + 4, offset + 8), offset, body: offset + length, end: offset + size };
}

function boxes(data, start = 0, end = data.length) {
  const result = [];
  for (let at = start; at < end;) {
    const box = header(data, at, end);
    result.push(box);
    at = box.end;
  }
  return result;
}

function sampleLayout(data, table, media) {
  const children = boxes(data, table.body, table.end);
  const find = type => children.find(box => box.type === type);
  const descriptions = find('stsd');
  requireLayout(descriptions && descriptions.body + 8 <= descriptions.end);
  const entries = boxes(data, descriptions.body + 8, descriptions.end);
  const protectedEntries = entries.filter(entry => ['encv', 'enca'].includes(entry.type));
  if (!protectedEntries.length) {
    requireLayout(!find('senc'));
    return null;
  }
  requireLayout(entries.length === 1 && !children.some(box => ['sgpd', 'sbgp'].includes(box.type)
    && data.toString('latin1', box.body + 4, Math.min(box.body + 8, box.end)) === 'seig'));
  const [description] = protectedEntries;
  const video = description.type === 'encv';
  const extra = description.body + (video ? 78 : 28);
  requireLayout(extra <= description.end && (video || data.readUInt16BE(description.body + 8) === 0));
  const protection = boxes(data, extra, description.end).find(box => box.type === 'sinf');
  requireLayout(protection);
  const details = boxes(data, protection.body, protection.end);
  const format = details.find(box => box.type === 'frma');
  const scheme = details.find(box => box.type === 'schm');
  const settings = details.find(box => box.type === 'schi');
  requireLayout(format?.end === format?.body + 4 && scheme && scheme.body + 8 <= scheme.end && settings);
  requireLayout(data.toString('latin1', scheme.body + 4, scheme.body + 8) === 'cenc');
  const codec = data.toString('latin1', format.body, format.end);
  requireLayout((video ? ['avc1', 'avc3', 'hvc1', 'hev1'] : ['mp4a']).includes(codec));
  const tenc = boxes(data, settings.body, settings.end).find(box => box.type === 'tenc');
  requireLayout(tenc && tenc.body + 24 === tenc.end && data.readUInt32BE(tenc.body) === 0
    && data[tenc.body + 5] === 0 && data[tenc.body + 6] === 1);
  const ivSize = data[tenc.body + 7];
  requireLayout(ivSize === 8 || ivSize === 16);

  const sizes = find('stsz');
  const chunks = find('stco') || find('co64');
  const layout = find('stsc');
  const encryption = find('senc');
  requireLayout(sizes && sizes.body + 12 <= sizes.end && chunks && layout && encryption);
  const fixedSize = data.readUInt32BE(sizes.body + 4);
  const sampleCount = data.readUInt32BE(sizes.body + 8);
  requireLayout(sampleCount > 0 && sampleCount <= MAX_SAMPLES && sizes.body + 12 + (fixedSize ? 0 : sampleCount * 4) === sizes.end);
  const chunkWidth = chunks.type === 'co64' ? 8 : 4;
  function entryCount(box, width) {
    requireLayout(box.body + 8 <= box.end);
    const count = data.readUInt32BE(box.body + 4);
    requireLayout(count > 0 && count <= sampleCount && box.body + 8 + count * width === box.end);
    return count;
  }
  const chunkCount = entryCount(chunks, chunkWidth);
  const rowCount = entryCount(layout, 12);
  const rows = [];
  for (let i = 0; i < rowCount; i++) {
    const at = layout.body + 8 + i * 12;
    const first = data.readUInt32BE(at);
    const count = data.readUInt32BE(at + 4);
    requireLayout(first > (rows.at(-1)?.first || 0) && first <= chunkCount && count > 0
      && data.readUInt32BE(at + 8) === 1);
    rows.push({ first, count });
  }
  requireLayout(rows[0].first === 1 && encryption.body + 8 <= encryption.end);
  const flags = data.readUInt32BE(encryption.body);
  requireLayout((flags === 0 || flags === 2) && data.readUInt32BE(encryption.body + 4) === sampleCount);

  const spans = [];
  let row = 0, sample = 0, auxiliary = encryption.body + 8;
  for (let chunk = 1; chunk <= chunkCount; chunk++) {
    if (rows[row + 1]?.first === chunk) row++;
    const at = chunks.body + 8 + (chunk - 1) * chunkWidth;
    let offset = chunkWidth === 4 ? data.readUInt32BE(at) : Number(data.readBigUInt64BE(at));
    requireLayout(Number.isSafeInteger(offset));
    for (let i = 0; i < rows[row].count; i++, sample++) {
      requireLayout(sample < sampleCount && auxiliary + ivSize <= encryption.end);
      const length = fixedSize || data.readUInt32BE(sizes.body + 12 + sample * 4);
      const end = offset + length;
      requireLayout(media.some(box => offset >= box.body && end <= box.end));
      const iv = Buffer.alloc(16);
      data.copy(iv, 0, auxiliary, auxiliary + ivSize);
      auxiliary += ivSize;
      if (flags === 0) {
        if (length) spans.push({ start: offset, end, iv, encryptedOffset: 0 });
      } else {
        requireLayout(auxiliary + 2 <= encryption.end);
        const count = data.readUInt16BE(auxiliary);
        auxiliary += 2;
        requireLayout(auxiliary + count * 6 <= encryption.end);
        let position = offset, encryptedOffset = 0;
        for (let part = 0; part < count; part++, auxiliary += 6) {
          position += data.readUInt16BE(auxiliary);
          const encrypted = data.readUInt32BE(auxiliary + 2);
          requireLayout(position + encrypted <= end && spans.length < MAX_SPANS);
          if (encrypted) spans.push({ start: position, end: position + encrypted, iv, encryptedOffset });
          position += encrypted;
          encryptedOffset += encrypted;
        }
        if (!count && length) spans.push({ start: offset, end, iv, encryptedOffset: 0 });
        else requireLayout(position === end);
      }
      offset = end;
    }
  }
  requireLayout(sample === sampleCount && auxiliary === encryption.end && spans.length);
  data.write(codec, description.offset + 4, 4, 'latin1');
  for (const box of [protection, encryption, find('saiz'), find('saio')]) {
    if (box) {
      data.write('free', box.offset + 4, 4, 'latin1');
      data.fill(0, box.body, box.end);
    }
  }
  return spans;
}

function mediaIndex(data, media) {
  const [moov] = boxes(data);
  requireLayout(moov?.type === 'moov');
  const children = boxes(data, moov.body, moov.end);
  requireLayout(!children.some(box => box.type === 'mvex'));
  const spans = [];
  for (const track of children.filter(box => box.type === 'trak')) {
    let table = track;
    for (const type of ['mdia', 'minf', 'stbl']) {
      table = boxes(data, table.body, table.end).find(box => box.type === type);
      requireLayout(table);
    }
    const encrypted = sampleLayout(data, table, media);
    if (encrypted) {
      requireLayout(spans.length + encrypted.length <= MAX_SPANS);
      for (const span of encrypted) spans.push(span);
    }
  }
  spans.sort((left, right) => left.start - right.start);
  requireLayout(spans.length && spans.every((span, index) => !index || spans[index - 1].end <= span.start));
  return spans;
}

function transform(data, offset, moov, indexData, spans, key) {
  const end = offset + data.length;
  let low = 0, high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (spans[middle].end <= offset) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < spans.length && spans[i].start < end; i++) {
    const span = spans[i];
    const start = Math.max(offset, span.start);
    const position = span.encryptedOffset + start - span.start;
    const iv = Buffer.from(span.iv);
    const counter = (iv.readBigUInt64BE(8) + BigInt(Math.floor(position / 16)));
    if (counter > 0xffffffffffffffffn) iv.writeBigUInt64BE(BigInt.asUintN(64, iv.readBigUInt64BE(0) + 1n));
    iv.writeBigUInt64BE(BigInt.asUintN(64, counter), 8);
    const decrypt = createDecipheriv('aes-128-ctr', key, iv);
    if (position % 16) decrypt.update(Buffer.alloc(position % 16));
    const incoming = data.subarray(start - offset, Math.min(end, span.end) - offset);
    decrypt.update(incoming).copy(incoming);
  }
  if (moov.offset < end && moov.end > offset) {
    const start = Math.max(offset, moov.offset);
    indexData.copy(data, start - offset, start - moov.offset, Math.min(end, moov.end) - moov.offset);
  }
  return data;
}

async function openRangedMp4(fetchRange, contentKey, { signal, maxBytes, openingSignal = signal }) {
  requireLayout(/^[a-f\d]{32}$/i.test(contentKey));
  const key = Buffer.from(contentKey, 'hex');
  const first = await fetchRange(0, BLOCK - 1, openingSignal);
  const { size } = first;
  requireLayout(Number.isSafeInteger(size) && size <= maxBytes && first.data.length === Math.min(size, BLOCK));
  async function read(start, end, readSignal) {
    const block = await fetchRange(start, end, readSignal);
    requireLayout(block.size === size && block.data.length === end - start + 1);
    return block.data;
  }
  let moov;
  const media = [];
  for (let offset = 0, count = 0; offset < size;) {
    requireLayout(++count <= 32 && offset + 8 <= size);
    const end = Math.min(size, offset + 16);
    const bytes = end <= first.data.length ? first.data.subarray(offset, end) : await read(offset, end - 1, openingSignal);
    const box = header(bytes, 0, size - offset);
    box.offset += offset; box.body += offset; box.end += offset;
    requireLayout(box.type !== 'moof');
    if (box.type === 'moov') {
      requireLayout(!moov && box.end - box.offset <= MAX_INDEX);
      moov = box;
    } else if (box.type === 'mdat') media.push(box);
    offset = box.end;
  }
  requireLayout(moov && media.length);
  const indexData = moov.end <= first.data.length ? Buffer.from(first.data.subarray(moov.offset, moov.end))
    : await read(moov.offset, moov.end - 1, openingSignal);
  const spans = mediaIndex(indexData, media);
  const blocks = new Map([[0, Promise.resolve(transform(first.data, 0, moov, indexData, spans, key))]]);
  let prefetching = false;
  function block(number) {
    const existing = blocks.get(number);
    if (existing) {
      blocks.delete(number);
      blocks.set(number, existing);
      return existing;
    }
    const start = number * BLOCK;
    const reading = read(start, Math.min(size, start + BLOCK) - 1, signal)
      .then(bytes => transform(bytes, start, moov, indexData, spans, key))
      .catch(error => {
        if (blocks.get(number) === reading) blocks.delete(number);
        throw error;
      });
    blocks.set(number, reading);
    if (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value);
    return reading;
  }
  return {
    size,
    async *stream(start, end, requestSignal) {
      for (let offset = start; offset <= end;) {
        requestSignal.throwIfAborted();
        const number = Math.floor(offset / BLOCK);
        const bytes = await block(number);
        requestSignal.throwIfAborted();
        if (!prefetching && (number + 1) * BLOCK <= end && !blocks.has(number + 1)) {
          prefetching = true;
          block(number + 1).catch(() => {}).finally(() => { prefetching = false; });
        }
        const relative = offset - number * BLOCK;
        const length = Math.min(bytes.length - relative, end - offset + 1);
        yield bytes.subarray(relative, relative + length);
        offset += length;
      }
    },
  };
}

module.exports = { openRangedMp4 };
