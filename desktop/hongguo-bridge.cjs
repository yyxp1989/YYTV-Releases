const { dramaCard, id, coverUrl } = require('./hongguo-library.cjs');
const { MAX_TOPIC_PAGE } = require('./hongguo-recommendations.cjs');
const { groups } = require('./hongguo/rankings.json');

function requireGood(result, message) {
  if (!result?.success) throw new Error(message);
  return result;
}

function requireSeriesId(value) {
  const seriesId = id(value);
  if (!seriesId) throw new Error('无效的红果剧集编号');
  return seriesId;
}

function coreCard(item) {
  return dramaCard({ series_id: item?.id, series_title: item?.title, cover: item?.cover,
    description: item?.intro, total: item?.episodes });
}

async function hongguoBridge(host, action, input = {}) {
  const invoke = host.invoke.bind(host);
  switch (action) {
    case 'feed': {
      const { group = 'all', playlist = 'recommend', session, recent = [] } = input;
      const types = { all:'all', real:'human', comic:'comic_series_rank', ai:'ai_playlet' };
      if (typeof group !== 'string' || !Object.hasOwn(types, group) || !['recommend','hot','new'].includes(playlist)
          || !Array.isArray(recent) || (session && !/^[0-9a-f-]{36}$/.test(session))) throw Error('无效的推荐筛选');
      const ids = recent.slice(-80).map(id).filter(Boolean);
      const params = { type: types[group], playlist, limit: 12, avoidIds: ids, cooledIds: ids };
      const signal = AbortSignal.timeout(8500);
      const seen = new Set(ids);
      const reserve = new Map();
      let token = session;
      // A duplicate or empty page need not be the end of the recommendation session.
      for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
        try {
          const { data } = await host.lvguo.call('feed.page', { ...params, session: token }, signal);
          const rows = new Map();
          for (const item of data.items) {
            const card = coreCard(item);
            if (card) (seen.has(card.id) ? reserve : rows).set(card.id, card);
          }
          token = data.exhausted || data.more === false ? undefined : data.session;
          if (rows.size) return { rows: [...rows.values()], reserve: [], session: token };
          if (!token) break;
        } catch (error) {
          if (!token || error.mediaStatus || signal.aborted) break;
          token = undefined;
        }
      }
      if (reserve.size > 1) return { rows: [], reserve: [...reserve.values()] };
      if (group !== 'all' || playlist !== 'recommend') {
        const board = playlist === 'new' ? 'new' : 'hot';
        const { rows } = await hongguoBridge(host, 'discover', { group, board, page: 1 });
        return { rows: rows.filter(card => card.seriesId), reserve: [] };
      }
      const result = requireGood(await host.publicCatalog({ category: 'yytv-feed' }, Date.now() + 12_000), '红果官网推荐暂时无法读取');
      return { rows: result.results.map(dramaCard).filter(Boolean), reserve: result.reserve.map(dramaCard).filter(Boolean) };
    }
    case 'credits': {
      const members = await host.lvguo.creatorsFor(requireSeriesId(input.id));
      return members.filter(m => typeof m.name === 'string' && m.name.trim()).map(m => ({
        name: m.name.trim().slice(0,80), role: String(m.role || '').trim().slice(0,80),
        group: String(m.group || '演员与主创').trim().slice(0,30), hasWorks: !!id(m.userId) && m.userId !== '0',
        intro: String(m.intro || '').trim().slice(0,700), avatar: coverUrl(m.avatar),
      }));
    }
    case 'creator-works': {
      const series = requireSeriesId(input.id);
      const { page = 1, cursor = '', name } = input;
      if (!Number.isInteger(page) || page < 1 || page > 100 || typeof name !== 'string' || !name || name.length > 80
          || typeof cursor !== 'string' || cursor.length > 4096) throw Error('无效的演员作品请求');
      const [detail, extra] = await Promise.all([
        host.lvguo.directoryFor(series, { limit: 5500 }).catch(() => null),
        input.group ? host.lvguo.creatorsFor(series).catch(() => []) : [],
      ]);
      const grouped = extra.find(row => row.name?.trim() === name && (row.group || '演员与主创') === input.group);
      const actor = detail?.cast?.find(row => row.name?.trim() === name && (row.encryptedId || id(row.userId)));
      const member = input.group === '出品方' ? grouped : {
        encryptedId: actor?.encryptedId, userId: id(grouped?.userId) || id(actor?.userId),
      };
      if (!member?.encryptedId && (!id(member?.userId) || member.userId === '0')) throw Error('暂无主创资料');
      const signal = AbortSignal.timeout(15000);
      let data;
      // Never pass a bare name to creator.works, which would return ordinary search hits.
      if (member.encryptedId && !cursor) {
        const result = await host.lvguo.call('creator.works', { encryptedId: member.encryptedId, page }, signal)
          .catch(error => { if (!member.userId || page > 1) throw error; });
        data = result?.data;
      }
      if (((!data?.items?.length && page === 1) || cursor) && id(member.userId) && member.userId !== '0') {
        data = (await host.lvguo.call('user.works', { userId: member.userId, cursor }, signal)).data;
      }
      const rows = (data?.items || []).map(coreCard).filter(Boolean);
      const more = page < 100 && rows.length > 0 && (data?.more || (data?.hasMore && data?.cursor && cursor !== data.cursor));
      return { rows, next: more ? { page: page + 1, cursor: data.cursor || '' } : undefined };
    }
    case 'catalog': {
      const { group, genre = '', page } = input;
      if (typeof group !== 'string' || group === 'all' || !Object.hasOwn(groups, group)
        || typeof genre !== 'string' || (genre && !/^[a-z0-9-]{1,64}$/.test(genre))
        || !Number.isInteger(page) || page < 1 || page > 50) {
        throw new Error('无效的短剧分类、题材或页码');
      }
      const result = requireGood(await host.publicCatalog({
        category: group + '-drama', page, ...(genre ? { genre } : {}),
      }, Date.now() + 12_000), '短剧分类暂时无法读取');
      if (result.page !== page || !Array.isArray(result.results)) throw new Error('红果返回了其他目录页');
      const rows = result.results.map(dramaCard).filter(Boolean);
      const genres = new Map();
      for (const item of Array.isArray(result.genres) ? result.genres : []) {
        const label = typeof item?.label === 'string' ? item.label.trim().slice(0, 40) : '';
        const slug = typeof item?.slug === 'string' ? item.slug : '';
        if (label && label !== '全部' && label !== '全部题材' && /^[a-z0-9-]{1,64}$/.test(slug)) genres.set(slug, { slug, label });
      }
      return { rows, genres: [...genres.values()], hasMore: page < 50 && rows.length > 0 && result.totalPages > page };
    }
    case 'discover': {
      const { group, board, page } = input;
      if (typeof group !== 'string' || !Object.hasOwn(groups, group) || !groups[group].boards.includes(board)
        || !Number.isInteger(page) || page < 1 || page > 50) {
        throw new Error('无效的短剧榜单或页码');
      }
      const category = group === 'all' ? `${board}-drama` : `${board}-${group}-drama`;
      const result = requireGood(await host.publicCatalog({ category, page }, Date.now() + 12_000), '红果榜单暂时无法读取');
      if (result.page !== page || !Array.isArray(result.results)) throw new Error('红果榜单返回了其他页');
      const rows = result.results.flatMap(item => {
        const card = dramaCard(item);
        if (!card) return [];
        const rank = Number.isSafeInteger(item.rank) && item.rank > 0 ? item.rank : undefined;
        const heat = typeof item.heat === 'string' ? item.heat.trim().slice(0, 40) : '';
        if (item.upcoming !== true) return [{ ...card, rank, heat }];
        return [{ ...card, id: 'rank-reservation:' + card.id, seriesId: '', rank, heat, upcoming: true,
          expected: typeof item.expected === 'string' ? item.expected.trim().slice(0, 60) : '' }];
      });
      return { rows, hasMore: page < 50 && rows.length > 0 && result.totalPages > page };
    }
    case 'search': {
      const { results, hasMore } = await host.searchCatalog(input.query, input.page ?? 1);
      return { rows: results.map(dramaCard).filter(Boolean), hasMore };
    }
    case 'suggest':
      return host.lvguo.suggestCatalog(input.query);
    case 'details': {
      const offlineEpisode = Number.isSafeInteger(input.offlineEpisode) && input.offlineEpisode >= 0 && input.offlineEpisode <= 10000
        ? input.offlineEpisode : undefined;
      const seriesId = requireSeriesId(input.id);
      const result = requireGood(await invoke('search-resolve', seriesId, offlineEpisode), '暂时无法获取这部剧的分集');
      const data = result.data;
      const card = dramaCard({ ...data, total: data?.episodes?.length });
      if (!card || !Array.isArray(data.episodes)) throw new Error('红果剧集详情格式无效');
      const episodes = data.episodes.flatMap(episode => {
        const index = Number(episode.vid_index);
        return Number.isSafeInteger(index) && index > 0 ? [{
          index, vid: id(episode.vid), title: typeof episode.title === 'string' ? episode.title.slice(0, 160) : '',
          locked: episode.locked === true,
        }] : [];
      });
      const completion = await invoke('yytv-series-completion', seriesId);
      return { ...card, episodes, completion };
    }
    case 'set-watched':
      if (typeof input.watched !== 'boolean') throw new Error('无效的短剧观看状态');
      return host.setWatched(requireSeriesId(input.id), input.watched);
    case 'play': {
      const seriesId = requireSeriesId(input.id);
      const index = input.episode ?? 0;
      if (!Number.isSafeInteger(index) || index < 0 || index > 10000) throw new Error('无效的短剧集数');
      const recommendation = input.recommendation === true;
      const result = input.account === true && !recommendation
        ? await invoke('play-account-history', seriesId)
        : await invoke('play-series', { seriesId, vidIndex: index, resume: index === 0, recommendation });
      requireGood(result, '未能打开播放，请重试');
      return true;
    }
    case 'metadata': {
      const seriesId = requireSeriesId(input.id);
      if (input.official !== true) return host.dramaMetadata(seriesId);
      const { official, ...metadata } = await host.dramaMetadata(seriesId, true);
      const seen = new Set([seriesId]);
      return { ...metadata, official: official?.map(dramaCard).filter(card => {
        if (!card || seen.has(card.id)) return false;
        seen.add(card.id);
        return true;
      }) };
    }
    case 'player-info':
      return host.playerInfo(requireSeriesId(input.id));
    case 'season-reservation':
      return host.seasonReservationInfo(requireSeriesId(input.id));
    case 'reserve-next-season':
      return host.reserveDetailSeason(requireSeriesId(input.id), requireSeriesId(input.nextId));
    case 'player-recommendations':
      return host.playerRecommendations(requireSeriesId(input.id));
    case 'topic': {
      const label = typeof input.tag === 'string' ? input.tag.trim() : '';
      if (!label || label.length > 40 || !Number.isInteger(input.page) || input.page < 1 || input.page > MAX_TOPIC_PAGE) {
        throw new Error('无效的短剧标签或页码');
      }
      return host.topicDramas(requireSeriesId(input.id), label, input.page);
    }
    case 'playlist': {
      const change = {};
      if (typeof input.enabled === 'boolean') change.enabled = input.enabled;
      if (input.remove) change.remove = [requireSeriesId(input.remove)];
      if (input.add) {
        change.add = dramaCard({ series_id: requireSeriesId(input.add.seriesId), series_title: input.add.title,
          cover: input.add.cover, description: input.add.description, episode_count: input.add.total });
        if (!change.add) throw new Error('短剧信息不完整');
      }
      return host.playlist(change);
    }
    case 'playback-prefs':
      return host.playbackPrefs(input);
    case 'history': {
      await host.savingProgress;
      const result = requireGood(await invoke(input.account === true ? 'get-account-history' : 'get-watch-history',
        { refresh: input.force === true }), '暂时无法读取观看记录');
      return { signedIn: result.signedIn, rows: (result.results || []).map(dramaCard).filter(Boolean) };
    }
    case 'history-episode-total':
      return host.historyEpisodeTotal(requireSeriesId(input.id));
    case 'progress':
      return invoke('yytv-progress-index');
    case 'account': {
      const account = await host.library.status();
      return account ? { nickname: account.nickname } : null;
    }
    case 'login':
      throw Error('请使用红果扫码登录');
    case 'login-qr': {
      if (!input.action || input.action === 'start') {
        const result = requireGood(await invoke('start-account-login'), '无法获取红果登录二维码，请稍后重试');
        if (typeof result.image !== 'string' || result.image.length > 300000 ||
            !/^data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=]+$/i.test(result.image)) throw new Error('红果二维码格式无效');
        return { image: result.image, loginId: result.loginId };
      }
      if (typeof input.loginId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.loginId)) throw new Error('无效的扫码会话');
      if (input.action === 'cancel') {
        await invoke('cancel-account-login', input.loginId);
        return { status: 'cancelled' };
      }
      if (input.action === 'poll') {
        const result = requireGood(await invoke('poll-account-login', input.loginId), '扫码登录暂未完成');
        return { status: result.status, storageWarning: typeof result.storageWarning === 'string' ? result.storageWarning.slice(0, 300) : '' };
      }
      throw new Error('未知的红果扫码操作');
    }
    case 'logout':
      requireGood(await invoke('logout-account'), '退出红果账号失败');
      return true;
    case 'library':
      return host.library.data(input.kind, input.force === true);
    case 'local':
      return host.library.localItems();
    case 'favorite':
      return host.library.localItems(input.card);
    case 'favorite-default':
      return host.toggleFavorite(requireSeriesId(input.card?.series_id), () => input.card);
    case 'import-favorites':
      return host.library.importLocalFavorites();
    case 'account-favorite': {
      if (typeof input.enabled !== 'boolean') throw new Error('无效的账号收藏操作');
      const account = await host.library.status();
      if (!account) throw new Error('请先登录红果账号');
      return host.library.setFavorite(requireSeriesId(input.id), input.enabled, account.id);
    }
    case 'back':
      await host.navigate('browse');
      return true;
    default:
      throw new Error('未知的短剧操作');
  }
}

module.exports = { hongguoBridge };
