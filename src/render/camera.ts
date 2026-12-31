import { WORLD_HEIGHT, WORLD_WIDTH } from '../sim/types';
import { clamp } from '../sim/prng';

/**
 * Smooth microscope viewport camera supporting pan, cursor-anchored zoom, and smooth specimen tracking.
 * World coordinates span [0, WORLD_WIDTH] x [0, WORLD_HEIGHT].
 */
export class Camera {
  x = WORLD_WIDTH * 0.5;
  y = WORLD_HEIGHT * 0.5;
  zoom = 1.0;

  targetX = WORLD_WIDTH * 0.5;
  targetY = WORLD_HEIGHT * 0.5;
  targetZoom = 1.0;

  viewWidth = 1280;
  viewHeight = 720;

  readonly minZoom = 0.85;
  readonly maxZoom = 4.6;

  resize(width: number, height: number): void {
    this.viewWidth = Math.max(1, width);
    this.viewHeight = Math.max(1, height);
  }

  /** Pixels per world unit at zoom = 1.0 (covers viewport cleanly with subtle edge framing). */
  getBaseScale(): number {
    return Math.max(this.viewWidth / WORLD_WIDTH, this.viewHeight / WORLD_HEIGHT);
  }

  getScale(): number {
    return this.getBaseScale() * this.zoom;
  }

  /** Equivalent microscope objective magnification label (e.g. 10x .. 46x). */
  getMagnification(): number {
    return Math.round(this.zoom * 10);
  }

  resetView(): void {
    this.targetX = WORLD_WIDTH * 0.5;
    this.targetY = WORLD_HEIGHT * 0.5;
    this.targetZoom = 1.0;
  }

  focusOn(wx: number, wy: number, zoom?: number): void {
    this.targetX = clamp(wx, 60, WORLD_WIDTH - 60);
    this.targetY = clamp(wy, 60, WORLD_HEIGHT - 60);
    if (zoom !== undefined) {
      this.targetZoom = clamp(zoom, this.minZoom, this.maxZoom);
    }
  }

  panByScreen(dx: number, dy: number): void {
    const invScale = 1 / this.getScale();
    this.targetX = clamp(this.targetX - dx * invScale, 40, WORLD_WIDTH - 40);
    this.targetY = clamp(this.targetY - dy * invScale, 40, WORLD_HEIGHT - 40);
  }

  zoomAtScreen(factor: number, screenX: number, screenY: number): void {
    const before = this.screenToWorld(screenX, screenY);
    this.targetZoom = clamp(this.targetZoom * factor, this.minZoom, this.maxZoom);
    const nextScale = this.getBaseScale() * this.targetZoom;
    this.targetX = clamp(before.x - (screenX - this.viewWidth * 0.5) / nextScale, 40, WORLD_WIDTH - 40);
    this.targetY = clamp(before.y - (screenY - this.viewHeight * 0.5) / nextScale, 40, WORLD_HEIGHT - 40);
  }

  update(dt: number): void {
    const k = 1 - Math.exp(-dt * 11.5);
    this.x += (this.targetX - this.x) * k;
    this.y += (this.targetY - this.y) * k;
    this.zoom += (this.targetZoom - this.zoom) * k;

    // Keep visible region comfortably bounded around the tank
    const halfVisW = (this.viewWidth * 0.5) / this.getScale();
    const halfVisH = (this.viewHeight * 0.5) / this.getScale();
    if (halfVisW < WORLD_WIDTH * 0.5) {
      this.x = clamp(this.x, halfVisW, WORLD_WIDTH - halfVisW);
      this.targetX = clamp(this.targetX, halfVisW, WORLD_WIDTH - halfVisW);
    } else {
      this.x = WORLD_WIDTH * 0.5;
      this.targetX = WORLD_WIDTH * 0.5;
    }
    if (halfVisH < WORLD_HEIGHT * 0.5) {
      this.y = clamp(this.y, halfVisH, WORLD_HEIGHT - halfVisH);
      this.targetY = clamp(this.targetY, halfVisH, WORLD_HEIGHT - halfVisH);
    } else {
      this.y = WORLD_HEIGHT * 0.5;
      this.targetY = WORLD_HEIGHT * 0.5;
    }
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    const scale = this.getScale();
    return {
      x: this.x + (sx - this.viewWidth * 0.5) / scale,
      y: this.y + (sy - this.viewHeight * 0.5) / scale,
    };
  }

  worldToScreen(wx: number, wy: number): { x: number; y: number } {
    const scale = this.getScale();
    return {
      x: (wx - this.x) * scale + this.viewWidth * 0.5,
      y: (wy - this.y) * scale + this.viewHeight * 0.5,
    };
  }

  /** Half-extents of the currently visible viewport in world units (for spatial culling & audio). */
  getVisibleHalfExtents(): { halfW: number; halfH: number } {
    const invScale = 1 / this.getScale();
    return {
      halfW: this.viewWidth * 0.5 * invScale,
      halfH: this.viewHeight * 0.5 * invScale,
    };
  }

  /** Normalized world UV rectangle currently visible on screen [u0, v0, u1, v1] for WebGL shader alignment. */
  getVisibleWorldUV(): [number, number, number, number] {
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(this.viewWidth, this.viewHeight);
    return [tl.x / WORLD_WIDTH, tl.y / WORLD_HEIGHT, br.x / WORLD_WIDTH, br.y / WORLD_HEIGHT];
  }
}
