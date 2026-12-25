import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, test, vi } from 'vitest';
import { achievements } from '@/lib/achievements';
import { FriendDirectory } from './directory';
import { ProfileAchievements } from './achievement-feed';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: query, useInfiniteQuery: () => ({}) }));
vi.mock('../icon', () => ({ Icon: () => null }));
vi.mock('./account', () => ({ useFriendProfile: () => ({}) }));
vi.mock('./achievement-queries', () => ({
  useFinishedWorks: () => ({ finishedCount: 12 }),
  useAchievementState: () => ({ data: { visible: true, awards: [{ id: 'first-finish' }] } }),
}));
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => [{ id: 'first-finish' }, { id: 'first-short' }] }));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());

const person = { id: 'peer', name: '影友', publicId: '12345678' };
function renderProfile(data: object, viewer = 'me') {
  query.mockReturnValue({ isSuccess: true, isFetchedAfterMount: true, data });
  return renderToStaticMarkup(React.createElement(ProfileAchievements, { viewer, person }));
}

test('广场直接在栏目内展示，没有内层关闭按钮', () => {
  const html = renderToStaticMarkup(React.createElement(FriendDirectory, {
    me: person, view: 'square', refresh: vi.fn(), close: vi.fn(), onFeed: vi.fn(),
    home: { friends: [], requests: [], blocks: [], circles: [], circleInvitations: [] },
  }));
  expect(html).toContain('aria-label="广场"');
  expect(html).not.toContain('关闭广场');
  expect(html).not.toContain('bg-surface-raised');
});

test('总数与展示徽章分开，隐藏或尚未同步时不猜测部数', () => {
  const awards = achievements.slice(0, 8);
  const html = renderProfile({ awards, finishedCount: 114, achievementCount: 37 });
  expect(html).toContain('>114</strong>');
  expect(html).toContain('>37</strong>');
  for (const badge of awards) expect(html).toContain(badge.name);
  expect(renderProfile({ awards: [] })).toBe('');
  expect(renderProfile({ awards })).not.toContain('已获成就');
  expect(renderProfile({ awards: [], finishedCount: null, achievementCount: 0 })).not.toContain('已看完');
  expect(renderProfile({ awards: [], finishedCount: 0, achievementCount: 0 })).toContain('已看完');
});

test('本人资料合并本地与账号成就并去重', () => {
  const html = renderProfile({ awards: [] }, person.id);
  expect(html).toContain('>12</strong>');
  expect(html).toContain('>2</strong>');
});
