/**
 * Browser-native microscope video clip recorder (.webm).
 * Composites live WebGL2 fluid optics + Canvas2D organisms with a delicate monograph label
 * onto a compact offscreen surface and records via MediaRecorder with zero external dependencies.
 */
export class ClipRecorder {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private recording = false;
  private startedAtMs = 0;
  private filenameBase = 'pelagos-clip';
  readonly maxDurationSec = 12;

  static isSupported(): boolean {
    if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;
    if (typeof HTMLCanvasElement === 'undefined') return false;
    const proto = HTMLCanvasElement.prototype as unknown as { captureStream?: unknown };
    return typeof proto.captureStream === 'function';
  }

  isRecording(): boolean {
    return this.recording;
  }

  getElapsedSec(nowMs = performance.now()): number {
    if (!this.recording) return 0;
    return Math.max(0, (nowMs - this.startedAtMs) / 1000);
  }

  start(
    sourceWidth: number,
    sourceHeight: number,
    filenameBase: string,
    onAutoStop?: (saved: boolean) => void
  ): boolean {
    if (!ClipRecorder.isSupported() || this.recording) return false;

    const maxW = 1280;
    const scale = sourceWidth > maxW ? maxW / sourceWidth : 1;
    const w = Math.max(320, Math.round((sourceWidth * scale) / 2) * 2);
    const h = Math.max(180, Math.round((sourceHeight * scale) / 2) * 2);

    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) return false;

    const mimeCandidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';

    try {
      const stream = cv.captureStream(30);
      const rec = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_600_000 })
        : new MediaRecorder(stream);

      this.canvas = cv;
      this.ctx = ctx;
      this.recorder = rec;
      this.chunks = [];
      this.filenameBase = filenameBase;
      this.recording = true;
      this.startedAtMs = performance.now();

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: mimeType || 'video/webm' });
        this.chunks = [];
        this.recording = false;
        this.recorder = null;
        const saved = blob.size > 0;
        if (saved) {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          a.href = url;
          a.download = `${this.filenameBase}-${stamp}.webm`;
          a.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
        onAutoStop?.(saved);
      };

      rec.start(250);
      return true;
    } catch {
      this.recording = false;
      this.recorder = null;
      return false;
    }
  }

  captureFrame(
    fluidCanvas: HTMLCanvasElement,
    organismCanvas: HTMLCanvasElement,
    caption: string,
    nowMs = performance.now()
  ): boolean {
    if (!this.recording || !this.ctx || !this.canvas) return false;
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.fillStyle = '#050d14';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(fluidCanvas, 0, 0, w, h);
    ctx.drawImage(organismCanvas, 0, 0, w, h);

    // Subtle darkfield monograph watermark in top-right corner of clip
    ctx.save();
    ctx.font = 'italic 500 14px "Iowan Old Style", Georgia, serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(233, 229, 218, 0.72)';
    ctx.fillText(caption, w - 18, 26);
    ctx.restore();

    if (this.getElapsedSec(nowMs) >= this.maxDurationSec) {
      this.stop();
      return false;
    }
    return true;
  }

  stop(): void {
    if (!this.recording || !this.recorder) return;
    if (this.recorder.state !== 'inactive') {
      this.recorder.stop();
    }
    this.recording = false;
  }
}
