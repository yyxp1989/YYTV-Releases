import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Exercise the production callback and its real event cleanup, not a second implementation of the guard.
const text = readFileSync(new URL('./player-shell.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('player-shell.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let setup = '';
function visit(node: ts.Node) { if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'setupHls') setup = node.initializer!.getText(ast); ts.forEachChild(node, visit); }
visit(ast);
const compiled = ts.transpileModule('globalThis.setup = ' + setup, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture() {
  const listeners = new Map<string, Set<() => void>>(), hints: string[] = [], played: string[] = [];
  const video = { src: '', currentTime: 0, duration: 0, addEventListener(name: string, fn: () => void) { const set = listeners.get(name) || new Set(); set.add(fn); listeners.set(name, set); }, removeEventListener(name: string, fn: () => void) { listeners.get(name)?.delete(fn); }, load() { this.currentTime = 0; this.duration = 0; }, play() { played.push(this.src); return Promise.resolve(); } };
  const art = { video, get duration() { return video.duration; }, get currentTime() { return video.currentTime; }, set currentTime(value: number) { video.currentTime = Math.min(Math.max(value, 0), video.duration); } };
  let finish!: (position: number) => void;
  const pending = new Promise<number>(resolve => { finish = resolve; });
  const context = { rateControllerRef: { current: null }, restoreCleanupRef: { current: null as (() => void) | null }, loadGenerationRef: { current: 0 }, hlsRef: { current: null }, currentMediaUrlRef: { current: '' }, startupSinceRef: { current: 0 }, restoredRef: { current: false }, artRef: { current: art }, fallbackPositionRef: { current: null }, propsRef: { current: { getRestorePosition: () => pending } }, playbackFormat: () => 'mp4', showHint: (message: string) => hints.push(message), formatTime: (position: number) => String(position), ensurePrefetch: () => {}, setup: undefined as unknown as (video: object, url: string, fallback: boolean) => void };
  Object.assign(context, { audioControllerRef: { current: null }, lastProgressAtRef: { current: 0 }, lastSampleRef: { current: 0 } });
  vm.createContext(context); vm.runInContext(compiled, context);
  const metadata = () => { video.duration = 1000; for (const fn of [...listeners.get('loadedmetadata') || []]) fn(); };
  context.setup(video, 'https://fixture.example/one.mp4', true); metadata();
  return { context, video, listeners, hints, played, finish, metadata };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
it('ignores a late prior-episode restore and keeps the new episode restore listener alive', async () => {
  const f = fixture(); f.context.restoredRef.current = false;
  f.context.propsRef.current = { getRestorePosition: () => Promise.resolve(700) };
  f.context.setup(f.video, 'https://fixture.example/two.mp4', true);
  f.finish(120); await tick(); expect(f.context.restoredRef.current).toBe(false); expect(f.listeners.get('loadedmetadata')?.size).toBe(1); expect(f.played).toEqual([]); expect(f.hints).toEqual([]);
  f.metadata(); await tick(); expect(f.video.currentTime).toBe(700); expect(f.played).toEqual(['https://fixture.example/two.mp4']); expect(f.hints).toEqual(['已从 700 继续播放']);
});
it('ignores a pending restore after teardown instead of restarting destroyed playback', async () => {
  const f = fixture(); f.context.loadGenerationRef.current++; f.context.restoreCleanupRef.current?.();
  f.finish(120); await tick(); expect(f.video.currentTime).toBe(0); expect(f.played).toEqual([]); expect(f.hints).toEqual([]);
});
