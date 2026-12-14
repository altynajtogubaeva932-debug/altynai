export function float32ToBase64Pcm16(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export class AvatarAudioOutput {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNode: GainNode | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(64));
  private timeData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(128));
  private muted = false;

  public ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioContext({ sampleRate: 24000 });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.analyser.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.timeData = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
  }

  public queuePcm24kChunk(base64Pcm: string, onEnded?: () => void) {
    const ctx = this.ensureContext();
    if (!this.analyser) return;

    const samples = base64Pcm16ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);

    const now = ctx.currentTime;
    if (this.nextStartTime < now + 0.02) {
      this.nextStartTime = now + 0.02;
    }

    const startAt = this.nextStartTime;
    this.nextStartTime = startAt + buffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        onEnded?.();
      }
    };
    source.start(startAt);
  }

  public async playWavBase64(base64Wav: string, onEnded?: () => void): Promise<void> {
    const ctx = this.ensureContext();
    if (!this.analyser) return;

    this.stopAll();

    const binary = atob(base64Wav);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        onEnded?.();
      }
    };
    source.start(ctx.currentTime + 0.02);
    this.nextStartTime = ctx.currentTime + 0.02 + audioBuffer.duration;
  }

  public stopAll() {
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources.clear();
    if (this.ctx) {
      this.nextStartTime = this.ctx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
  }

  public isPlaying(): boolean {
    return this.activeSources.size > 0;
  }

  public sampleMetrics(): { rms: number; speechBand: number; bars: number[] } {
    if (!this.analyser || this.activeSources.size === 0) {
      return { rms: 0, speechBand: 0, bars: [0, 0, 0, 0, 0, 0, 0, 0] };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const v = (this.timeData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.min(1, Math.sqrt(sumSq / this.timeData.length) * 3.2);

    this.analyser.getByteFrequencyData(this.freqData);
    // Human speech formants reside roughly in bins 2..24 at 24kHz / 256 FFT (~187Hz - 2250Hz)
    let bandSum = 0;
    const bandCount = 22;
    for (let i = 2; i < 2 + bandCount && i < this.freqData.length; i++) {
      bandSum += this.freqData[i] / 255;
    }
    const speechBand = Math.min(1, (bandSum / bandCount) * 2.2);

    const bars: number[] = [];
    for (let b = 0; b < 8; b++) {
      const idx = 2 + b * 3;
      const val = (this.freqData[idx] ?? 0) / 255;
      bars.push(Math.min(1, val * 1.3));
    }

    return { rms, speechBand, bars };
  }

  public playDialTone(): () => void {
    const ctx = this.ensureContext();
    let stopped = false;
    let timer: number | undefined;

    const ringBurst = () => {
      if (stopped) return;
      const now = ctx.currentTime;
      const notes = [392.0, 587.33]; // G4 - D5 warm open fifth (dombyra-inspired)
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.48);
      });
      timer = window.setTimeout(ringBurst, 1900);
    };

    ringBurst();

    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }

  public dispose() {
    this.stopAll();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close();
    }
    this.ctx = null;
    this.analyser = null;
    this.gainNode = null;
  }
}
