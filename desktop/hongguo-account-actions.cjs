const { id } = require('./hongguo-library.cjs');
const { seasonGroup } = require('./hongguo-playback.cjs');

function relatedWorks(payload) {
  if (payload?.code == null || Number(payload.code) !== 0 || !Array.isArray(payload.data)) throw new Error('红果相关作品暂不可用');
  const cell = payload.data.find(row => Number(row?.show_type) === 547 && Array.isArray(row.video_data));
  return (cell?.video_data || []).flatMap(row => {
    const seriesId = id(row?.series_id), type = Number(row?.content_type), season = Number(row?.season_index);
    if (!seriesId || ![1, 1004, 1007].includes(type) || typeof row.title !== 'string' || !row.title.trim()) return [];
    return [{ seriesId, title: row.title.trim().slice(0, 200), season: Number.isSafeInteger(season) && season > 0 ? season : 0,
      pending: type === 1007, itemId: id(row.subscribe_item?.item_id), cover: row.cover,
      description: row.video_desc, total: Number(row.episode_cnt) || 0, playable: row.disable_play !== true }];
  });
}

async function findUpcomingSeason(currentId, seasons, { fetchRelated, publicDetails, albumSeasons = [] }) {
  const current = seasons.find(row => row.id === currentId);
  if (!current || seasons.some(row => row.season === current.season + 1)) return null;
  const related = async seriesId => relatedWorks(await fetchRelated(seriesId));
  const rows = await related(currentId);
  const candidates = rows.filter(row => row.pending && row.itemId && row.seriesId !== currentId
    && row.season === current.season + 1);
  if (candidates.length !== 1) return null;
  const [candidate] = candidates;
  const readGroup = async seriesId => seasonGroup(await publicDetails(seriesId).catch(() => null), seriesId);
  const group = await readGroup(currentId);
  if (!group && !albumSeasons.length) return null;
  const nextGroup = await readGroup(candidate.seriesId);
  if (group && nextGroup) return nextGroup === group ? candidate : null;

  // The Core album can include upcoming seasons before their public pages exist.
  const matchesAlbum = (seriesId, number) => {
    const matches = albumSeasons.filter(row => row?.id === seriesId || row?.number === number);
    return matches.length === 1 && matches[0].id === seriesId && matches[0].number === number;
  };
  if (matchesAlbum(currentId, current.season) && matchesAlbum(candidate.seriesId, candidate.season)) return candidate;
  if (!group) return null;

  // Pending titles may have no detail page. Anchor the relationship to two
  // aired seasons whose official group IDs match, and confirm it in both lists.
  const airedSeason = (list, seriesId, season) => list.some(row =>
    !row.pending && row.seriesId === seriesId && row.season === season);
  const previousSeason = current.season - 1;
  const previousIdsInRelated = new Set(rows.filter(row => !row.pending && row.season === previousSeason && row.seriesId !== currentId).map(row => row.seriesId));
  // Prefer the aired seasons YYTV already verified. Related works also lists other adaptations.
  const knownPrevious = seasons.filter(row => row.season === previousSeason && previousIdsInRelated.has(row.id));
  const previousIds = knownPrevious.length ? [...new Set(knownPrevious.map(row => row.id))] : [...previousIdsInRelated];
  if (previousIds.length < 1 || previousIds.length > 4) return null;
  const groups = await Promise.all(previousIds.map(readGroup));
  const siblings = previousIds.filter((_id, index) => groups[index] === group);
  if (siblings.length !== 1) return null;
  const [siblingId] = siblings;
  const [reverse, before] = await Promise.all([related(candidate.seriesId), related(siblingId)]);
  if (!airedSeason(reverse, currentId, current.season) || !airedSeason(reverse, siblingId, previousSeason)
      || !airedSeason(before, currentId, current.season)) return null;
  return before.some(row => row.pending && row.seriesId === candidate.seriesId
    && row.itemId === candidate.itemId && row.season === candidate.season) ? candidate : null;
}

module.exports = { findUpcomingSeason, relatedWorks };
