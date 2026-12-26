import { describe, expect, it } from 'vitest';
import { sameSharedWork, type SharedBook } from '../friends';
import { bookShare, savedBookMatch, sharedBookTarget } from './book-share';
import type { SavedBook } from './types';

const book: SavedBook = {
  id: 'private', name: '春山', author: '林川', cover: 'https://bookcover.yuewen.com/qdbimg/1?key=secret#private',
  sourceId: 'source', sourceName: '私有来源', bookUrl: 'https://books.invalid/secret', intro: '私人摘要',
  wordCount: '', kind: '', latestChapter: '第一章', onShelf: true, unread: false, addedAt: 1, updatedAt: 1,
  progress: { chapterUrl: 'https://books.invalid/1', chapterTitle: '第一章', chapterIndex: 0, offset: 0.5, updatedAt: 1 },
};

describe('图书馆分享', () => {
  it('仅携带书名、作者、类型和公开封面，不带书源、签名、正文或进度', () => {
    expect(bookShare(book)).toStrictEqual({ status: 'shared', work: {
      kind: 'book', title: '春山', author: '林川', cover: 'https://bookcover.yuewen.com/qdbimg/1',
    } });
    for (const cover of ['https://user:password@bookcover.yuewen.com/1', 'http://127.0.0.1/1', 'https://bookcover.yuewen.com.invalid/x', 'data:text/plain,secret']) {
      expect(bookShare({ ...book, cover })?.work.cover).toBeUndefined();
    }
  });

  it('小说、漫画和不同作者的同名作品均独立，重分享不重复', () => {
    const work = bookShare(book)!.work;
    expect(sameSharedWork(work, { ...work, cover: undefined })).toBe(true);
    expect(sameSharedWork(work, { ...work, author: '其他作者' })).toBe(false);
    expect(sameSharedWork(work, bookShare({ ...book, contentType: 'comic' })!.work)).toBe(false);
    expect(sameSharedWork(work, { title: work.title, kind: 'movie' })).toBe(false);
  });

  it('不会从分享人导入书源，书架匹配排除禁用来源、错误作者、未知作者和错误类型', () => {
    const work = bookShare(book)!.work;
    const source = new Set([book.sourceId]);
    const target = sharedBookTarget(work);
    expect(target.bookUrl).toBe('');
    expect(target.sourceId).toBe('');
    expect(target.id).not.toBe(book.id);
    expect(savedBookMatch(target, [book], source)).toBe(book);
    expect(savedBookMatch(target, [book], new Set())).toBeUndefined();
    const mismatches: SharedBook[] = [{ ...work, author: '同名作者' }, { ...work, kind: 'comic' }, { ...work, author: '佚名' }];
    for (const other of mismatches) expect(savedBookMatch(sharedBookTarget(other), [book], source)).toBeUndefined();
  });
});
