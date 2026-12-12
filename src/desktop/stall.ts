// Detects a capture helper that stopped producing images. Checks normally run every
// second, so a long gap means the workstation slept or the relay was disconnected;
// the helper then gets a fresh allowance instead of ending an unattended session.
export function stallDetector(limit = 10_000, gap = 5000, now: () => number = Date.now) {
  let progressAt: number | undefined;
  let checkedAt: number | undefined;
  return {
    progress() { progressAt = now(); },
    stalled() {
      const time = now();
      if (progressAt !== undefined && checkedAt !== undefined && time - checkedAt > gap) progressAt = time;
      checkedAt = time;
      return progressAt !== undefined && time - progressAt > limit;
    },
  };
}
