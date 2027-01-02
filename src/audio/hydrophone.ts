import { Creature, HydrothermalVent, SimEvent, WORLD_WIDTH } from '../sim/types';
import { clamp } from '../sim/prng';

export interface HydrophoneViewport {
  camX: number;
  camY: number;
  visHalfW: number;
  visHalfH: number;
  zoom: number;
}

export interface SpatialAudioSample {
  pan: number;
  gain: number;
}

/**
 * Map a world coordinate to camera-relative stereo pan and distance attenuation.
 * Zooming into a region focuses acoustic clarity onto organisms inside the microscope lens.
 */
export function computeSpatialAudio(
  wx: number,
  wy: number,
  viewport?: HydrophoneViewport,
  minGainFloor = 0
): SpatialAudioSample {
  if (!viewport) {
    return {
      pan: clamp((wx / WORLD_WIDTH) * 2 - 1, -0.85, 0.85),
      gain: 1,
    };
  }
  const rx = (wx - viewport.camX) / Math.max(80, viewport.visHalfW);
  const ry = (wy - viewport.camY) / Math.max(60, viewport.visHalfH);
  const pan = clamp(rx * 0.85, -0.92, 0.92);
  const normDist = Math.hypot(rx, ry);
  const focusBoost = 1 + clamp((viewport.zoom - 1) * 0.08, 0, 0.25);
  const rawGain =
    normDist <= 0.85
      ? focusBoost
      : focusBoost / (1 + (normDist - 0.85) * 1.45 * (0.75 + viewport.zoom * 0.35));
  return {
    pan,
    gain: clamp(Math.max(minGainFloor, rawGain), 0, 1.25),
  };
}

/**
 * Compute normalized hydrothermal vent acoustic coupling [0..1] based on vent strength
 * and distance from the microscope viewport focus.
 */
export function computeVentProximity(
  vents: readonly HydrothermalVent[],
  ventIntensity: number,
  viewport?: HydrophoneViewport
): number {
  if (ventIntensity <= 0.01 || vents.length === 0) return 0;
  let energy = 0;
  for (let i = 0; i < vents.length; i++) {
    const v = vents[i];
    if (!viewport) {
      energy += v.strength * 0.14;
    } else {
      const dx = v.x - viewport.camX;
      const dy = v.y - viewport.camY;
      const reach = Math.max(240, Math.hypot(viewport.visHalfW, viewport.visHalfH) * 0.85);
      const distNorm = Math.hypot(dx, dy) / reach;
      const proximity = 1 / (1 + distNorm * distNorm * 2.6);
      energy += v.strength * proximity * (0.45 + clamp((viewport.zoom - 1) * 0.22, 0, 0.55));
    }
  }
  return clamp(energy * ventIntensity * 0.65, 0, 1);
}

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
  private ventFilter: BiquadFilterNode | null = null;
  private ventGain: GainNode | null = null;
  private neuralOsc: OscillatorNode | null = null;
  private neuralGain: GainNode | null = null;
  private neuralPanner: StereoPannerNode | null = null;

  private enabled = false;
  private lastChimeTime = 0;
  private lastMedusaTime = 0;
  private lastCourtshipTime = 0;
  private lastSymbiosisTime = 0;
  private lastEcologyTime = 0;
  private lastClickTime = 0;
  private lastChirpTime = 0;
  private lastSongTime = 0;
  private lastEchoTime = 0;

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

  /** Populate frequency-domain FFT bins (length <= 128) for the rolling Bioacoustics spectrogram. */
  getFrequencySpectrum(out: Uint8Array<ArrayBuffer>): boolean {
    if (!this.enabled || !this.analyser) return false;
    this.analyser.getByteFrequencyData(out);
    return true;
  }

  getSampleRate(): number {
    return this.ctx?.sampleRate ?? 44100;
  }

  private buildGraph(ctx: AudioContext): void {
    const master = ctx.createGain();
    master.gain.value = 0.0001;

    // Tap AnalyserNode right before master attenuation so the live dock oscilloscope stays expressive
    const preMix = ctx.createGain();
    preMix.gain.value = 1.0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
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

    // Warm hydrothermal vent sub-bass mineral simmer (scales smoothly when lens hovers over vents)
    const ventFlt = ctx.createBiquadFilter();
    ventFlt.type = 'bandpass';
    ventFlt.frequency.value = 92;
    ventFlt.Q.value = 1.65;

    const vGain = ctx.createGain();
    vGain.gain.value = 0.0001;

    noise.connect(ventFlt);
    ventFlt.connect(vGain);
    vGain.connect(preMix);
    this.ventFilter = ventFlt;
    this.ventGain = vGain;

    // Subtle specimen neural harmonic voice with camera-relative stereo panning
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 293.66;
    const nGain = ctx.createGain();
    nGain.gain.value = 0.0001;
    const nPan = ctx.createStereoPanner();
    nPan.pan.value = 0;
    osc.connect(nGain);
    nGain.connect(nPan);
    nPan.connect(preMix);
    nPan.connect(reverbIn);
    osc.start();

    this.neuralOsc = osc;
    this.neuralGain = nGain;
    this.neuralPanner = nPan;
  }

  /** Modulate underwater ambience, vent simmer, and spatial harmonic responses to simulation events. */
  update(
    meanFluidKE: number,
    events: readonly SimEvent[],
    inspected: Creature | null,
    viewport?: HydrophoneViewport,
    vents: readonly HydrothermalVent[] = [],
    ventIntensity = 1
  ): void {
    if (!this.enabled || !this.ctx || !this.ambientFilter || !this.ambientGain) return;
    const now = this.ctx.currentTime;

    const zoomNorm = viewport ? clamp((viewport.zoom - 1) / 3.6, 0, 1) : 0;
    const energyNorm = clamp(Math.sqrt(meanFluidKE) / 28, 0, 1.5);
    // Zooming in slightly softens wide-tank rush while clarifying fine local acoustics
    this.ambientFilter.frequency.setTargetAtTime(140 + energyNorm * 420 - zoomNorm * 35, now, 0.2);
    this.ambientGain.gain.setTargetAtTime(0.16 + energyNorm * 0.16 - zoomNorm * 0.04, now, 0.2);

    if (this.ventGain && this.ventFilter) {
      const ventProx = computeVentProximity(vents, ventIntensity, viewport);
      this.ventGain.gain.setTargetAtTime(0.0001 + ventProx * 0.22, now, 0.22);
      this.ventFilter.frequency.setTargetAtTime(78 + ventProx * 56, now, 0.25);
    }

    if (this.neuralOsc && this.neuralGain) {
      if (inspected) {
        const drive = clamp(inspected.swimDrive, 0, 1.5);
        const flash = clamp(inspected.biolumFlash, 0, 1);
        const baseFreq = 196 + (inspected.genome.hue / 360) * 180 + drive * 65;
        const spatial = computeSpatialAudio(inspected.x, inspected.y, viewport, 0.25);
        this.neuralOsc.frequency.setTargetAtTime(baseFreq, now, 0.14);
        this.neuralGain.gain.setTargetAtTime((0.012 + flash * 0.028) * Math.min(1.15, spatial.gain), now, 0.12);
        if (this.neuralPanner) {
          this.neuralPanner.pan.setTargetAtTime(spatial.pan, now, 0.12);
        }
      } else {
        this.neuralGain.gain.setTargetAtTime(0.0001, now, 0.18);
      }
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const floor =
        ev.type === 'speciation' ||
        ev.type === 'ecology' ||
        ev.type === 'objective' ||
        ev.type === 'puzzle-win' ||
        ev.type === 'puzzle-fail'
          ? 0.72
          : 0;
      const spatial = computeSpatialAudio(ev.x, ev.y, viewport, floor);
      if (spatial.gain < 0.09) continue;

      if (ev.type === 'puzzle-win') {
        this.playPuzzleWinChord();
      } else if (ev.type === 'puzzle-fail') {
        this.playPuzzleFailCadence();
      } else if (ev.type === 'objective') {
        this.playObjectiveLock();
      } else if (ev.type === 'speciation') {
        this.playSpeciationChord(ev.hue, spatial.pan, spatial.gain);
      } else if (ev.type === 'ecology' && now - this.lastEcologyTime > 2.4) {
        this.playEcologySwell(ev.hue, spatial.gain);
        this.lastEcologyTime = now;
      } else if (ev.type === 'mutagen') {
        this.playMutagenSweep(spatial.pan, spatial.gain);
      } else if (ev.type === 'medusa' && now - this.lastMedusaTime > 0.35) {
        this.playMedusaPulse(ev.hue, spatial.pan, spatial.gain);
        this.lastMedusaTime = now;
      } else if (ev.type === 'predation' && now - this.lastChimeTime > 0.26) {
        this.playPredationPulse(ev.intensity * spatial.gain, spatial.pan);
        this.lastChimeTime = now;
      } else if (ev.type === 'courtship' && now - this.lastCourtshipTime > 0.9) {
        this.playCourtshipInterval(ev.hue, spatial.pan, spatial.gain);
        this.lastCourtshipTime = now;
      } else if (ev.type === 'symbiosis' && now - this.lastSymbiosisTime > 0.85) {
        this.playSymbiosisChime(spatial.pan, spatial.gain);
        this.lastSymbiosisTime = now;
      } else if (ev.type === 'acoustic' && ev.acousticKind) {
        const freq = ev.freqHz ?? 440;
        if (ev.acousticKind === 'click' && now - this.lastClickTime > 0.28) {
          this.playSonarClick(freq, spatial.pan, spatial.gain * ev.intensity);
          this.lastClickTime = now;
        } else if (ev.acousticKind === 'echo' && now - this.lastEchoTime > 0.35) {
          this.playReefEcho(freq, spatial.pan, spatial.gain * ev.intensity);
          this.lastEchoTime = now;
        } else if (ev.acousticKind === 'song' && now - this.lastSongTime > 2.2) {
          this.playWhaleSong(freq, spatial.pan, spatial.gain * ev.intensity);
          this.lastSongTime = now;
        } else if (ev.acousticKind === 'alarm' && now - this.lastClickTime > 0.45) {
          this.playAlarmPing(freq, spatial.pan, spatial.gain * ev.intensity);
          this.lastClickTime = now;
        } else if (ev.acousticKind === 'chirp' && now - this.lastChirpTime > 0.65) {
          this.playContactChirp(freq, spatial.pan, spatial.gain * ev.intensity);
          this.lastChirpTime = now;
        }
      } else if (ev.type === 'birth' && now - this.lastChimeTime > 0.42) {
        this.playDropletChime(ev.hue, ev.intensity * 0.55 * spatial.gain, spatial.pan);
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

  private playMedusaPulse(hue: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const base = 78 + (hue / 360) * 34;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base * 1.4, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.72, now + 0.22);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.065 * gainScale, 0.008, 0.085), now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  private playCourtshipInterval(hue: number, pan: number, gainScale = 1): void {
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
      g.gain.linearRampToValueAtTime(clamp(0.042 * gainScale, 0.006, 0.055), start + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.95);

      osc.connect(g);
      this.routeWetDry(g, pan);
      osc.start(start);
      osc.stop(start + 1.0);
    }
  }

  private playSymbiosisChime(pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Warm pelagic major-sixth dyad (D4 -> B4) signaling cross-species cleaning mutualism
    const notes = [293.66, 493.88];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i];

      const g = this.ctx.createGain();
      const start = now + i * 0.075;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(clamp(0.045 * gainScale, 0.008, 0.06), start + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.85);

      osc.connect(g);
      this.routeWetDry(g, pan);
      osc.start(start);
      osc.stop(start + 0.9);
    }
  }

  private playObjectiveLock(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [587.33, 880.0]; // D5 -> A5 luminous fifth confirmation
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i];

      const g = this.ctx.createGain();
      const start = now + i * 0.065;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.068, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.75);

      osc.connect(g);
      this.routeWetDry(g, i === 0 ? -0.18 : 0.18);
      osc.start(start);
      osc.stop(start + 0.8);
    }
  }

  private playPuzzleWinChord(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Ascending D major-9th pelagic fanfare routed into 4-tap abyssal shimmer reverb
    const notes = [293.66, 369.99, 440.0, 587.33, 659.25];
    const pans = [-0.45, -0.2, 0, 0.22, 0.45];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = i < 2 ? 'triangle' : 'sine';
      osc.frequency.value = notes[i];

      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = 1650;

      const g = this.ctx.createGain();
      const start = now + i * 0.075;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.072, start + 0.045);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 1.85);

      osc.connect(flt);
      flt.connect(g);
      this.routeWetDry(g, pans[i]);
      osc.start(start);
      osc.stop(start + 1.95);
    }
  }

  private playPuzzleFailCadence(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [261.63, 220.0, 174.61];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = notes[i];

      const g = this.ctx.createGain();
      const start = now + i * 0.14;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.052, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.62);

      osc.connect(g);
      this.routeWetDry(g, 0);
      osc.start(start);
      osc.stop(start + 0.68);
    }
  }

  private playEcologySwell(hue: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const rootIdx = Math.floor((hue / 360) * 4) % 4;
    const freqs = [this.scaleHz[rootIdx], this.scaleHz[rootIdx + 3], this.scaleHz[rootIdx + 5]];
    const pans = [-0.35, 0, 0.35];

    for (let i = 0; i < freqs.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freqs[i];

      const g = this.ctx.createGain();
      const start = now + i * 0.08;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(clamp(0.042 * gainScale, 0.01, 0.055), start + 0.28);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 2.1);

      osc.connect(g);
      this.routeWetDry(g, pans[i]);
      osc.start(start);
      osc.stop(start + 2.2);
    }
  }

  private playSpeciationChord(hue: number, pan: number, gainScale = 1): void {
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
      g.gain.linearRampToValueAtTime(clamp(0.068 * gainScale, 0.015, 0.082), start + 0.08);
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
    g.gain.linearRampToValueAtTime(0.11 * clamp(intensity, 0.15, 1.1), now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  private playMutagenSweep(pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(540, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.42);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.085 * gainScale, 0.015, 0.1), now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.52);
  }

  private playSonarClick(freqHz: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = clamp(freqHz, 600, 1800);
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f * 1.18, now);
    osc.frequency.exponentialRampToValueAtTime(f * 0.76, now + 0.032);

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f;
    bp.Q.value = 3.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.052 * gainScale, 0.008, 0.072), now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

    osc.connect(bp);
    bp.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  private playContactChirp(freqHz: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = clamp(freqHz, 280, 900);
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f * 0.9, now);
    osc.frequency.exponentialRampToValueAtTime(f * 1.24, now + 0.095);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.032 * gainScale, 0.005, 0.048), now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  private playWhaleSong(freqHz: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = clamp(freqHz, 110, 290);

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f * 1.08, now);
    osc.frequency.exponentialRampToValueAtTime(f * 0.88, now + 0.75);
    osc.frequency.exponentialRampToValueAtTime(f * 0.96, now + 1.35);

    const over = this.ctx.createOscillator();
    over.type = 'sine';
    over.frequency.setValueAtTime(f * 2.16, now);
    over.frequency.exponentialRampToValueAtTime(f * 1.76, now + 0.75);

    const overGain = this.ctx.createGain();
    overGain.gain.value = 0.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.044 * gainScale, 0.008, 0.058), now + 0.26);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 1.65);

    osc.connect(g);
    over.connect(overGain);
    overGain.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    over.start(now);
    osc.stop(now + 1.75);
    over.stop(now + 1.75);
  }

  private playAlarmPing(freqHz: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = clamp(freqHz, 580, 1500);
    for (let p = 0; p < 2; p++) {
      const start = now + p * 0.085;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, start);
      osc.frequency.exponentialRampToValueAtTime(f * 0.86, start + 0.06);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(clamp(0.036 * gainScale, 0.006, 0.05), start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.075);

      osc.connect(g);
      this.routeWetDry(g, pan);
      osc.start(start);
      osc.stop(start + 0.09);
    }
  }

  private playReefEcho(freqHz: number, pan: number, gainScale = 1): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = clamp(freqHz, 220, 2000);
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, now);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(1200, f * 1.1);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clamp(0.022 * gainScale, 0.004, 0.03), now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    osc.connect(lp);
    lp.connect(g);
    this.routeWetDry(g, pan);
    osc.start(now);
    osc.stop(now + 0.18);
  }
}
