export function splitAdultAnimeTitle(value: string) {
  const title = value.normalize('NFKC').trim().replace(/^OVA\s*/i, '');
  const ending = /\s*(?:#\s*(\d+)|第\s*(\d+)\s*[集话話])$/u.exec(title);
  return {
    title: ending ? title.slice(0, ending.index) : title,
    episode: ending ? Number(ending[1] ?? ending[2]) : undefined,
  };
}
