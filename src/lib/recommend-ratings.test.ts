import { it, expect } from 'vitest';
import { descriptionIdentity, imdbIdFromDescription, matchDoubanSuggestion, parseImdbRatingLine } from './recommend-ratings';
it('extracts only the explicit IMDb row, not unrelated numbers or links', () => {
  expect(imdbIdFromDescription('<td>IMDb</td><td>tt0111161</td>')).toBe('tt0111161');
  expect(imdbIdFromDescription('<td>IMDb</td><td><a href="x">tt0111161</a></td>')).toBe('tt0111161');
  expect(imdbIdFromDescription('<a>tt0111161</a>')).toBeUndefined();
});
it('requires exact title, year and a single candidate to attach another source rating', () => {
  const x = {title:'杯雪·一战成名',year:'2026'};
  expect(matchDoubanSuggestion([{id:'1',title:'杯雪一战成名',year:'2026'}],x)).toBe('1');
  expect(matchDoubanSuggestion([{id:'1',title:'杯雪一战成名',year:'2025'}],x)).toBeUndefined();
  expect(matchDoubanSuggestion([{id:'1',title:'杯雪一战成名 第二季',year:'2026'}],x)).toBeUndefined();
  expect(matchDoubanSuggestion([{id:'1',title:'杯雪一战成名',year:'2026'},{id:'2',title:'杯雪一战成名',year:'2026'}],x)).toBeUndefined();
});
it('parses real IMDb TSV scores and vote counts, rejecting headers and unavailable scores', () => {
  expect(parseImdbRatingLine('tt0111161\t9.3\t3000000')).toEqual({id:'tt0111161',rating:9.3,votes:3000000});
  for (const line of ['tconst\taverageRating\tnumVotes','tt1\t9.3\t1','tt0111161\t11\t3','tt0111161\t\\N\t0']) expect(parseImdbRatingLine(line)).toBeUndefined();
});

it('extracts exact description identity and all release years, including rereleases', () => {
  expect(descriptionIdentity('<td>片名</td><td>A &amp; B</td><td>上映</td><td>2026-08-28 / 1994-09-10</td><td>又名</td><td>1995</td>')).toEqual({title:'A & B',years:['2026','1994']});
});
