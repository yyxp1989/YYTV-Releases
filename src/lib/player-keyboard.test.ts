import { afterEach, expect, it, vi } from 'vitest';
import { playbackKeyAllowed } from './player-keyboard';
const event = (overrides = {}) => ({ defaultPrevented: false, isComposing: false, ctrlKey: false, metaKey: false, target: { closest: () => null }, ...overrides }) as unknown as KeyboardEvent;
afterEach(() => vi.unstubAllGlobals());
it('keeps playback shortcuts available when ordinary buttons hold focus', () => { expect(playbackKeyAllowed(event())).toBe(true); });
it.each(['ctrlKey', 'metaKey', 'isComposing', 'defaultPrevented'])('preserves native key handling for %s', key => { expect(playbackKeyAllowed(event({ [key]: true }))).toBe(false); });
it('keeps typing, sliders and guarded preference controls independent from playback keys', () => { expect(playbackKeyAllowed(event({ target: { closest: () => ({}) } }))).toBe(false); });
it('does not steal keys from a global dialog', () => { vi.stubGlobal('document', { querySelector: () => ({ closest: () => null }) }); expect(playbackKeyAllowed(event())).toBe(false); });
it('supports playback keys inside an embedded episode dialog', () => { vi.stubGlobal('document', { querySelector: () => ({ closest: () => ({}) }) }); expect(playbackKeyAllowed(event())).toBe(true); });
