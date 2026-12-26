const { test } = require('node:test');
const assert = require('node:assert/strict');
const { browseDramaTopic, dramaVersions, loadRecommendationCatalogs, mergePublicRecommendations, pacedCatalog, recommendDramas } = require('../hongguo-recommendations.cjs');
const { publicFeed, publicRecommendations } = require('../hongguo/public-recommendations.cjs');

const current = { seriesId: '101', title: '全球死考：刚下刑场你让我去考试二季',
  tags: ['脑洞', '系统', '求生', '都市'], description: '他们与同伴进入末日安全区。' };
const card = (series_id, series_title, tags) => ({ series_id, series_title, tags });
const page = (results, genres = [], totalPages = 2) => ({ success: true, results, genres, totalPages });
const genres = [{ slug: 'apocalypse', label: '末世' }, { slug: 'adventure', label: '冒险' }, { slug: 'creative', label: '脑洞' }];
const seasonTitle = title => ({ base: title.replace(/[一二三]季$/, '') });

test('identifies the drama by ID in the comic catalog and ranks specific themes', async () => {
  const browse = async ({ category, genre }) => {
    if (category === 'real-drama') return page([
      card('200', current.title, current.tags), card('201', '真人求生', ['求生', '都市']),
    ]);
    if (category === 'ai-drama') throw new Error('catalog unavailable');
    if (genre === 'creative') return page([
      card('101', current.title, current.tags), card('102', '全球死考：刚下刑场你让我去考试三季', current.tags),
      card('103', '有相同剧情标签但不同剧的都市漫剧', ['脑洞', '系统', '都市']),
      card('104', '已确认同系列的不同标题', ['求生', '末世']),
      card('105', '登山求生', ['冒险', '求生']),
    ]);
    if (genre === 'apocalypse') return page([
      card('106', '末世列车', ['末世', '系统', '求生']),
      card('107', '末世列车二季', ['末世', '求生']),
      card('108', '末日美食店', ['末世', '都市']),
    ]);
    return page([], genres);
  };
  const results = recommendDramas(current, await loadRecommendationCatalogs(browse, current), [{ id: '104' }], seasonTitle);
  assert.deepEqual(results.map(row => row.id), ['106', '103', '105']);
  assert.deepEqual(results[0].tags, ['求生', '系统', '末世']);
  assert.deepEqual(results[2].tags, ['求生', '冒险']);
});

test('keeps the content format mandatory, prefers the full main tag combination, and separates adaptation IDs', async () => {
  const selected = { ...current, tags: ['漫剧', '脑洞', '穿越', '求生', '无限流', '都市'] };
  const versions = dramaVersions(selected, [
    { seriesId: '102', title: '全球死考：刚下刑场你让我去考试一季', total: 5, playable: true },
    { seriesId: '103', title: '全球死考，刚下刑场你让我去考试', total: 20, playable: true },
    { seriesId: '104', title: '罪名不朽一季', total: 20, playable: true },
    { seriesId: '110', title: '全球死考：我预判了所有死局', total: 20, playable: true },
  ], [{ id: '102' }], seasonTitle);
  assert.deepEqual(versions.map(row => row.id), ['103', '104']);
  const catalogs = await loadRecommendationCatalogs(async ({ category }) => {
    assert.equal(category, 'comic-drama');
    return page([
      card('106', '脑洞求生例', ['脑洞', '求生', '无限流', '都市']),
      card('107', '脑洞穿越例', ['脑洞', '穿越']),
      card('108', '都市例', ['都市']),
      card('109', '穿越求生例', ['脑洞', '穿越', '求生']),
      card('104', '罪名不朽一季', ['脑洞', '穿越', '求生']),
      card('112', '全球死考：罪名不朽二季', ['脑洞', '穿越', '求生']),
    ]);
  }, selected);
  assert.deepEqual(recommendDramas(selected, catalogs, [], seasonTitle, versions).map(row => row.id), ['109', '106', '107']);
  assert.deepEqual(recommendDramas({ ...selected, seriesId: '999' }, { ...catalogs, declared: [] }, [], seasonTitle), []);
});

test('uses an official theme selector where available and checks label matches across pages otherwise', async () => {
  const browse = async ({ category, genre, page: number }) => {
    if (category !== 'comic-drama') return page([card('200', '真人求生', ['求生'])]);
    if (genre === 'creative') return page([card('301', '官网脑洞分类剧', ['系统'])]);
    if (genre === 'adventure') return page(number === 1
      ? [card('302', '荒岛求生', ['冒险', '求生']), card('303', '森林之旅', ['冒险'])]
      : [card('304', '深山求生', ['冒险', '求生'])]);
    if (genre === 'apocalypse') return page([]);
    return page([card(current.seriesId, current.title, current.tags)], genres);
  };
  const creative = await browseDramaTopic(browse, current, '脑洞', 1);
  assert.deepEqual(creative.rows.map(row => row.id), ['301']);
  const first = await browseDramaTopic(browse, current, '求生', 1);
  assert.deepEqual(first.rows.map(row => row.id), ['302']);
  assert.equal(first.rows[0].tags[0], '求生');
  assert.equal(first.hasMore, true);
  const next = await browseDramaTopic(browse, current, '求生', 2);
  assert.deepEqual(next.rows.map(row => row.id), ['304']);
  assert.equal(next.hasMore, false);
});

test('does not recommend on generic tags alone', async () => {
  const generic = { ...current, tags: ['都市', '剧情', '现代'] };
  const sources = await loadRecommendationCatalogs(() => assert.fail('generic tags should not load catalogs'), generic);
  assert.deepEqual(recommendDramas(generic, sources, [], seasonTitle), []);
});

test('reads the streamed official related strip and ignores unrelated hot lists and loaders', () => {
  const payload = { recommendationGroups: {
    hot_list: [{ series_id: '200002', series_name: '热播榜测试' }],
    related_list: [{ series_id: '7703884818332797976', series_name: '甲 & 乙', tags: ['求生'] }],
  } };
  const serialize = args => JSON.stringify(args).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const props = [{ key: 'recommendations', routerDataFnName: 'p', routerDataFnArgs: [JSON.stringify(payload)] }];
  const html = ['player_page', 'detail_page'].map(page => `<script data-fn-name="mergeLoaderData" data-fn-args="${serialize([page, props])}"></script>`).join('');
  const result = publicRecommendations(html, { recommendations: { videoList: [] }, seriesSocialInfo: { rank_label: '漫剧热播榜第1名' } });
  assert.equal(result.yytv_format, '漫剧');
  assert.deepEqual(result.yytv_recommendations.map(row => [row.series_id, row.series_title]), [['7703884818332797976', '甲 & 乙']]);
});

test('keeps the official feed ahead of homepage rows and deduplicates exact series IDs', () => {
  const feed = { response: { error_code: 'OK', items: [
    { detail: { series_id: '7705824595416190014', series_name: '推荐 & 新剧' } },
    { detail: { series_id: '7705824595416190015', series_name: '无可播放分集', accessible_episode_cnt: 0 } },
  ] } };
  const page = { homeSections: [{ video_list: [
    { series_id: '7705824595416190014', series_title: '重复剧名', category_list: [] },
    { series_id: '7705824595416190016', series_title: '官网首页热播', category_list: [{ name: '都市' }] },
  ] }] };
  const encoded = JSON.stringify(['page', 'initialHomeFeed', feed]).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const html = `<script data-fn-name="r" data-fn-args='${encoded}'>throw new Error('must not run');</script>`;
  const result = publicFeed(html, page);
  assert.deepEqual(result.results.map(row => row.series_title), ['推荐 & 新剧']);
  assert.deepEqual(result.reserve.map(row => [row.series_title, row.tags]), [['官网首页热播', ['都市']]]);
  assert.deepEqual(publicFeed('', page).results, []);
  assert.throws(() => publicFeed('', {}), /暂时无法读取/);
});

test('includes both official strip and catalog works and shows a partial result while the second page is pending', async () => {
  const website = [card('801', '官网推荐一', ['求生', '穿越']), card('802', '官网AI剧', ['AI剧']),
    card('805', '官方推荐二', ['系统', '求生']), card('807', '全球死考：罪名不朽一季', ['求生'])];
  const selected = { ...current, tags: ['漫剧', '求生', '穿越', '脑洞'] };
  let release, first;
  const delayed = new Promise(resolve => { release = resolve; });
  const catalogs = loadRecommendationCatalogs(async ({ category, page: number }) => {
    assert.equal(category, 'comic-drama');
    if (number === 2) return delayed;
    return page(number === 1 ? [
      card('801', '官网推荐一', ['穿越', '求生']), card('803', '本地标签推荐', ['求生', '脑洞']),
    ] : [], genres);
  }, selected, '', partial => {
    first ||= mergePublicRecommendations(selected, website, recommendDramas(selected, partial, [], seasonTitle), seasonTitle);
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(first.map(row => row.id), ['801', '802', '805', '803']);
  release(page([card('805', '官方推荐二', ['求生']), card('806', '核对页的其它剧', ['求生'])]));
  const final = mergePublicRecommendations(selected, website, recommendDramas(selected, await catalogs, [], seasonTitle), seasonTitle);
  assert.deepEqual(final.map(row => row.id), ['801', '802', '805', '803', '806']);
});

test('recommendation catalog coalesces identical requests, spaces starts, and backs off on quota errors', async () => {
  const started = [];
  const browse = pacedCatalog(async options => {
    started.push([options.page, Date.now()]);
    return options.page === 3 ? { success: false, error: 'HTTP 429' } : { success: true, results: [] };
  }, 24);
  const request = browse({ page: 1 });
  assert.equal(request, browse({ page: 1 }));
  await Promise.all([request, browse({ page: 2 })]);
  assert.deepEqual(started.map(row => row[0]), [1, 2]);
  assert.ok(started[1][1] - started[0][1] >= 22);
  await browse({ page: 3 });
  assert.equal(await browse({ page: 4 }, Date.now() + 100), null);
  assert.deepEqual(started.map(row => row[0]), [1, 2, 3]);
});
