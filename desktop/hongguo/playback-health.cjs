function createPlaybackHealthMonitor() {
  let previous;
  let stalledMs = 0;
  let frozenMs = 0;
  let droppingMs = 0;

  return sample => {
    const last = previous;
    previous = sample;
    const elapsed = sample && last ? sample.now - last.now : 0;
    if (elapsed < 1000 || elapsed > 4500) {
      stalledMs = frozenMs = droppingMs = 0;
      return;
    }

    const advance = sample.time - last.time;
    // A seek or a change of media timeline starts a new observation window.
    if (advance < -0.05 || advance > elapsed / 1000 * sample.rate + 1) {
      stalledMs = frozenMs = droppingMs = 0;
      return;
    }
    stalledMs = advance < 0.05 ? stalledMs + elapsed : 0;
    if (stalledMs >= 6000) return 'stalled';

    const frames = sample.frames - last.frames;
    const dropped = sample.dropped - last.dropped;
    const valid = last.frames > 0 && frames >= dropped && dropped >= 0;
    frozenMs = valid && advance >= 0.4 && frames === dropped ? frozenMs + elapsed : 0;
    if (frozenMs >= 6000) return 'frozen';

    droppingMs = valid && sample.canDowngrade && advance >= 0.4 && frames >= 20 && dropped / frames >= 0.25
      ? droppingMs + elapsed : 0;
    if (droppingMs >= 8000) return 'dropped';
  };
}

module.exports = { createPlaybackHealthMonitor };
