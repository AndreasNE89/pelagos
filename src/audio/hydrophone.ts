import { Creature, SimEvent, WORLD_WIDTH } from '../sim/types';
import { clamp } from '../sim/prng';

/**
 * Procedural Web Audio underwater hydrophone synthesizer with:
 * - Filtered oceanic current bed tracking Navier-Stokes kinetic energy & user stirring
 * - 4-tap Feedback Delay Network (FDN) abyssal shimmer reverb for submarine spaciousness
 * - Just-intonation pelagic chimes on birth & speciation, soft jet thumps for medusae & predation
 * - Inspected specimen neural sonification voice
 * - Real-time AnalyserNode feeding a live miniature oscilloscope in the dock
 */
export class HydrophoneAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private mixBus: GainNode | null = null;
  private reverbBus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private ambientFilter: BiquadFilterNode | null = null;
  private ambientGain: GainNode | null = null;
  private neuralOsc: OscillatorNode | null = null;
  private neuralGain: GainNode | null = null;

  private enabled = false;
  private lastChimeTime = 0;
  private lastMedusaTime = 0;
  private lastCourtshipTime = 0;

  // Pentatonic-just harmonic ratios (D minor / Dorian pelagic scale)
  private readonly scaleHz = [146.83, 174.61, 196.0, 220.0, 261.63, 293.66, 349.23, 392.0, 440.0, 523.25];

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    if (this.enabled) {
      this.disable();
    } else {
      this.enable();
    }
    return this.enabled;
  }

  enable(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.buildGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.enabled = true;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(0.38, this.ctx.currentTime, 0.28);
    }
  }

  disable(): void {
    this.enabled = false;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.18);
    }
  }

  /** Populate a Uint8Array time-domain waveform buffer for the dock micro-oscilloscope. */
  getWaveform(out: Uint8Array<ArrayBuffer>): boolean {
    if (!this.enabled || !this.analyser) return false;
    this.analyser.getByteTimeDomainData(out);
    return true;
  }

  private buildGraph(ctx: AudioContext): void {
    const master = ctx.createGain();
    master.gain.value = 0.0001;

    // Tap AnalyserNode right before master attenuation so the live dock oscilloscope stays expressive
    const preMix = ctx.createGain();
    preMix.gain.value = 1.0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.65;

    preMix.connect(analyser);
    preMix.connect(master);
    master.connect(ctx.destination);
    this.masterGain = master;
    this.analyser = analyser;

    // 4-tap algorithmic Abyssal Reverb (warm damped multi-tap feedback delay network)
    const reverbIn = ctx.createGain();
    reverbIn.gain.value = 0.55;
    const reverbOut = ctx.createGain();
    reverbOut.gain.value = 0.36;
    reverbOut.connect(preMix);

    const tapTimes = [0.113, 0.179, 0.263, 0.349];
    const tapPans = [-0.65, 0.65, -0.35, 0.35];
    for (let i = 0; i < tapTimes.length; i++) {
      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = tapTimes[i];

      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1450 - i * 160;

      const fb = ctx.createGain();
      fb.gain.value = 0.44;

      const panner = ctx.createStereoPanner();
      panner.pan.value = tapPans[i];

      reverbIn.connect(delay);
      delay.connect(damp);
      damp.connect(fb);
      fb.connect(delay);
      damp.connect(panner);
      panner.connect(reverbOut);
    }
    this.reverbBus = reverbIn;
    this.mixBus = preMix;

    // 3-second looped brownian/pink noise buffer for silky underwater hydrophone ambience
    const sr = ctx.sampleRate;
    const len = sr * 3;
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2) * 0.65;
      }
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 185;
    filter.Q.value = 1.4;

    const ambGain = ctx.createGain();
    ambGain.gain.value = 0.22;

    noise.connect(filter);
    filter.connect(ambGain);
    ambGain.connect(preMix);
    noise.start();

    this.ambientFilter = filter;
    this.ambientGain = ambGain;

    // Subtle specimen neural harmonic voice
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 293.66;
    const nGain = ctx.createGain();
    nGain.gain.value = 0.0001;
    osc.connect(nGain);
    nGain.connect(preMix);
    nGain.connect(reverbIn);
    osc.start();

    this.neuralOsc = osc;
    this.neuralGain = nGain;
  }

  /** Modulate underwater ambience and play harmonic responses to simulation events. */
  update(meanFluidKE: number, events: readonly SimEvent[], inspected: Creature | null): void {
    if (!this.enabled || !this.ctx || !this.ambientFilter || !this.ambientGain) return;
    const now = this.ctx.currentTime;

    const energyNorm = clamp(Math.sqrt(meanFluidKE) / 28, 0, 1.5);
    this.ambientFilter.frequency.setTargetAtTime(140 + energyNorm * 420, now, 0.2);
    this.ambientGain.gain.setTargetAtTime(0.16 + energyNorm * 0.16, now, 0.2);

    if (this.neuralOsc && this.neuralGain) {
      if (inspected) {
        const drive = clamp(inspected.swimDrive, 0, 1.5);
        const flash = clamp(inspected.biolumFlash, 0, 1);
        const baseFreq = 196 + (inspected.genome.hue / 360) * 180 + drive * 65;
        this.neuralOsc.frequency.setTargetAtTime(baseFreq, now, 0.14);
        this.neuralGain.gain.setTargetAtTime(0.012 + flash * 0.028, now, 0.12);
      } else {
        this.neuralGain.gain.setTargetAtTime(0.0001, now, 0.18);
      }
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const pan = clamp((ev.x / WORLD_WIDTH) * 2 - 1, -0.85, 0.85);

      if (ev.type === 'speciation') {
        this.playSpeciationChord(ev.hue, pan);
      } else if (ev.type === 'mutagen') {
        this.playMutagenSweep(pan);
      } else if (ev.type === 'medusa' && now - this.lastMedusaTime > 0.35) {
        this.playMedusaPulse(ev.hue, pan);
        this.lastMedusaTime = now;
      } else if (ev.type === 'predation' && now - this.lastChimeTime > 0.26) {
        this.playPredationPulse(ev.intensity, pan);
        this.lastChimeTime = now;
      } else if (ev.type === 'courtship' && now - this.lastCourtshipTime > 0.9) {
        this.playCourtshipInterval(ev.hue, pan);
        this.lastCourtshipTime = now;
      } else if (ev.type === 'birth' && now - this.lastChimeTime > 0.42) {
        this.playDropletChime(ev.hue, ev.intensity * 0.55, pan);
        this.lastChimeTime = now;
      }
    }
  }

  notifyStir(speed: number): void {
    if (!this.enabled || !this.ctx || !this.ambientFilter) return;
    const boost = clamp(speed * 1.4, 0, 460);
    this.ambientFilter.frequency.setTargetAtTime(220 + boost, this.ctx.currentTime, 0.08);
  }

  private routeWetDry(node: AudioNode, pan: number): void {
    if (!this.ctx || !this.mixBus) return;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    node.connect(panner);
    panner.connect(this.mixBus);
    if (this.reverbBus) {
      panner.connect(this.reverbBus);
    }
  }

  private playDropletChime(hue: number, gainPeak: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const idx = Math.floor((hue / 360) * this.scaleHz.length) % this.scaleHz.length;
    const freq = this.scaleHz[idx] * 2;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.96, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.045);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(gainPeak * 0.13, 0.015, 0.1), now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.7);
  }

  private playMedusaPulse(hue: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const base = 78 + (hue / 360) * 34;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base * 1.4, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.72, now + 0.22);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.065, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  private playCourtshipInterval(hue: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const idx = Math.floor((hue / 360) * 6) % 6;
    const root = this.scaleHz[idx] * 2;
    const fifth = root * 1.498;
    const notes = [root, fifth];

    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i];

      const g = this.ctx.createGain();
      const start = now + i * 0.09;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.042, start + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.95);

      osc.connect(g);
      this.routeWetDry(g, pan);
      osc.start(start);
      osc.stop(start + 1.0);
    }
  }

  private playSpeciationChord(hue: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const rootIdx = Math.floor((hue / 360) * 5) % 5;
    const freqs = [this.scaleHz[rootIdx], this.scaleHz[rootIdx + 2], this.scaleHz[rootIdx + 4]];

    for (let i = 0; i < freqs.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freqs[i];

      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = 1100;

      const g = this.ctx.createGain();
      const start = now + i * 0.055;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.068, start + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 1.55);

      osc.connect(flt);
      flt.connect(g);
      this.routeWetDry(g, pan);
      osc.start(start);
      osc.stop(start + 1.65);
    }
  }

  private playPredationPulse(intensity: number, pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.16);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11 * clamp(intensity, 0.3, 1), now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  private playMutagenSweep(pan: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.42);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.085, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.52);
  }
}
