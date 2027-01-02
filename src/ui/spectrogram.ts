import { ACOUSTIC_STRIDE } from '../sim/acoustics';
import { RenderFramePacket } from '../sim/framePacker';
import { clamp } from '../sim/prng';

const MIN_FREQ_HZ = 90;
const MAX_FREQ_HZ = 2200;
const LOG_SPAN = Math.log(MAX_FREQ_HZ / MIN_FREQ_HZ);

/**
 * Compact darkfield rolling hydrophone waterfall spectrogram.
 * Displays live Web Audio FFT bins when hydrophone audio is active, and seamlessly
 * falls back to modeling active simulation wavefront frequencies when muted.
 */
export class HydrophoneSpectrogram {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly fftBins = new Uint8Array(128);
  private readonly colBins: Float32Array;
  private readonly width: number;
  private readonly height: number;
  private readonly rowImage: ImageData;
  private lastTickDrawn = -1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.width = canvas.width;
    this.height = canvas.height;
    this.colBins = new Float32Array(this.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize spectrogram 2D context');
    }
    this.ctx = ctx;
    this.rowImage = ctx.createImageData(1, this.height);
    this.clear();
  }

  clear(): void {
    this.ctx.fillStyle = '#051018';
    this.ctx.fillRect(0, 0, this.width, this.height);
    this.lastTickDrawn = -1;
  }

  private freqToRow(freqHz: number): number {
    const f = clamp(freqHz, MIN_FREQ_HZ, MAX_FREQ_HZ);
    const norm = Math.log(f / MIN_FREQ_HZ) / LOG_SPAN;
    return clamp(Math.round((1 - norm) * (this.height - 1)), 0, this.height - 1);
  }

  /**
   * Append one scrolling time slice (2px wide for crisp legibility across 20-60 FPS displays)
   * from either live Web Audio FFT or active simulation waves.
   * Returns `'fft'` or `'model'` so the UI label accurately reports the signal source.
   */
  pushFrame(
    frame: RenderFramePacket,
    sampleFft: ((out: Uint8Array<ArrayBuffer>) => boolean) | null,
    sampleRate = 44100
  ): 'fft' | 'model' {
    const col = this.colBins;
    col.fill(0);
    const stepPx = 2;

    let mode: 'fft' | 'model' = 'model';
    if (sampleFft && sampleFft(this.fftBins as Uint8Array<ArrayBuffer>)) {
      mode = 'fft';
      const binHz = sampleRate / (this.fftBins.length * 2);
      for (let y = 0; y < this.height; y++) {
        const norm = 1 - y / Math.max(1, this.height - 1);
        const f = MIN_FREQ_HZ * Math.exp(norm * LOG_SPAN);
        const bin = clamp(Math.round(f / Math.max(1, binHz)), 1, this.fftBins.length - 1);
        const val = this.fftBins[bin] / 255;
        col[y] = val * val * 1.4;
      }
    } else {
      // Avoid scrolling blank duplicates while simulation is paused
      if (frame.tick === this.lastTickDrawn) return mode;
      this.lastTickDrawn = frame.tick;

      const aBuf = frame.buffers.acoustics;
      const count = frame.acousticCount;
      // Soft abyssal floor shimmer
      for (let y = Math.floor(this.height * 0.72); y < this.height; y++) {
        col[y] = 0.05 + (y / this.height) * 0.06;
      }
      for (let i = 0; i < count; i++) {
        const o = i * ACOUSTIC_STRIDE;
        const kindCode = Math.round(aBuf[o + 5]);
        const alpha = aBuf[o + 7];
        const freq = aBuf[o + 8] > 20 ? aBuf[o + 8] : 440;
        const centerRow = this.freqToRow(freq);
        // Clicks/echoes leave crisp narrow streaks; whale songs paint wider glowing bands
        const spread = kindCode === 2 ? 5 : kindCode === 0 || kindCode === 4 ? 2 : 3;
        const boost = kindCode === 4 ? 0.58 : kindCode === 0 ? 0.96 : kindCode === 3 ? 0.88 : 0.76;
        for (let dy = -spread; dy <= spread; dy++) {
          const r = centerRow + dy;
          if (r < 0 || r >= this.height) continue;
          const falloff = 1 - Math.abs(dy) / (spread + 1);
          const v = clamp(alpha * boost * falloff, 0, 1);
          if (v > col[r]) col[r] = v;
        }
      }
    }

    // Shift waterfall left and paint newest frequency column on the right edge
    this.ctx.drawImage(this.canvas, -stepPx, 0);
    const data = this.rowImage.data;
    for (let y = 0; y < this.height; y++) {
      const v = clamp(col[y], 0, 1);
      const p = y * 4;
      // Dark pelagic slate -> seafoam teal -> luminous amber-pearl peak
      if (v < 0.04) {
        // Ultra-subtle log-grid horizon hairlines (1 kHz / 450 Hz)
        const isGrid = y === 16 || y === 34;
        data[p] = isGrid ? 14 : 5;
        data[p + 1] = isGrid ? 34 : 16;
        data[p + 2] = isGrid ? 46 : 24;
      } else if (v < 0.5) {
        const t = v / 0.5;
        data[p] = Math.round(5 + t * 44);
        data[p + 1] = Math.round(16 + t * 148);
        data[p + 2] = Math.round(24 + t * 142);
      } else {
        const t = (v - 0.5) / 0.5;
        data[p] = Math.round(49 + t * 194);
        data[p + 1] = Math.round(164 + t * 72);
        data[p + 2] = Math.round(166 + t * 42);
      }
      data[p + 3] = 255;
    }
    for (let dx = 0; dx < stepPx; dx++) {
      this.ctx.putImageData(this.rowImage, this.width - stepPx + dx, 0);
    }
    return mode;
  }
}
