/**
 * Web Audio API synthetic ringtone engine for remote "Ring Child's Phone" alerts.
 * Works across browsers without external audio files and cleanly releases resources on stop.
 */
class RingtonePlayer {
  private ctx: AudioContext | null = null;
  private intervalId: number | null = null;
  private autoStopTimerId: number | null = null;
  private isPlaying = false;

  private playChimePulse() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [880, 1108.73, 1318.51]; // Clear A5 - C#6 - E6 triad

    notes.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);

      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.12 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.42);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.45);
    });

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([300, 150, 300]);
      } catch {
        // Vibration not supported or blocked
      }
    }
  }

  public start(autoStopMs = 10_000, onAutoStop?: () => void): boolean {
    if (this.isPlaying) return true;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.isPlaying = true;
      this.playChimePulse();
      this.intervalId = window.setInterval(() => {
        if (this.isPlaying) {
          this.playChimePulse();
        }
      }, 1400);
      if (autoStopMs > 0) {
        this.autoStopTimerId = window.setTimeout(() => {
          this.stop();
          onAutoStop?.();
        }, autoStopMs);
      }
      return true;
    } catch {
      return false;
    }
  }

  public stop(): void {
    this.isPlaying = false;
    if (this.autoStopTimerId !== null) {
      window.clearTimeout(this.autoStopTimerId);
      this.autoStopTimerId = null;
    }
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // ignore
      }
    }
  }
}

export const ringtonePlayer = new RingtonePlayer();
