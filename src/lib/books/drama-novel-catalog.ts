import { load } from 'cheerio';

function bookId(href?: string) {
  return /^\/drama\/market\/originals\/(\d{10,30})$/.exec(href || '')?.[1];
}

export function linkedDramaNovel(html: string, seriesId: string) {
  const $ = load(html);
  if ($('link[rel="canonical"]').attr('href') !== `https://novelcatch.com/drama/${seriesId}`) return;
  const ids = new Set($('[data-drama-original] a').toArray().map(a => bookId($(a).attr('href'))).filter(Boolean));
  if (ids.size === 1) return [...ids][0];
}

export function listedDramaNovelAdaptations(html: string, novelId: string): string[] | undefined {
  const $ = load(html);
  if ($('link[rel="canonical"]').attr('href') !== `https://novelcatch.com/drama/market/originals/${novelId}`) return;
  const table = $('table[aria-label="改编短剧列表"]');
  if (!table.length) return;
  return [...new Set(table.find('tbody th a[href]').toArray().flatMap(a => {
    const seriesId = /^\/drama\/(\d{10,30})$/.exec($(a).attr('href') || '')?.[1];
    return seriesId ? [seriesId] : [];
  }))].slice(0, 200);
}

export function indexedDramaNovels(html: string) {
  const $ = load(html);
  return $('article').toArray().slice(0, 100).flatMap(article => {
    const links = $(article).find('a[href]').toArray();
    const entry = links.find(a => bookId($(a).attr('href')));
    if (!entry) return [];
    const id = bookId($(entry).attr('href'))!;
    return [{
      id,
      title: $(entry).text().replace(/[《》]/g, '').trim().slice(0, 150),
      dramas: links.flatMap(a => {
        const seriesId = /^\/drama\/(\d{10,30})$/.exec($(a).attr('href') || '')?.[1];
        return seriesId ? [{ id: seriesId, title: ($(a).find('[title]').first().attr('title') || $(a).text()).trim().slice(0, 150) }] : [];
      }).slice(0, 12),
    }];
  });
}
