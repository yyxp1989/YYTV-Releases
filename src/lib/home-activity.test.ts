import { expect, it } from 'vitest';
import { homeActivities, matchesActivity } from './home-activity';
import type { HistoryEntry } from './db';
import type { FollowEntry } from './following';
import type { HongguoHistoryEntry } from './hongguo';

const video: HistoryEntry = { id:'a', sourceKey:'b', vodId:'1', title:'续播', kind:'tv', year:'2025', episodeIndex:3,
  totalEpisodes:5, playbackPosition:55, duration:100, timestamp:100 };
const follow: FollowEntry = { id:'f', title:'续播', titleKey:'续播', kind:'tv', year:'2025', addedAt:10,
  availability:{ state:'episodes', latestEpisode:6, episodeCount:6, previewLabels:[] }, newUpdate:true };
const short: HongguoHistoryEntry = { id:'123', seriesId:'123', title:'连载', cover:'', description:'',
  total:20, episode:14, seconds:23, timestamp:110 };
const base = { history:[video], follows:[follow], watched:()=>false, completed:[], shorts:{ rows:[short] } };

it('merges updates with the correct resume item, sorts across sources and preserves different years',()=>{
  const list = homeActivities(base);
  expect(list).toHaveLength(2);
  expect(list[0]).toMatchObject({resume:short});
  expect(list[1]).toMatchObject({video,follow,badge:'更新至 6 集'});
  expect(matchesActivity(list, video)).toBe(true);
  expect(matchesActivity(list, {...video, year:'2026'})).toBe(false);
});
it('honors LAN scope, manual watches, history clearing and account-specific removals',()=>{
  expect(homeActivities({...base,allowed:['movie']})).toEqual([]);
  expect(homeActivities({...base,watched:()=>true,allowed:['tv']})).toEqual([]);
  const meta={ key:'state',clientId:'c',cursor:1,shortDramaHistoryDismissals:{'A:123':110} };
  expect(homeActivities({...base,meta,shorts:{accountId:'A',rows:[short]}})).toHaveLength(1);
  expect(homeActivities({...base,meta,shorts:{accountId:'B',rows:[short]}})).toHaveLength(2);
  expect(homeActivities({...base,meta:{...meta,clears:{history:111}}})).toHaveLength(1);
});
it('excludes finished reservations, keeps new episodes after finishing an earlier batch and never duplicates them',()=>{
  const reservations={signedIn:true,online:[short,{...short,seriesId:'',upcoming:true}]};
  expect(homeActivities({...base,reservations,completed:[short]})).toHaveLength(1);
  const serials=[{...short,status:'ongoing' as const,unread:true,checkedAt:120}];
  expect(homeActivities({...base,reservations,serials,completed:[short]})[1]).toMatchObject({badge:'更新至 20 集',serial:serials[0]});
  const list=homeActivities({...base,reservations,serials});
  expect(list).toHaveLength(2);
  expect(list[0]).toMatchObject({resume:short,serial:serials[0],reservation:'123'});
});
it('only surfaces available releases and skips a completed final episode',()=>{
  const history=[{...video,playbackPosition:100,episodeIndex:5,totalEpisodes:6}];
  expect(homeActivities({...base,history,allowed:['tv']})).toHaveLength(0);
  expect(homeActivities({...base,history:[],follows:[{...follow,availability:{...follow.availability,state:'pv'}}],allowed:['tv']})).toHaveLength(0);
  expect(homeActivities({...base,history:[],allowed:['tv']})[0]).toMatchObject({follow});
});

it('places four recent resumes before released reservations, then remaining resumes without duplicates', () => {
  const card = (id: string, date: number) => ({ ...short, id, seriesId: id, date });
  const rows = ['a','b','c','d','e','f'].map((id, i) => ({ ...card(id, 0), timestamp: 104 - i * 2 }));
  const online = [card('old', 10), card('a', 900), card('f', 300), card('new', 500),
    card('done', 800), { ...card('future', 700), upcoming: true }, card('new', 500)];
  const list = homeActivities({ ...base, shorts: { rows }, reservations: { signedIn: true, online }, completed: [card('done', 800)] });
  expect(list.map(row => row.key)).toEqual(['short:a','short:b','video:a','short:c','short:new','short:f','short:old','short:d','short:e']);
  expect(list[5]).toMatchObject({ resume: rows[5], reservation: 'f' });
  expect(online[0].id).toBe('old');
});

it('fills empty slots with the next available group and keeps the remaining updates accessible', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ ...short, seriesId: String(i), timestamp: i + 1 }));
  const inputs = { ...base, history: [], shorts: { rows } };
  expect(homeActivities(inputs).map(row => row.key)).toEqual(['short:5','short:4','short:3','short:2','short:1','short:0','follow:f']);
  const reservations = { signedIn: true, online: [short] };
  expect(homeActivities({ ...inputs, shorts: { rows: rows.slice(0, 1) }, reservations }).map(row => row.key))
    .toEqual(['short:0','short:123','follow:f']);
});
