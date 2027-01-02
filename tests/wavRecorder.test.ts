import { describe, expect, it } from 'vitest';
import {
  AcousticClipEvent,
  encodePcm16Wav,
  synthesizeHydrophoneWav,
} from '../src/audio/wavRecorder';
import { PelagosWorld } from '../src/sim/world';
import { getScenarioById } from '../src/sim/scenarios';

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]);
  return out;
}

describe('Lossless Hydrophone WAV Field Recorder', () => {
  it('encodes a standards-compliant 44-byte RIFF/WAVE 16-bit stereo PCM buffer with safe clamping', () => {
    const left = new Float32Array([-2.5, -0.5, 0, 0.5, 2.5]);
    const right = new Float32Array([0.25, -0.25, 1, -1, 0]);
    const wav = encodePcm16Wav(left, right, 22050);

    expect(wav.byteLength).toBe(44 + left.length * 4);
    expect(readAscii(wav, 0, 4)).toBe('RIFF');
    expect(readAscii(wav, 8, 4)).toBe('WAVE');
    expect(readAscii(wav, 12, 4)).toBe('fmt ');
    expect(readAscii(wav, 36, 4)).toBe('data');

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // Stereo
    expect(view.getUint32(24, true)).toBe(22050);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(view.getUint32(40, true)).toBe(left.length * 4);

    // Clamped extremes equal signed int16 min/max without wraparound
    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(44 + 4 * 4, true)).toBe(32767);
  });

  it('synthesizes audible stereo field recordings deterministically across all five bioacoustic voices', () => {
    const events: AcousticClipEvent[] = [
      { relTimeSec: 0.15, freqHz: 980, kind: 'click', pan: -0.6, intensity: 0.9 },
      { relTimeSec: 0.45, freqHz: 460, kind: 'chirp', pan: 0.4, intensity: 0.7 },
      { relTimeSec: 0.7, freqHz: 168, kind: 'song', pan: 0, intensity: 0.85 },
      { relTimeSec: 1.1, freqHz: 880, kind: 'alarm', pan: 0.75, intensity: 0.8 },
      { relTimeSec: 1.35, freqHz: 1120, kind: 'echo', pan: -0.35, intensity: 0.5 },
    ];
    const wavA = synthesizeHydrophoneWav(events, {
      durationSec: 2,
      sampleRate: 16000,
      ventProximity: 0.4,
      fluidEnergy: 0.6,
    });
    const wavB = synthesizeHydrophoneWav(events, {
      durationSec: 2,
      sampleRate: 16000,
      ventProximity: 0.4,
      fluidEnergy: 0.6,
    });

    expect(wavA.byteLength).toBe(44 + 2 * 16000 * 4);
    // Deterministic output for identical seed & event log
    expect(wavA).toEqual(wavB);

    // Verify signal is non-silent and well-bounded
    const view = new DataView(wavA.buffer, wavA.byteOffset, wavA.byteLength);
    let peak = 0;
    for (let off = 44; off < wavA.byteLength; off += 2) {
      const s = Math.abs(view.getInt16(off, true));
      if (s > peak) peak = s;
    }
    expect(peak).toBeGreaterThan(2000);
    expect(peak).toBeLessThanOrEqual(32767);
  });

  it('logs live PelagosWorld acoustic events and exports a bounded WAV payload cleanly', () => {
    const world = new PelagosWorld(20270102);
    world.loadScenario(getScenarioById('twilight-trench'));
    world.sonarPing(760, 450);
    world.stepMany(35);

    const payload = world.exportAudioClipPayload(8);
    expect(payload.durationSec).toBe(8);
    expect(payload.events.length).toBeGreaterThanOrEqual(1);
    for (const ev of payload.events) {
      expect(ev.relTimeSec).toBeGreaterThanOrEqual(0);
      expect(ev.relTimeSec).toBeLessThanOrEqual(8);
      expect(ev.freqHz).toBeGreaterThan(0);
      expect(ev.pan).toBeGreaterThanOrEqual(-1);
      expect(ev.pan).toBeLessThanOrEqual(1);
    }
  });
});
