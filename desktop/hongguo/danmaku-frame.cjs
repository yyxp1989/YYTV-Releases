function createDanmakuFrameGate() {
  const interval = 1000 / 60;
  let deadline;

  return (timestamp, reset = false) => {
    if (!reset && deadline !== undefined && timestamp + 0.25 < deadline) return false;
    // Carry the remainder on high-refresh displays so uneven frame intervals still average 60 Hz.
    if (reset || deadline === undefined || timestamp >= deadline + interval) deadline = timestamp + interval;
    else deadline += interval;
    return true;
  };
}

module.exports = { createDanmakuFrameGate };
