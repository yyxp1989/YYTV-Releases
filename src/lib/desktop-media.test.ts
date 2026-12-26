import { afterEach, expect, it, vi } from 'vitest';
import { desktopMediaEnabled } from './desktop-media';

afterEach(() => vi.unstubAllGlobals());

it('keeps native video features off during server rendering', () => {
  vi.stubGlobal('window', undefined);
  expect(desktopMediaEnabled()).toBe(false);
});
it.each([
  ['http://192.168.1.2:8080', undefined, false],
  ['http://127.0.0.1:8080', undefined, false],
  ['https://example.test', undefined, false],
  ['https://example.test', 'macos-arm64', false],
  ['https://libretv.localhost', undefined, false],
  ['https://libretv.localhost', 'other', false],
  ['https://libretv.localhost', 'macos-arm64', true],
])('uses the app origin and native bridge together: %s / %s', (origin, platform, expected) => {
  vi.stubGlobal('window', { location: { origin }, libreTVDesktop: platform ? { platform } : undefined });
  expect(desktopMediaEnabled()).toBe(expected);
});
