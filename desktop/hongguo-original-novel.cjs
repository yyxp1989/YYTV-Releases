const originals = require('./hongguo/original-novels.json');
const { seasonGroup } = require('./hongguo-playback.cjs');

function originalNovel(seriesId, detail, description) {
  const groupId = seasonGroup(detail, seriesId);
  const known = originals.find(item => item.seriesIds.includes(seriesId))
    || originals.find(item => item.groupIds.includes(groupId));
  if (known) {
    const { title, author, fanqieId } = known;
    return { title, author, fanqieId };
  }

  // Only use a book title from a credit that explicitly mentions a novel.
  for (const credit of description.matchAll(/(?:改编自|原著(?:为)?|原作(?:为)?)[：:\s]*([^。；;！!《》\n]{0,56})《([^》\n]{1,80})》([^。；;！!\n]{0,80})/g)) {
    const [, before, title, after] = credit;
    if (!/小说/.test(before) && !/^(?:\s*(?:[,，、]\s*)?)(?:原著|原作)?小说/.test(after)) continue;
    const author = /作者\s*[：:—-]?\s*([^，,。；;、！？?!\s]{1,32})/.exec(after)?.[1]
      || /小说\s*(?:IP\s*)?([^\s，,：:]{1,32})\s*原著\s*$/.exec(before)?.[1] || '';
    if (title.trim()) return author ? { title: title.trim(), author } : { title: title.trim() };
  }
}

module.exports = { originalNovel };
