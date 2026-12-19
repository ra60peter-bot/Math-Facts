// Verify every word alignment against captured sound. Decoder boundaries can
// include leading silence even when they are nonzero. Keep only 10ms energy
// windows, never recordings, and never gate the audio sent to recognition.
export class SpeechOnset {
  private frames: number[] = [];
  private sum = 0;
  private count = 0;
  private frameSize = 160;

  add(samples: Float32Array, sampleRate: number) {
    this.frameSize = Math.max(1, Math.round(sampleRate / 100));
    for (const value of samples) {
      this.sum += value * value;
      if (++this.count === this.frameSize) {
        this.frames.push(Math.sqrt(this.sum / this.count));
        this.sum = 0;
        this.count = 0;
      }
    }
  }

  // The first audible consonant stops the clock, not the louder vowel or the
  // final transcript. Confirm sustained sound, then backdate to its first
  // frame. A little look-behind includes consonants preceding model alignment.
  resolve(start: number, end: number): number | undefined {
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start) return undefined;
    if (end > (this.frames.length + 1) / 100) return undefined;
    const frames = this.frames.slice(0, Math.ceil(end * 100));
    if (frames.length < 8) return undefined;
    const sorted = [...frames].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.2)];
    // A 150ms word following 4.8s of silence occupies less than 5% of the
    // recording. Use the strongest sustained 30ms rather than discarding it.
    let peak = 0;
    for (let i = 2; i < frames.length; i++) {
      peak = Math.max(peak, Math.min(frames[i - 2], frames[i - 1], frames[i]));
    }
    if (peak <= floor * 2 || peak < 0.00001) return undefined;
    const threshold = Math.max(floor * 3, peak * 0.02, 0.00001);
    let runStart = -1, active = 0, gap = 0;
    const candidates: number[] = [];
    const finishRun = () => {
      if (active >= 3 && runStart >= 0) candidates.push(runStart / 100);
      runStart = -1; active = 0; gap = 0;
    };
    for (let index = Math.max(0, Math.floor((start - 0.12) * 100)); index < frames.length; index++) {
      if (frames[index] > threshold) {
        if (runStart < 0) runStart = index;
        active++; gap = 0;
      } else if (runStart >= 0 && ++gap > 4) finishRun();
    }
    finishRun();
    return candidates[0];
  }
}
