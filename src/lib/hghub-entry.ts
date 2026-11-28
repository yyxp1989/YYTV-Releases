let entryExpiresAt = 0;

export function markHghubEntry() {
  entryExpiresAt = performance.now() + 15_000;
}

export function consumeHghubEntry() {
  const fromNavigation = performance.now() < entryExpiresAt;
  entryExpiresAt = 0;
  return fromNavigation;
}
