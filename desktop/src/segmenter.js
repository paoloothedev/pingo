// Cuts a 16 kHz mono stream into utterances with a simple energy voice detector: speech starts when the level rises well
// above the running noise floor, and ends after `silenceMs` of quiet or at `maxMs`. Pure logic, no browser APIs.
export const RATE = 16000;

export class Segmenter {
  constructor({ onSegment, silenceMs = 700, maxMs = 14000, minMs = 600, preRollMs = 250, ratio = 3.2, minLevel = 0.006 } = {}) {
    Object.assign(this, { onSegment, silenceMs, maxMs, minMs, preRollMs, ratio, minLevel });
    this.noise = 0.004;
    this.buf = [];
    this.len = 0;
    this.pre = [];
    this.preLen = 0;
    this.speaking = false;
    this.quiet = 0;
    this.startAt = 0;
    this.voiced = 0;
  }

  // `frame`: Float32Array of samples, `at`: wall-clock ms of its first sample
  push(frame, at) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    const frameMs = (frame.length / RATE) * 1000;
    const loud = rms > Math.max(this.minLevel, this.noise * this.ratio);
    if (!this.speaking) {
      // Track the noise floor only while nobody talks (slowly up, quickly down)
      this.noise = loud ? this.noise : this.noise * 0.95 + rms * 0.05;
      this.pre.push(frame); this.preLen += frame.length;
      while (this.preLen - this.pre[0].length > (this.preRollMs / 1000) * RATE) this.preLen -= this.pre.shift().length;
      if (loud) {
        this.speaking = true;
        this.startAt = at - ((this.preLen - frame.length) / RATE) * 1000;
        this.buf = [...this.pre]; this.len = this.preLen;
        this.pre = []; this.preLen = 0;
        this.quiet = 0; this.voiced = frameMs;
      }
      return;
    }
    this.buf.push(frame); this.len += frame.length;
    if (loud) { this.quiet = 0; this.voiced += frameMs; } else this.quiet += frameMs;
    const durMs = (this.len / RATE) * 1000;
    if (this.quiet >= this.silenceMs || durMs >= this.maxMs) this.flush(at + frameMs);
  }

  flush(endAt) {
    if (!this.speaking) return;
    const audio = new Float32Array(this.len);
    let o = 0;
    for (const f of this.buf) { audio.set(f, o); o += f.length; }
    const keep = this.voiced >= this.minMs;
    this.speaking = false; this.buf = []; this.len = 0; this.quiet = 0;
    if (keep) this.onSegment({ audio, at: Math.round(this.startAt), end_at: Math.round(endAt ?? this.startAt + (audio.length / RATE) * 1000) });
  }
}
