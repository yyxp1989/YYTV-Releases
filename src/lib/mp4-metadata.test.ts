import { expect, it } from 'vitest';
import { mp4Metadata } from './mp4-metadata';
it('reads version 0/1 movie durations from complete moov atoms and rejects truncated payloads', () => {
  for (const version of [0,1]) {
    const mvhd = Buffer.alloc(version ? 48 : 32); mvhd.writeUInt32BE(mvhd.length); mvhd.write('mvhd',4); mvhd[8]=version;
    const scaleAt=version?28:20; mvhd.writeUInt32BE(1000,scaleAt); if(version)mvhd.writeBigUInt64BE(1560000n,scaleAt+4);else mvhd.writeUInt32BE(1560000,scaleAt+4);
    const head=Buffer.alloc(8);head.writeUInt32BE(8+mvhd.length);head.write('moov',4);const moov=Buffer.concat([head,mvhd]);
    expect(mp4Metadata(moov).duration).toBe(1560); expect(mp4Metadata(moov.subarray(0,moov.length-1))).toEqual({});
    mvhd.writeUInt32BE(0,scaleAt); expect(mp4Metadata(Buffer.concat([head,mvhd])).duration).toBeUndefined();
  }
});
it('finds the post-mdat metadata offset and reads duration from a bounded moov prefix', async () => {
  const { mp4MetadataOffset } = await import('./mp4-metadata');
  const initial=Buffer.alloc(48);initial.writeUInt32BE(32);initial.write('ftyp',4);initial.writeUInt32BE(8,32);initial.write('free',36);initial.writeUInt32BE(512476544,40);initial.write('mdat',44);
  expect(mp4MetadataOffset(initial)).toBe(512476584);
  const partial=Buffer.alloc(48);partial.writeUInt32BE(1500000);partial.write('moov',4);partial.writeUInt32BE(32,8);partial.write('mvhd',12);partial.writeUInt32BE(1000,28);partial.writeUInt32BE(1560000,32);
  expect(mp4Metadata(partial).duration).toBe(1560);
});
