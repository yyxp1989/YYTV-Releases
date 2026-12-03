const identity = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function castEntries(cast: string) {
  return cast.slice(0, 20000).replace(/<[^>]*>/g, ' ').split(/[,，/、|｜;；\n]+/)
    .map(entry => entry.trim().replace(/^(?:主演|演员)[:：]\s*/, '').replace(/[（(](?:饰|配|客串|特别出演).*/, '').trim());
}

export function castNames(cast = ''): string[] {
  const names = new Map<string, string>();
  for (const entry of castEntries(cast)) {
    const words = entry.split(/\s+/);
    const candidates = words.every(word => /^[\p{Script=Han}·]{2,20}$/u.test(word)) ? words : [entry];
    for (const name of candidates) {
      const key = identity(name);
      if (key.length >= 2 && key.length <= 100 && !/^(?:未知|暂无.*|待定|未填写|未提供|none|null|unknown)$/i.test(name) && !names.has(key)) names.set(key, name);
    }
  }
  return [...names.values()];
}

/** A complete cast name, never a substring of another person's name. */
export function actorInCast(query: string, cast: string): boolean {
  const wanted = identity(query);
  if (wanted.length < 2 || wanted.length > 100) return false;
  return castEntries(cast).some(name => {
    return identity(name) === wanted || (/^[\p{Script=Han}·]{2,20}$/u.test(query) && name.split(/\s+/).some(token => identity(token) === wanted));
  });
}

export function isSupplement(title: string, type = '', remarks = ''): boolean {
  return /预告|花絮|解说|trailer|preview/i.test(type)
    || /[\[【（(](?:电影解说|影视解说|预告片?|花絮|先导片?|trailer|preview|pv\d*)(?:\d+|[\s:：_-]+[^\]】）)]*)?[\]】）)]/i.test(title)
    || /^(?:预告片?|先导片?|花絮|trailer|preview|pv\d*)$/i.test(remarks.trim());
}

export const personNameIdentity = identity;
