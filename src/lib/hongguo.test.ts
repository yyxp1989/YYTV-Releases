import { describe, expect, it } from 'vitest';
import { hongguoEpisodeStatus, hongguoProgressBadge, hongguoReservationDate } from './hongguo';

describe('short drama episode status', () => {
  it('uses the current episode count for serials and labels completed seasons', () => {
    expect(hongguoEpisodeStatus(50, { episodeCount: 100, completionStatus: 'ongoing' })).toBe('已更新至第 100 集');
    expect(hongguoEpisodeStatus(100, { episodeCount: 50, completionStatus: 'ongoing' })).toBe('已更新至第 100 集');
    expect(hongguoEpisodeStatus(150, { completionStatus: 'completed' })).toBe('已完结 · 共 150 集');
  });

  it('handles missing or unknown status and episode counts', () => {
    expect(hongguoEpisodeStatus(100, { completionStatus: 'unknown' })).toBe('100 集');
    expect(hongguoEpisodeStatus(0)).toBe('');
    expect(hongguoEpisodeStatus(0, { completionStatus: 'ongoing' })).toBe('连载中');
    expect(hongguoEpisodeStatus(0, { completionStatus: 'completed' })).toBe('已完结');
  });
});

describe('short drama poster progress', () => {
  it('only displays in-progress episode numbers from the third episode', () => {
    const card = { total: 31 };
    expect(hongguoProgressBadge(card)).toBe('');
    for (const episode of [1, 2]) {
      expect(hongguoProgressBadge(card, { episode, total: 31, completed: false })).toBe('');
    }
    expect(hongguoProgressBadge(card, { episode: 3, total: 31, completed: false })).toBe('看到3');
    expect(hongguoProgressBadge(card, { episode: 12, total: 31, completed: false })).toBe('看到12');
  });

  it('requires recorded completion and stops showing it when more episodes appear', () => {
    const progress = { episode: 31, total: 31, completed: true };
    expect(hongguoProgressBadge({ total: 31 }, progress)).toBe('已看完');
    expect(hongguoProgressBadge({ total: 32 }, progress)).toBe('看到31');
    expect(hongguoProgressBadge({ total: 31, episode: 31 })).toBe('看到31');
  });
});

describe('short drama reservation dates', () => {
  it('shows real timestamps in Shanghai time and recognizes a dated estimate', () => {
    const date = Date.parse('2026-11-19T17:00:00Z');
    expect(hongguoReservationDate({ date }, true)).toEqual({ label: '2026-11-20', dateTime: '2026-11-20' });
    expect(hongguoReservationDate({ expected: '预计11月25日上线' }, false)).toEqual({ label: '11月25日', dateTime: '--11-25' });
  });

  it('does not invent a date from generic wording or reuse an estimate for an online drama', () => {
    expect(hongguoReservationDate({ expected: '即将上线' }, false)).toBeUndefined();
    expect(hongguoReservationDate({ expected: '预计12月25日上线' }, true)).toBeUndefined();
    expect(hongguoReservationDate({ expected: '预计2月31日上线' }, false)).toBeUndefined();
  });
});
