import { expect, it } from 'vitest';
import { chooseBackdrop } from './recommend-artwork';
const photo = (url: string, width: number, height: number) => ({ image: { large: { url, width, height } } });
it('selects a sufficiently large landscape still instead of stretching portrait or square photos', () => {
  const base = 'https://img1.doubanio.com/';
  expect(chooseBackdrop([photo(base + 'portrait.jpg', 1000, 1500), photo(base + 'square.jpg', 1000, 1000), photo(base + 'landscape.jpg', 1600, 900), photo(base + 'small.jpg', 800, 450)])).toBe(base + 'landscape.jpg');
});
it('rejects untrusted hosts, protocols, malformed data and unavailable artwork', () => {
  expect(chooseBackdrop([{}, photo('https://doubanio.com.attacker.test/a.jpg', 1600, 900), photo('http://img1.doubanio.com/a.jpg', 1600, 900), photo('file:///a.jpg', 1600, 900)])).toBeUndefined();
  expect(chooseBackdrop([])).toBeUndefined();
});
