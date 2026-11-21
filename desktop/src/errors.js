// Turns browser and network errors into something a person can act on
export function explain(e) {
  const m = String(e?.message || e || 'Unknown error');
  if (e?.name === 'NotAllowedError' || /Permission denied|not allowed/i.test(m)) return 'Windows did not allow the recording. Press Start again and allow sharing the screen (and the microphone if asked).';
  if (e?.name === 'NotFoundError') return 'No sound device found. Check your speakers or headphones, then try again.';
  if (e?.name === 'NotReadableError') return 'Another program is using the sound device. Close it and try again.';
  return m;
}
