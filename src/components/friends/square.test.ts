import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, test, vi } from 'vitest';
import { achievements } from '@/lib/achievements';
import { FriendDirectory } from './directory';
import { FriendSummary, ProfileAchievements } from './achievement-feed';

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

test.each(['square', 'directory', 'fans'] as const)('%s 直接在栏目内展示，没有内层关闭按钮', view => {
  const html = renderToStaticMarkup(React.createElement(FriendDirectory, {
    me: person, view, refresh: vi.fn(), onFeed: vi.fn(),
    home: { friends: [], requests: [], blocks: [], circles: [], circleInvitations: [] },
  }));
  const title = { square: '广场', directory: '关注列表', fans: '粉丝列表' }[view];
  expect(html).toContain(`aria-label="${title}"`);
  expect(html).not.toContain('关闭');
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

test('关注详情展示全部成就图标和统计，尊重隐私设置', () => {
  const render = (data: object) => {
    query.mockReturnValue({ isSuccess: true, isFetchedAfterMount: true, data });
    return renderToStaticMarkup(React.createElement(FriendSummary, {
      viewer: 'me', onRemoved: vi.fn(),
      friend: { person, alias: '影友备注', bio: '', following: true, fan: false, mutual: false, auto: false },
    }));
  };
  const html = render({ awards: achievements.slice(0, 12), achievementCount: 12, finishedCount: 68 });
  expect(html).toContain('影友备注');
  expect(html).toContain(person.publicId);
  expect(html).toContain('>68</strong>');
  expect(html).toContain('>12</strong>');
  expect(html).toContain('取消关注');
  expect(html).not.toContain('<time');
  expect(html.match(/class="achievement-medal"/g)).toHaveLength(12);
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain(achievements[11].detail);
  expect(render({ awards: [] })).not.toMatch(/已看完|已获成就/);
});
