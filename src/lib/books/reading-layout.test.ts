import { expect, it } from 'vitest';
import { readingParagraphs, paragraphAt, pageFromOffset, ReadingWheelGesture } from './reading-layout';
import { readLibraryBackup, validReaderPreferences } from './sources';
import { DEFAULT_READER_PREFERENCES } from './types';
it('keeps stable character anchors across blank lines and locates the enclosing paragraph', () => {
  const rows = readingParagraphs('  第一段  \n\n第二段\n\n最后一段');
  expect(rows).toEqual([{ text: '第一段', start: 0, end: 3 }, { text: '第二段', start: 4, end: 7 }, { text: '最后一段', start: 8, end: 12 }]);
  expect(paragraphAt(rows, 5)).toEqual({ index: 1, offset: 1 });
  expect(paragraphAt(rows, 999)).toEqual({ index: 2, offset: 3 });
});
it('restores legacy progress safely at first/last and single-page chapters', () => {
  expect(pageFromOffset(0, 15)).toBe(0); expect(pageFromOffset(1, 15)).toBe(14);
  expect(pageFromOffset(.5, 15)).toBe(7); expect(pageFromOffset(1, 1)).toBe(0); expect(pageFromOffset(2, 6)).toBe(5);
});
it('turns only once per macOS momentum gesture and permits a deliberate reverse gesture', () => {
  const wheel = new ReadingWheelGesture();
  expect(wheel.feed(30, 2, 0, 0, 700)).toBeNull(); expect(wheel.feed(35, 2, 0, 15, 700)).toBe(1);
  for (let t = 30; t <= 900; t += 15) expect(wheel.feed(24, 0, 0, t, 700)).toBeNull();
  expect(wheel.feed(-60, 0, 0, 1200, 700)).toBe(-1);
});
it('handles mouse wheel lines and vertical trackpad gestures without accidental micro turns', () => {
  const wheel = new ReadingWheelGesture();
  expect(wheel.feed(0, 3, 1, 0, 700)).toBeNull(); expect(wheel.feed(0, 1, 1, 20, 700)).toBe(1);
  expect(wheel.feed(0, -1, 2, 300, 700)).toBe(-1);
});
it('accepts old reader preferences and new reading modes in exported backups', () => {
  const legacy = { ...DEFAULT_READER_PREFERENCES }; delete legacy.mode;
  expect(validReaderPreferences(legacy)).toBe(true); expect(validReaderPreferences({ ...legacy, mode: 'scroll' })).toBe(true);
  expect(validReaderPreferences({ ...legacy, mode: 'other' })).toBe(false);
  expect(readLibraryBackup({ sources: [], books: [], preferences: { ...legacy, mode: 'paged' } }).preferences?.mode).toBe('paged');
});
