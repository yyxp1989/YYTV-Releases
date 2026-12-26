import { load } from 'cheerio/slim';

const markup = /<\/?[a-z][\w:-]*(?=[\s/>])|<!--/i;

export function plainSynopsis(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let text = value.slice(0, 12000);
  // Some catalogs escape a complete HTML fragment before embedding it in JSON.
  for (let pass = 0; pass < 3 && (markup.test(text) || /&(?:#\w+|[a-z]+);/i.test(text)); pass++) {
    const $ = load(text, { xml: { xmlMode: false } }, false);
    $('script, style, template, iframe, noscript, svg').remove();
    $('br').replaceWith('\n');
    $('p, div, li, blockquote, section').after('\n');
    const next = $.root().text();
    if (next === text) break;
    text = next;
  }
  const synopsis = text.replace(/[^\S\r\n]+/g, ' ').split(/\r?\n/).map(line => line.trim())
    .join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
  return synopsis || undefined;
}
