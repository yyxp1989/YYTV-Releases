export function splitAdultAnimeTitle(value: string) {
  const title = value.normalize('NFKC').trim().replace(/^OVA\s*/i, '');
  const collection = /\s*#\s*\d+(?:\s*[・、,/&+]\s*#\s*\d+)+$/u.exec(title);
  if (collection) {
    const episodes = [...new Set(Array.from(collection[0].matchAll(/#\s*(\d+)/g), match => Number(match[1])))];
    return { title: title.slice(0, collection.index), episode: episodes.length === 1 ? episodes[0] : undefined,
      collection: episodes.length > 1 ? episodes.sort((a, b) => a - b) : undefined };
  }
  const ending = /\s*(?:#\s*(\d+)|第\s*(\d+)\s*[集话話])$/u.exec(title);
  return {
    title: ending ? title.slice(0, ending.index) : title,
    episode: ending ? Number(ending[1] ?? ending[2]) : undefined,
  };
}
