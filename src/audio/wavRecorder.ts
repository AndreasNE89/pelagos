import { AcousticKind } from '../sim/types';
import { clamp } from '../sim/prng';

export interface AcousticClipEvent {
  /** Offset in seconds from the start of the rendered clip [0..durationSec]. */
  relTimeSec: number;
  freqHz: number;
  kind: AcousticKind;
  /** Stereo pan in [-1..1]. */
  pan: number;
  /** Relative amplitude [0..1.2]. */
  intensity: number;
}

export interface HydrophoneWavOptions {
  durationSec?: number;
  sampleRate?: number;
  ventProximity?: number;
  fluidEnergy?: number;
  seed?: number;
}

/**
 * Encode stereo float32 channels [-1..1] into a standards-compliant 16-bit PCM RIFF/WAVE file.
 * Pure, dependency-free, works identically on macOS, iPad Safari, Windows, and headless tests.
 */
export function encodePcm16Wav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Uint8Array {
  const frameCount = Math.min(left.length, right.length);
  const channels = 2;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const sr = Math.max(8000, Math.round(sampleRate));
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(off + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk length
  view.setUint16(20, 1, true); // Linear PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < frameCount; i++) {
    const l = clamp(left[i], -1, 1);
    const r = clamp(right[i], -1, 1);
    view.setInt16(off, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    view.setInt16(off + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    off += 4;
  }

  return new Uint8Array(buffer);
}

/** Deterministic fast xorshift32 noise helper for reproducible ambient current texture. */
function nextNoise(state: { s: number }): number {
  let x = state.s | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.s = x;
  return ((x >>> 0) / 0xffffffff) * 2 - 1;
}

/**
 * Synthesize a lossless stereo underwater hydrophone field recording from logged bioacoustic events,
 * filtered oceanic current ambience, optional hydrothermal vent simmer, and a damped stereo echo.
 */
export function synthesizeHydrophoneWav(
  events: readonly AcousticClipEvent[],
  options: HydrophoneWavOptions = {}
): Uint8Array {
  const durationSec = clamp(options.durationSec ?? 8, 1, 20);
  const sampleRate = clamp(Math.round(options.sampleRate ?? 22050), 8000, 48000);
  const ventProx = clamp(options.ventProximity ?? 0.25, 0, 1);
  const energy = clamp(options.fluidEnergy ?? 0.45, 0, 1.5);
  const numSamples = Math.round(durationSec * sampleRate);

  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);
  const dryL = new Float32Array(numSamples);
  const dryR = new Float32Array(numSamples);

  // 1. Silky underwater brown/pink current bed + hydrothermal vent sub-bass simmer
  const noiseState = { s: (options.seed ?? 20270102) | 1 };
  let bL = 0;
  let bR = 0;
  let vL = 0;
  let vR = 0;
  const ambGain = 0.045 + energy * 0.045;
  const ventGain = ventProx * 0.09;
  const twoPi = Math.PI * 2;
  const fadeSamples = Math.min(Math.round(sampleRate * 0.25), Math.floor(numSamples * 0.1));

  for (let i = 0; i < numSamples; i++) {
    const nL = nextNoise(noiseState);
    const nR = nextNoise(noiseState);
    bL = 0.992 * bL + nL * 0.036;
    bR = 0.992 * bR + nR * 0.036;
    // Gentle ocean swell low-pass modulation
    const swell = 0.8 + 0.2 * Math.sin((i / sampleRate) * 0.65);
    const envFade =
      i < fadeSamples
        ? i / fadeSamples
        : i > numSamples - fadeSamples
          ? (numSamples - i) / fadeSamples
          : 1;

    let sampleL = bL * ambGain * swell * 12;
    let sampleR = bR * ambGain * swell * 12;

    if (ventGain > 0.001) {
      vL = 0.997 * vL + nL * 0.018;
      vR = 0.997 * vR + nR * 0.018;
      const rumble = Math.sin((i / sampleRate) * twoPi * 62) * 0.016 * ventProx;
      sampleL += (vL * 9 + rumble) * ventGain;
      sampleR += (vR * 9 + rumble * 0.9) * ventGain;
    }

    left[i] = sampleL * envFade;
    right[i] = sampleR * envFade;
  }

  // 2. Render each captured bioacoustic event with faithful marine synthesis envelopes
  const addVoice = (ev: AcousticClipEvent) => {
    const startIdx = Math.floor(ev.relTimeSec * sampleRate);
    if (startIdx >= numSamples) return;
    const pan = clamp(ev.pan, -0.95, 0.95);
    const gainL = Math.cos((pan + 1) * Math.PI * 0.25);
    const gainR = Math.sin((pan + 1) * Math.PI * 0.25);
    const amp = clamp(ev.intensity, 0.08, 1.15);

    if (ev.kind === 'click') {
      const len = Math.round(sampleRate * 0.055);
      const baseF = clamp(ev.freqHz, 600, 1800);
      let phase = 0;
      for (let j = 0; j < len; j++) {
        const idx = startIdx + j;
        if (idx < 0 || idx >= numSamples) continue;
        const t = j / sampleRate;
        const env = Math.min(1, t / 0.003) * Math.exp(-t * 58);
        const f = baseF * (1.18 - (j / len) * 0.42);
        phase += (twoPi * f) / sampleRate;
        const sig = Math.sin(phase) * env * 0.14 * amp;
        dryL[idx] += sig * gainL;
        dryR[idx] += sig * gainR;
      }
    } else if (ev.kind === 'chirp') {
      const len = Math.round(sampleRate * 0.24);
      const baseF = clamp(ev.freqHz, 260, 920);
      let phase = 0;
      for (let j = 0; j < len; j++) {
        const idx = startIdx + j;
        if (idx < 0 || idx >= numSamples) continue;
        const t = j / sampleRate;
        const env = Math.min(1, t / 0.018) * Math.exp(-t * 14);
        const f = baseF * (0.9 + (j / len) * 0.34);
        phase += (twoPi * f) / sampleRate;
        const sig = Math.sin(phase) * env * 0.09 * amp;
        dryL[idx] += sig * gainL;
        dryR[idx] += sig * gainR;
      }
    } else if (ev.kind === 'song') {
      const len = Math.round(sampleRate * 1.45);
      const baseF = clamp(ev.freqHz, 110, 290);
      let phase = 0;
      let overPhase = 0;
      for (let j = 0; j < len; j++) {
        const idx = startIdx + j;
        if (idx < 0 || idx >= numSamples) continue;
        const t = j / sampleRate;
        const frac = j / len;
        const env = Math.min(1, t / 0.22) * Math.exp(-Math.max(0, t - 0.18) * 2.1);
        const f = baseF * (1.06 - Math.sin(frac * Math.PI) * 0.16);
        phase += (twoPi * f) / sampleRate;
        overPhase += (twoPi * f * 2) / sampleRate;
        const sig = (Math.sin(phase) + Math.sin(overPhase) * 0.18) * env * 0.11 * amp;
        dryL[idx] += sig * gainL;
        dryR[idx] += sig * gainR;
      }
    } else if (ev.kind === 'alarm') {
      const baseF = clamp(ev.freqHz, 580, 1500);
      for (let pulse = 0; pulse < 2; pulse++) {
        const pOff = startIdx + Math.round(pulse * 0.085 * sampleRate);
        const len = Math.round(sampleRate * 0.075);
        let phase = 0;
        for (let j = 0; j < len; j++) {
          const idx = pOff + j;
          if (idx < 0 || idx >= numSamples) continue;
          const t = j / sampleRate;
          const env = Math.min(1, t / 0.008) * Math.exp(-t * 28);
          const f = baseF * (1 - (j / len) * 0.14);
          phase += (twoPi * f) / sampleRate;
          const sig = Math.sin(phase) * env * 0.085 * amp;
          dryL[idx] += sig * gainL;
          dryR[idx] += sig * gainR;
        }
      }
    } else {
      // Hushed reef canyon echo tap
      const len = Math.round(sampleRate * 0.16);
      const baseF = clamp(ev.freqHz, 220, 2000);
      let phase = 0;
      for (let j = 0; j < len; j++) {
        const idx = startIdx + j;
        if (idx < 0 || idx >= numSamples) continue;
        const t = j / sampleRate;
        const env = Math.min(1, t / 0.012) * Math.exp(-t * 22);
        phase += (twoPi * baseF) / sampleRate;
        const sig = Math.sin(phase) * env * 0.06 * amp;
        dryL[idx] += sig * gainL;
        dryR[idx] += sig * gainR;
      }
    }
  };

  for (let i = 0; i < events.length; i++) {
    addVoice(events[i]);
  }

  // 3. Soft stereo abyssal multi-tap reflection for underwater spaciousness
  const tap1 = Math.round(0.17 * sampleRate);
  const tap2 = Math.round(0.31 * sampleRate);
  for (let i = 0; i < numSamples; i++) {
    let wL = dryL[i];
    let wR = dryR[i];
    if (i >= tap1) {
      wL += dryR[i - tap1] * 0.28;
      wR += dryL[i - tap1] * 0.28;
    }
    if (i >= tap2) {
      wL += dryL[i - tap2] * 0.16;
      wR += dryR[i - tap2] * 0.16;
    }
    // Gentle soft limiter preventing harsh clipping during dense choruses
    left[i] = Math.tanh((left[i] + wL) * 1.12);
    right[i] = Math.tanh((right[i] + wR) * 1.12);
  }

  return encodePcm16Wav(left, right, sampleRate);
}

/** Trigger a browser download for a binary artifact (lossless WAV field recording). */
export function downloadBinaryArtifact(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  const safeBuf = new Uint8Array(bytes.byteLength);
  safeBuf.set(bytes);
  const blob = new Blob([safeBuf], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
