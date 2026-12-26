// Response layout reference: lvguo-tv a2ece34, desktop/rust/src/upstream/content.rs.
// Normalize Core episode IDs without losing integer precision.
const ID = /^\d{1,30}$/;

function parseEpisodeDirectory(response, seriesId) {
  const sid = String(seriesId);
  if (!ID.test(sid)) throw new Error('剧集编号无效');
  if (response?.code !== 0 && response?.code !== '0') {
    throw new Error('分集目录接口暂不可用');
  }
  const data = response.data;
  const detail = [data?.video_data, data?.[sid]?.video_data, data?.video_detail_data?.[sid]?.video_data]
    .find(node => Array.isArray(node?.video_list));
  if (!Array.isArray(detail?.video_list)) throw new Error('分集目录缺少分集列表');
  if ((detail.series_id != null && String(detail.series_id) !== sid) ||
      detail.video_list.some(row => row?.series_id != null && String(row.series_id) !== sid)) {
    throw new Error('分集目录与请求剧集不一致');
  }

  const seriesTitle = typeof detail.series_title === 'string' && detail.series_title.trim() || '未命名短剧';
  const seriesCover = detail.series_cover || detail.cover_url || '';
  const episodes = [];
  const ids = new Set();
  const indices = new Set();
  for (const [position, row] of detail.video_list.entries()) {
    const rawId = row?.vid;
    const vid = typeof rawId === 'string' || Number.isSafeInteger(rawId) ? String(rawId) : '';
    if (!ID.test(vid) || ids.has(vid)) continue;
    const index = Number(row.vid_index);
    const vidIndex = Number.isSafeInteger(index) && index > 0 ? index : position + 1;
    if (indices.has(vidIndex)) continue;
    ids.add(vid);
    indices.add(vidIndex);
    episodes.push({
      vid,
      vid_index: vidIndex,
      title: typeof row.title === 'string' && row.title.trim() || `第${vidIndex}集`,
      series_id: sid,
      series_title: seriesTitle,
      cover: row.episode_cover || row.cover || row.cover_url || seriesCover,
      duration: Number(row.duration) || 0,
      locked: row.locked === true,
    });
  }
  if (!episodes.length) throw new Error('分集目录没有可用编号');
  episodes.sort((a, b) => a.vid_index - b.vid_index);
  return {
    series_id: sid,
    series_title: seriesTitle,
    cover: seriesCover || episodes[0].cover,
    total: episodes.length,
    episodes,
  };
}

function parseCoreEpisodeDirectory(detail, seriesId) {
  if (detail?.id !== seriesId || !detail.episodes?.length || !Array.isArray(detail.episodes)
      || (detail.count > 0 && detail.count > detail.episodes.length)) {
    throw new Error('绿果分集目录不完整');
  }
  const directory = parseEpisodeDirectory({ code: 0, data: { video_data: {
    series_id: detail.id, series_title: detail.title, series_cover: detail.cover,
    video_list: detail.episodes.map(row => ({ ...row, vid_index: row.index })),
  } } }, seriesId);
  if (directory.episodes.length !== detail.episodes.length) throw new Error('绿果分集目录包含重复或无效编号');
  return { ...directory, description: typeof detail.intro === 'string' ? detail.intro.trim().slice(0, 1500) : '' };
}

// Old uploads can carry a valid video ID alongside a shifted episode number.
// Only trust an ID from this series. Keep full-width decimal IDs as strings.
function episodeNumber(series, vid, fallback) {
  if (vid && Array.isArray(series?.episodes)) {
    const match = series.episodes.find(ep => ep?.vid === vid);
    if (Number.isSafeInteger(match?.vid_index) && match.vid_index > 0 && match.vid_index <= 10000) return match.vid_index;
  }
  return fallback;
}

module.exports = { parseEpisodeDirectory, parseCoreEpisodeDirectory, episodeNumber };
