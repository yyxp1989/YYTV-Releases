import { beforeEach, expect, it, vi } from 'vitest';
import { fetchHotList } from './douban-weekly';
import { fetchUpstream } from './fetch-utils';
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: vi.fn(), setCache: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

it('retains original Douban chart positions when invalid cards are discarded', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ data: [
    { id: 1, title: '榜首', cover: 'https://img.example/1.jpg' },
    { id: 2, title: '无封面' },
    { id: 3, title: '第三名', cover: 'https://img.example/3.jpg' },
  ] })));
  expect((await fetchHotList('douban_movie_weekly')).map(item => item.rank)).toEqual([1, 3]);
});
it('retains Baidu chart positions without confusing missing covers with rank changes', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ data: [{ title: '无封面' }, { title: '第二名', cover: 'https://img.example/2.jpg' }] })));
  expect((await fetchHotList('baidu_teleplay')).map(item => [item.id, item.rank])).toEqual([['baidu_1', 2]]);
});
