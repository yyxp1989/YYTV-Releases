const { test } = require('node:test');
const assert = require('node:assert/strict');
const { COVER_ROUTE, createHongguoCoverRoute } = require('../hongguo-covers.cjs');

const origin = 'https://libretv.localhost';
const signed = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/example~tplv-test:1200:0.heic?x-expires=1802851058&x-signature=abc%2Bdef';

function requestCover(route, url, from = origin + '/short-drama') {
  const address = new URL(COVER_ROUTE, origin);
  address.searchParams.set('url', url);
  return route(new Request(address, { headers: { Referer: from } }), address);
}

test('converts signed HEIC covers without changing the URL or forwarding account cookies', async () => {
  let requests = 0;
  const route = createHongguoCoverRoute(origin, {
    fetchCover: async (url, options) => {
      requests++;
      assert.equal(url, signed);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      return new Response('HEIC', { headers: { 'Content-Type': 'image/heic' } });
    },
    decode: async bytes => {
      assert.equal(bytes.toString(), 'HEIC');
      return Buffer.from('converted');
    },
  });
  const replies = await Promise.all([requestCover(route, signed), requestCover(route, signed)]);
  assert.equal(requests, 1);
  for (const reply of replies) {
    assert.equal(reply.headers.get('content-type'), 'image/jpeg');
    assert.equal(await reply.text(), 'converted');
  }
});

test('rejects unrelated routes, forged hosts, and non-image upstream responses', async () => {
  const route = createHongguoCoverRoute(origin, {
    fetchCover: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
    decode: async () => assert.fail('invalid bytes must never reach the decoder'),
  });
  assert.equal((await requestCover(route, signed, 'https://example.org/short-drama')).status, 403);
  assert.equal((await requestCover(route, signed.replace('.fqnovelpic.com/', '.fqnovelpic.com.invalid/'))).status, 400);
  assert.equal((await requestCover(route, signed.replace('/novel-pic/', '/other/'))).status, 400);
  assert.equal((await requestCover(route, signed)).status, 502);
});
