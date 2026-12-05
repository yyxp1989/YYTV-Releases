import { describe, expect, it } from 'vitest';
import { PlaybackRateController } from './playback-rate';

function fixture() {
  let ranges: [number, number][] = [];
  const video = Object.assign(new EventTarget(), {
    currentTime: 0, duration: 120, seeking: false, playbackRate: 1, defaultPlaybackRate: 1,
    buffered: { get length() { return ranges.length; }, start: (i: number) => ranges[i][0], end: (i: number) => ranges[i][1] },
  });
  const controller = new PlaybackRateController(video as unknown as HTMLVideoElement);
  const fire = (event: string, next?: [number, number][]) => { if (next) ranges = next; video.dispatchEvent(new Event(event)); };
  return { video, controller, fire };
}

describe('playback speed across media loads', () => {
  it('keeps the choice through consecutive loads and restores only after 10 contiguous seconds ahead', () => {
    const { video, controller, fire } = fixture();
    controller.select(1.5); expect(video.playbackRate).toBe(1.5);
    for (let episode = 0; episode < 3; episode++) {
      controller.beginLoad(); expect(video.playbackRate).toBe(1);
      // Old media can still report buffered ranges while MSE detaches.
      fire('progress', [[0, 100]]); expect(video.playbackRate).toBe(1);
      fire('loadedmetadata', [[0, 9.99]]); expect(video.playbackRate).toBe(1);
      fire('progress', [[0, 10]]); expect(video.playbackRate).toBe(1.5);
    }
  });

  it('uses the restored playhead and never combines disjoint ranges', () => {
    const { video, controller, fire } = fixture();
    controller.select(2); controller.beginLoad(); video.currentTime = 50;
    fire('loadedmetadata', [[0, 20], [50, 58], [80, 110]]); expect(video.playbackRate).toBe(1);
    video.seeking = true; fire('progress', [[50, 65]]); expect(video.playbackRate).toBe(1);
    video.seeking = false; fire('seeked'); expect(video.playbackRate).toBe(2);
  });

  it('waits for asynchronous resume-position lookup before considering the old start buffer', () => {
    const f = fixture(); f.controller.dispose();
    let restored = false;
    const controller = new PlaybackRateController(f.video as unknown as HTMLVideoElement, () => restored);
    controller.select(2); controller.beginLoad(); f.fire('loadedmetadata', [[0, 20]]);
    expect(f.video.playbackRate).toBe(1);
    f.video.currentTime = 70; restored = true; controller.checkBuffer(); expect(f.video.playbackRate).toBe(1);
    f.fire('progress', [[0, 20], [70, 80]]); expect(f.video.playbackRate).toBe(2);
  });

  it('applies the latest explicit choice immediately and keeps it on the next episode', () => {
    const { video, controller, fire } = fixture();
    controller.select(1.5); controller.beginLoad(); controller.select(0.75);
    expect(video.playbackRate).toBe(0.75);
    fire('loadedmetadata', [[0, 4]]); expect(video.playbackRate).toBe(0.75);
    controller.beginLoad(); fire('loadedmetadata', [[0, 12]]); expect(video.playbackRate).toBe(0.75);
    // Temporary acceleration does not rewrite the selected preference.
    video.playbackRate = 3; fire('timeupdate'); expect(video.playbackRate).toBe(3);
    controller.beginLoad(); fire('loadedmetadata', [[0, 12]]); expect(video.playbackRate).toBe(0.75);
  });

  it('restores near the end of a fully buffered short VOD and removes listeners on dispose', () => {
    const { video, controller, fire } = fixture();
    controller.select(1.25); controller.beginLoad(); video.currentTime = 115;
    fire('loadedmetadata', [[115, 118]]); expect(video.playbackRate).toBe(1);
    fire('progress', [[115, 120]]); expect(video.playbackRate).toBe(1.25);
    controller.select(Number.NaN); controller.select(99); expect(video.playbackRate).toBe(1.25);
    controller.beginLoad(); controller.dispose(); fire('loadedmetadata', [[0, 120]]);
    expect(video.playbackRate).toBe(1);
  });
});
