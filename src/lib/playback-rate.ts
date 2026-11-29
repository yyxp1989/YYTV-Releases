export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const BUFFER_SECONDS = 10;

/** User preference survives media resets and temporary touch-and-hold acceleration. */
export class PlaybackRateController {
  private preferred = 1;
  private pending = false;
  private metadataReady = false;
  private readonly events = ['loadedmetadata', 'durationchange', 'progress', 'canplay', 'playing', 'timeupdate', 'seeked'] as const;
  private readonly update = (event: Event) => {
    if (event.type === 'loadedmetadata') this.metadataReady = true;
    this.checkBuffer();
  };

  constructor(private video: HTMLVideoElement, private positionRestored: () => boolean = () => true) {
    this.events.forEach(event => video.addEventListener(event, this.update));
  }

  beginLoad() {
    this.pending = true;
    this.metadataReady = false;
    // Each new media load starts gently; only a contiguous buffer can restore speed.
    this.video.defaultPlaybackRate = 1;
    this.video.playbackRate = 1;
  }

  select(rate: number) {
    if (!PLAYBACK_RATES.some(value => value === rate)) return;
    this.preferred = rate;
    // An explicit selection takes effect immediately, even while the video is paused.
    this.pending = false;
    this.video.playbackRate = rate;
  }

  checkBuffer() {
    if (!this.pending || !this.metadataReady || !this.positionRestored() || this.video.seeking) return;
    const { currentTime, duration, buffered } = this.video;
    for (let index = 0; index < buffered.length; index++) {
      if (buffered.start(index) > currentTime + 0.05 || buffered.end(index) <= currentTime) continue;
      const ahead = buffered.end(index) - currentTime;
      // A short final remainder cannot accumulate 10 seconds; accept fully buffered VOD.
      const bufferedToEnd = Number.isFinite(duration) && duration > currentTime && duration - currentTime < BUFFER_SECONDS && buffered.end(index) >= duration - 0.1;
      if (ahead >= BUFFER_SECONDS || bufferedToEnd) {
        this.video.playbackRate = this.preferred;
        this.pending = false;
      }
      return;
    }
  }

  dispose() {
    this.events.forEach(event => this.video.removeEventListener(event, this.update));
    this.pending = false;
  }
}
