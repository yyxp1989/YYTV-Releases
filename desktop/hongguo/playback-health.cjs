function createPlaybackHealthMonitor(onStable) {
  let previous;
  let stalledMs = 0;
  let frozenMs = 0;
  let droppingMs = 0;
  let stableMs = 0;

  return sample => {
    const last = previous;
    previous = sample;
    const elapsed = sample && last ? sample.now - last.now : 0;
    const advance = sample && last ? sample.time - last.time : 0;
    // Seeks, rate changes and background timer gaps break a continuous observation.
    if (elapsed < 1000 || elapsed > 4500 || sample.rate !== last.rate ||
        advance < -0.05 || advance > elapsed / 1000 * sample.rate + 1) {
      stalledMs = frozenMs = droppingMs = stableMs = 0;
      return;
    }

    const frames = sample.frames - last.frames;
    const dropped = sample.dropped - last.dropped;
    const validDrops = last.frames > 0 && frames >= dropped && dropped >= 0;
    const presented = sample.presented - last.presented;
    const rendered = presented >= 0 ? presented : validDrops ? frames - dropped : undefined;
    const presentedFps = rendered === undefined ? null : Math.round(rendered * 1000 / elapsed);
    const dropPercent = validDrops && frames > 0 ? Math.round(100 * dropped / frames) : null;
    const buffered = sample.ready >= 3 && sample.bufferedMs >= 500;
    const previouslyBuffered = last.ready >= 3 && last.bufferedMs >= 500;
    const outcome = (reason, observedMs) => ({ reason, observedMs: Math.round(observedMs), presentedFps, dropPercent });
    const wasStable = stableMs >= 10000;
    stableMs = buffered && previouslyBuffered && sample.hasPicture && last.hasPicture && advance >= 0.4 && rendered > 0
      ? stableMs + elapsed : 0;
    if (!wasStable && stableMs >= 10000) onStable?.();
    stalledMs = advance < 0.05 && buffered === previouslyBuffered ? stalledMs + elapsed : 0;
    if (stalledMs >= 6000) return outcome(buffered ? 'stalled' : 'buffering', stalledMs);

    frozenMs = buffered && previouslyBuffered && advance >= 0.4 && rendered === 0 ? frozenMs + elapsed : 0;
    if (frozenMs >= 6000) return outcome('frozen', frozenMs);

    // At higher playback rates a rising drop counter can coexist with fluid presentation.
    const slowPresentation = rendered !== undefined && rendered * 1000 / elapsed < 18 * Math.min(1, sample.rate);
    droppingMs = buffered && previouslyBuffered && sample.canDowngrade && advance >= 0.4 && slowPresentation &&
      validDrops && frames >= 20 && dropped / frames >= 0.25 ? droppingMs + elapsed : 0;
    if (droppingMs >= 8000) return outcome('dropped', droppingMs);
  };
}

function playbackHealthRecovery(reason, canDowngrade, recovery) {
  if (canDowngrade && (reason !== 'buffering' || recovery.reconnect)) return 'downgraded';
  if (!recovery.reconnect && reason !== 'dropped') return 'reconnect';
}

function coreMediaRecovery({ code, quality, automatic, denied, online, recovery }) {
  if (![2, 3, 4].includes(code) || denied || !online) return;
  // Chromium can report a failed opening Range as a format error. Reconnect before downgrading in that case.
  if ((code === 3 || recovery.reconnect) && automatic && quality === '1080p' && !recovery.downgraded) {
    return 'downgraded';
  }
  if (!recovery.reconnect) return 'reconnect';
}

function coreRecoveryQualityIndices(index, automatic, recovery) {
  if (automatic && index === 0 && !recovery.downgraded) return [0, 1];
  if (automatic && index === 1 && recovery.downgraded && !recovery.reconnect) return [1, 0];
  return [index];
}

if (typeof module !== "undefined") module.exports = { createPlaybackHealthMonitor, playbackHealthRecovery, coreMediaRecovery, coreRecoveryQualityIndices };
