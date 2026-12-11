// ARPAbet pronunciations for the English vocabulary of this Zipformer model.
export const wakePhrase = {
  label: 'Hey Kitchen',
  matches: [{ tokens: ['HH', 'EY1', 'K', 'IH1', 'CH', 'AH0', 'N'] }],
};

// A six-path beam retains the match when command speech follows the final
// token immediately. Keep Sherpaw's normal acceptance threshold and boost.
export const wakeDetectorOptions = { keywords: [wakePhrase], maxActivePaths: 6 };

/** Map the confirmed match to the sample clock of the local capture worklet. */
export function wakeCaptureStart(endOfBatch: number, sampleRate: number, tokenTimes: readonly number[]) {
  // Sherpa can reset the decoder segment during silence. The token span is
  // meaningful across long standby, but the individual times are not absolute.
  if (tokenTimes.length !== wakePhrase.matches[0].tokens.length ||
      tokenTimes.some((time, i) => !Number.isFinite(time) || time < 0 || (i > 0 && time < tokenTimes[i - 1]))) {
    return undefined;
  }
  const span = tokenTimes[tokenTimes.length - 1] - tokenTimes[0];
  if (span <= 0) return undefined;
  // The pinned encoder takes 45 ten-ms frames per 32-frame hop, and a hit
  // requires at least one trailing 40-ms decoder blank. These frames have
  // already arrived after the match even when the next word starts immediately.
  const confirmationSeconds = (45 - 32) * 0.01 + 0.04;
  return Math.max(0, endOfBatch - Math.floor((Math.min(span, 1) + confirmationSeconds) * sampleRate));
}
