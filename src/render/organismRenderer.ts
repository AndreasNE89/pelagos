import {
  ACOUSTIC_STRIDE,
  acousticCodeToKind,
} from '../sim/acoustics';
import {
  CREATURE_STRIDE,
  DETRITUS_STRIDE,
  MAX_RENDER_SEGMENTS,
  RenderFramePacket,
  SEGMENT_STRIDE,
  TRAIL_STRIDE,
  isPackedFluidSolid,
  samplePackedFluidVelocity,
} from '../sim/framePacker';
import {
  BRAIN_INPUTS,
  BRAIN_OUTPUTS,
  BodySegment,
  Creature,
  Genome,
  OpticalMode,
  PuzzleZone,
  ToolId,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from '../sim/types';
import { Camera } from './camera';
import { drawArticulatedOrganism } from './portrait';

interface PlanktonMote {
  x: number;
  y: number;
  px: number;
  py: number;
  size: number;
  alpha: number;
  age: number;
  life: number;
}

export interface OverlayState {
  selectedCreatureId: number | null;
  highlightSpeciesId: number | null;
  activeTool: ToolId;
  rockEraseMode: boolean;
  showTrails: boolean;
  jetDragStart: { x: number; y: number } | null;
  cursorWorldX: number;
  cursorWorldY: number;
  cursorInCanvas: boolean;
  mode: OpticalMode;
  observatoryOpen?: boolean;
}

const CALCIFY_OUTER_DASH = [2.2, 4.4];
const CALCIFY_INNER_DASH = [1.5, 5.5];
const EMPTY_DASH: number[] = [];

/** Create a zero-allocation reusable visual genome shell hydrated from packed worker floats. */
function createVisualGenomeShell(): Genome {
  return {
    bodyPlan: 0,
    wingSpan: 0,
    tentacleCount: 0,
    segmentCount: 4,
    bodyScale: 1,
    aspectRatio: 1,
    taper: 0.5,
    flagellumLength: 0.6,
    ciliaDensity: 0.5,
    spineArmor: 0,
    trophic: 0.2,
    eyeRange: 100,
    eyeFov: 1.2,
    chemoGain: 1,
    photophore: 0.5,
    preferredTemp: 0.25,
    tempTolerance: 0.25,
    reproEnergy: 120,
    offspringShare: 0.45,
    cpgFreq: 1.8,
    hue: 170,
    iridescence: 0.5,
    membraneAlpha: 0.6,
    brain: {
      hiddenCount: 6,
      wIn: new Float32Array(6 * BRAIN_INPUTS),
      wRec: new Float32Array(36),
      wOut: new Float32Array(BRAIN_OUTPUTS * 6),
      bHidden: new Float32Array(6),
      bOut: new Float32Array(BRAIN_OUTPUTS),
      tau: new Float32Array(6),
    },
  };
}

/**
 * High-DPI Canvas2D biological & microscopy overlay layered seamlessly above WebGL2 fluid optics.
 * Renders directly from zero-copy packed RenderFramePacket typed arrays with zero per-frame object GC:
 * advected marine snow motes, tactile detritus flakes, hydrothermal vents, current jets, motion trails,
 * bioluminescent courtship filaments, cross-species symbiotic cleaning stations, articulated organisms,
 * biological pulses, vision cones, optical reticle, and calibrated scale bar.
 */
export class OrganismRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private motes: PlanktonMote[] = [];
  private tmpVel = { x: 0, y: 0 };
  private creatureIdxById: Map<number, number> = new Map();

  // Reusable zero-allocation scratch shells hydrated in-place from packed Float32Arrays
  private visualGenome: Genome = createVisualGenomeShell();
  private segPool: BodySegment[] = Array.from({ length: MAX_RENDER_SEGMENTS }, () => ({
    x: 0,
    y: 0,
    angle: 0,
    radius: 4,
  }));
  private segSlices: BodySegment[][] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D overlay canvas context');
    this.ctx = ctx;

    for (let len = 0; len <= MAX_RENDER_SEGMENTS; len++) {
      this.segSlices.push(this.segPool.slice(0, len));
    }

    for (let i = 0; i < 260; i++) {
      const x = Math.random() * WORLD_WIDTH;
      const y = Math.random() * WORLD_HEIGHT;
      this.motes.push({
        x,
        y,
        px: x,
        py: y,
        size: 0.8 + Math.random() * 1.45,
        alpha: 0.14 + Math.random() * 0.28,
        age: Math.random() * 14,
        life: 9 + Math.random() * 10,
      });
    }
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.dpr = Math.min(dpr, 2);
    const w = Math.max(1, Math.round(cssWidth * this.dpr));
    const h = Math.max(1, Math.round(cssHeight * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render(frame: RenderFramePacket, camera: Camera, overlay: OverlayState, dt: number): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const scale = camera.getScale() * this.dpr;
    const tx = camera.viewWidth * 0.5 * this.dpr - camera.x * scale;
    const ty = camera.viewHeight * 0.5 * this.dpr - camera.y * scale;

    const halfVisW = (camera.viewWidth * 0.5) / camera.getScale() + 85;
    const halfVisH = (camera.viewHeight * 0.5) / camera.getScale() + 85;
    const visMinX = camera.x - halfVisW;
    const visMaxX = camera.x + halfVisW;
    const visMinY = camera.y - halfVisH;
    const visMaxY = camera.y + halfVisH;

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, tx, ty);

    // 1. Suspended flow-advected marine snow & hydrodynamic tracer motes
    this.stepAndDrawMotes(ctx, frame, overlay.mode, dt);

    // 1a. Active Field Trial optical target zones (rendered subtly beneath organisms)
    if (frame.puzzle && frame.puzzle.zones.length > 0) {
      this.drawPuzzleZones(ctx, frame.puzzle.zones, frame.simTime, camera);
    }

    // 1b. Tactile drifting organic detritus / phytoplankton food particles
    this.drawDetritus(ctx, frame, visMinX, visMaxX, visMinY, visMaxY);

    // 2. Hydrothermal vent chimneys & persistent directional current jets
    this.drawVents(ctx, frame);
    this.drawJets(ctx, frame);

    // 3. Biological event ripples (mitosis, speciation, predation, UV mutagen, symbiosis)
    this.drawPulses(ctx, frame);

    // 3a. Bioacoustic sonar clicks, contact chirps, pelagic songs & reflected reef echoes
    this.drawAcousticWaves(ctx, frame, visMinX, visMaxX, visMinY, visMaxY);

    // 3b. Optional bioluminescent motion ribbon trails
    if (overlay.showTrails && frame.trailsPacked) {
      this.drawMotionTrails(ctx, frame, visMinX, visMaxX, visMinY, visMaxY);
    }

    // 3c. Inter-organism bioluminescent courtship filaments & cross-species symbiotic cleaning stations
    this.drawSocialLinks(ctx, frame, visMinX, visMaxX, visMinY, visMaxY);

    // 4. All visible articulated organisms hydrated zero-alloc from packed buffers
    const highlightSp = overlay.highlightSpeciesId;
    const useFastTank = camera.zoom < 1.85;
    const cBuf = frame.buffers.creatures;
    const sBuf = frame.buffers.segments;
    const g = this.visualGenome;

    for (let i = 0; i < frame.creatureCount; i++) {
      const o = i * CREATURE_STRIDE;
      const cx = cBuf[o + 2];
      const cy = cBuf[o + 3];
      if (cx < visMinX || cx > visMaxX || cy < visMinY || cy > visMaxY) {
        continue;
      }

      const id = cBuf[o];
      const speciesId = cBuf[o + 1];
      const angle = cBuf[o + 4];
      const phase = cBuf[o + 5];
      const swimDrive = cBuf[o + 6];
      const biolumFlash = cBuf[o + 7];
      const energyRatio = cBuf[o + 8];
      const mutagenGlow = cBuf[o + 9];
      const damageFlash = cBuf[o + 10];
      const neuralPulse = cBuf[o + 11];
      const draftingFactor = cBuf[o + 14];
      const symbiosisGlow = cBuf[o + 17];
      const isSelected = id === overlay.selectedCreatureId;

      g.bodyPlan = cBuf[o + 18];
      g.wingSpan = cBuf[o + 19];
      g.tentacleCount = cBuf[o + 20];
      const segLen = Math.max(1, Math.min(MAX_RENDER_SEGMENTS, cBuf[o + 21] | 0));
      g.segmentCount = segLen;
      g.bodyScale = cBuf[o + 22];
      g.aspectRatio = cBuf[o + 23];
      g.taper = cBuf[o + 24];
      g.flagellumLength = cBuf[o + 25];
      g.ciliaDensity = cBuf[o + 26];
      g.spineArmor = cBuf[o + 27];
      g.trophic = cBuf[o + 28];
      g.chemoGain = cBuf[o + 29];
      g.photophore = cBuf[o + 30];
      g.hue = cBuf[o + 31];
      g.iridescence = cBuf[o + 32];
      g.membraneAlpha = cBuf[o + 33];

      const segBase = i * MAX_RENDER_SEGMENTS * SEGMENT_STRIDE;
      const segs = this.segSlices[segLen];
      for (let s = 0; s < segLen; s++) {
        const so = segBase + s * SEGMENT_STRIDE;
        segs[s].x = sBuf[so];
        segs[s].y = sBuf[so + 1];
        segs[s].angle = sBuf[so + 2];
        segs[s].radius = sBuf[so + 3];
      }

      drawArticulatedOrganism(ctx, g, segs, {
        phase,
        swimDrive,
        biolumFlash: Math.min(1, biolumFlash + symbiosisGlow * 0.25 + (overlay.mode === 'halocline' ? 0.22 : 0)),
        energyRatio,
        mutagenGlow,
        damageFlash,
        neuralPulse,
        fastTankMode: useFastTank && !isSelected,
      });

      // Subtle hydrodynamic bow-wave arc when drafting in a conspecific slipstream
      if (camera.zoom >= 1.25 && draftingFactor > 0.25) {
        const bowR = 12 * g.bodyScale;
        ctx.save();
        ctx.strokeStyle = `rgba(156, 236, 232, ${(draftingFactor * 0.42).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 1.3 / camera.zoom);
        ctx.beginPath();
        ctx.arc(cx, cy, bowR, angle - 0.72, angle + 0.72);
        ctx.stroke();
        ctx.restore();
      }

      if (highlightSp !== null && speciesId === highlightSp) {
        ctx.save();
        ctx.strokeStyle = 'rgba(229, 169, 76, 0.78)';
        ctx.lineWidth = 1.6 / camera.zoom;
        ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
        ctx.beginPath();
        ctx.arc(cx, cy, 18 * g.bodyScale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Inspected specimen vision cones & precision brass-ivory optical reticle
    if (frame.inspectedCreature && frame.inspectedCreature.id === overlay.selectedCreatureId) {
      this.drawSpecimenReticle(ctx, frame.inspectedCreature, frame.inspectedSpeciesName, camera);
    }

    // 6. Active wet-lab tool brush indicator
    if (overlay.cursorInCanvas && overlay.activeTool !== 'observe') {
      this.drawToolBrush(ctx, overlay, camera);
    }

    ctx.restore();

    // 7. Calibrated screen-space optical scale bar + diurnal illumination phase
    this.drawScaleBar(ctx, camera, frame);
    if (
      !overlay.observatoryOpen &&
      frame.diurnalCycle &&
      frame.sunlight >= 0.25 &&
      frame.dslMigratorCount >= 8
    ) {
      this.drawDslDepthBracket(ctx, camera, frame);
    }
  }

  private stepAndDrawMotes(
    ctx: CanvasRenderingContext2D,
    frame: RenderFramePacket,
    mode: OpticalMode,
    dt: number
  ): void {
    const bufB = frame.buffers.bufB;
    const cols = frame.fluidCols;
    const rows = frame.fluidRows;
    const boost = mode === 'hydrodynamics' ? 1.85 : mode === 'halocline' ? 1.3 : 1.0;

    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      m.px = m.x;
      m.py = m.y;

      samplePackedFluidVelocity(bufB, cols, rows, m.x, m.y, this.tmpVel);
      m.x += this.tmpVel.x * dt * 1.15;
      m.y += this.tmpVel.y * dt * 1.15;
      m.age += dt;

      if (
        m.age > m.life ||
        m.x < 16 ||
        m.x > WORLD_WIDTH - 16 ||
        m.y < 16 ||
        m.y > WORLD_HEIGHT - 16 ||
        isPackedFluidSolid(bufB, cols, rows, m.x, m.y)
      ) {
        m.x = 24 + Math.random() * (WORLD_WIDTH - 48);
        m.y = 24 + Math.random() * (WORLD_HEIGHT - 48);
        m.px = m.x;
        m.py = m.y;
        m.age = 0;
        continue;
      }

      const fade = Math.sin((m.age / m.life) * Math.PI);
      const speed = Math.hypot(this.tmpVel.x, this.tmpVel.y);
      const alpha = Math.min(0.65, m.alpha * fade * (0.7 + speed * 0.012) * boost);
      if (alpha < 0.02) continue;

      if (speed > 14) {
        ctx.strokeStyle =
          mode === 'hydrodynamics'
            ? `rgba(170, 232, 236, ${alpha.toFixed(3)})`
            : mode === 'halocline'
              ? `rgba(232, 244, 248, ${(alpha * 0.85).toFixed(3)})`
              : `rgba(218, 228, 224, ${(alpha * 0.72).toFixed(3)})`;
        ctx.lineWidth = m.size * 0.85;
        ctx.beginPath();
        ctx.moveTo(m.px - this.tmpVel.x * 0.06, m.py - this.tmpVel.y * 0.06);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();
      } else {
        ctx.fillStyle =
          mode === 'halocline'
            ? `rgba(232, 244, 248, ${(alpha * 0.82).toFixed(3)})`
            : `rgba(218, 228, 224, ${(alpha * 0.7).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.size * 0.68, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawPuzzleZones(
    ctx: CanvasRenderingContext2D,
    zones: readonly PuzzleZone[],
    simTime: number,
    camera: Camera
  ): void {
    const invZ = 1 / camera.zoom;
    ctx.save();
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const prog = Math.max(0, Math.min(1, z.progress ?? 0));
      const isComplete = prog >= 0.999;

      let r = 88;
      let g = 201;
      let b = 185;
      if (z.kind === 'thermal') {
        r = 232;
        g = 162;
        b = 76;
      } else if (z.kind === 'acoustic') {
        r = 188;
        g = 224;
        b = 232;
      } else if (z.kind === 'hazard') {
        r = 223;
        g = 108;
        b = 92;
      }

      const pulse = 0.88 + 0.12 * Math.sin(simTime * (z.kind === 'hazard' ? 5.2 : 2.1) + i);

      // Subtle translucent aperture wash
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${((isComplete ? 0.095 : 0.05) * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
      ctx.fill();

      // Rotating dashed measurement ring
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(isComplete ? 0.72 : 0.42).toFixed(3)})`;
      ctx.lineWidth = 1.45 * invZ;
      ctx.setLineDash([8 * invZ, 6 * invZ]);
      ctx.lineDashOffset = -simTime * 14 * invZ;
      ctx.beginPath();
      ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
      ctx.stroke();

      // Live clockwise progress arc around the optical aperture rim
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      if (prog > 0.008) {
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(isComplete ? 0.96 : 0.82).toFixed(3)})`;
        ctx.lineWidth = (isComplete ? 3.0 : 2.4) * invZ;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(z.x, z.y, z.radius, -Math.PI * 0.5, -Math.PI * 0.5 + prog * Math.PI * 2);
        ctx.stroke();
      }

      // Four crisp brass-ivory microscope reticle ticks at N/E/S/W
      const tick = 7 * invZ;
      ctx.strokeStyle = `rgba(233, 229, 218, ${(isComplete ? 0.72 : 0.42).toFixed(3)})`;
      ctx.lineWidth = 1.2 * invZ;
      ctx.beginPath();
      ctx.moveTo(z.x, z.y - z.radius - tick * 0.5);
      ctx.lineTo(z.x, z.y - z.radius + tick * 0.5);
      ctx.moveTo(z.x, z.y + z.radius - tick * 0.5);
      ctx.lineTo(z.x, z.y + z.radius + tick * 0.5);
      ctx.moveTo(z.x - z.radius - tick * 0.5, z.y);
      ctx.lineTo(z.x - z.radius + tick * 0.5, z.y);
      ctx.moveTo(z.x + z.radius - tick * 0.5, z.y);
      ctx.lineTo(z.x + z.radius + tick * 0.5, z.y);
      ctx.stroke();

      // Italic serif zone label + live tabular readout anchored neatly to top rim
      const labelY = z.y - z.radius - 10 * invZ;
      const clampedLabelY = Math.max(82, labelY);
      ctx.font = `italic 500 ${Math.max(11, 13 * invZ)}px "Iowan Old Style", Georgia, serif`;
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.94)`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(z.label, z.x, clampedLabelY);

      if (z.readout) {
        ctx.font = `600 ${Math.max(10, 11.5 * invZ)}px "SF Mono", ui-monospace, Menlo, monospace`;
        ctx.fillStyle = 'rgba(233, 229, 218, 0.9)';
        ctx.textBaseline = 'top';
        ctx.fillText(z.readout, z.x, z.y - z.radius + 10 * invZ);
      }
    }
    ctx.restore();
  }

  private drawDetritus(
    ctx: CanvasRenderingContext2D,
    frame: RenderFramePacket,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const count = frame.detritusCount;
    if (count === 0) return;
    const dBuf = frame.buffers.detritus;
    for (let i = 0; i < count; i++) {
      const o = i * DETRITUS_STRIDE;
      const mx = dBuf[o];
      const my = dBuf[o + 1];
      if (mx < minX || mx > maxX || my < minY || my > maxY) continue;
      const r = dBuf[o + 2];
      const hue = Math.round(dBuf[o + 3]);
      const age = dBuf[o + 4];
      const maxAge = dBuf[o + 5];
      const lifeFade = Math.min(1, age * 2.2) * Math.min(1, (maxAge - age) * 0.25);
      if (lifeFade <= 0.02) continue;

      ctx.fillStyle = `hsla(${hue}, 72%, 74%, ${(0.58 * lifeFade).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mx, my, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `hsla(${hue}, 86%, 84%, ${(0.18 * lifeFade).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(mx, my, r * 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawJets(ctx: CanvasRenderingContext2D, frame: RenderFramePacket): void {
    const t = frame.simTime;
    for (let i = 0; i < frame.jets.length; i++) {
      const j = frame.jets[i];
      ctx.save();
      ctx.translate(j.x, j.y);
      ctx.rotate(j.angle);

      ctx.fillStyle = 'rgba(13, 29, 41, 0.78)';
      ctx.strokeStyle = 'rgba(88, 201, 185, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let c = 0; c < 3; c++) {
        const phase = (t * 1.9 + c * 0.33 + j.id * 0.17) % 1;
        const x = 6 + phase * 34;
        const alpha = Math.sin(phase * Math.PI) * 0.78;
        ctx.strokeStyle = `rgba(116, 224, 214, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x - 5, -5.5);
        ctx.lineTo(x, 0);
        ctx.lineTo(x - 5, 5.5);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawMotionTrails(
    ctx: CanvasRenderingContext2D,
    frame: RenderFramePacket,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const cBuf = frame.buffers.creatures;
    const tBuf = frame.buffers.trails;
    ctx.lineCap = 'round';

    for (let i = 0; i < frame.creatureCount; i++) {
      const tBase = i * TRAIL_STRIDE;
      const count = tBuf[tBase] | 0;
      if (count < 3) continue;

      const o = i * CREATURE_STRIDE;
      const cx = cBuf[o + 2];
      const cy = cBuf[o + 3];
      if (cx < minX - 120 || cx > maxX + 120 || cy < minY - 120 || cy > maxY + 120) continue;

      const scale = cBuf[o + 22];
      const hue = Math.round(cBuf[o + 31]);

      for (let s = 1; s < count; s++) {
        const frac = s / count;
        ctx.strokeStyle = `hsla(${hue}, 82%, 74%, ${(frac * frac * 0.56).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.95, frac * 3.1 * scale);
        ctx.beginPath();
        ctx.moveTo(tBuf[tBase + 1 + (s - 1) * 2], tBuf[tBase + 2 + (s - 1) * 2]);
        ctx.lineTo(tBuf[tBase + 1 + s * 2], tBuf[tBase + 2 + s * 2]);
        ctx.stroke();
      }
    }
  }

  private drawVents(ctx: CanvasRenderingContext2D, frame: RenderFramePacket): void {
    const t = frame.simTime;
    const ventScale = frame.ventIntensity;
    for (let i = 0; i < frame.vents.length; i++) {
      const v = frame.vents[i];
      const pulse = 0.85 + 0.15 * Math.sin(t * 2.4 + v.id * 1.9);

      const auraR = v.radius * 1.35 * (0.7 + ventScale * 0.35);
      const grad = ctx.createRadialGradient(v.x, v.y, 4, v.x, v.y, auraR);
      grad.addColorStop(0, `rgba(235, 134, 62, ${(0.36 * pulse * Math.min(1.4, ventScale)).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(196, 86, 44, ${(0.14 * pulse * Math.min(1.4, ventScale)).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(196, 86, 44, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(v.x, v.y, auraR, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.fillStyle = 'rgba(20, 26, 32, 0.92)';
      ctx.strokeStyle = 'rgba(229, 169, 76, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(v.x, v.y, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = `rgba(248, 168, 86, ${(0.62 + 0.32 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(v.x, v.y, 5.2 * pulse, 0, Math.PI * 2);
      ctx.fill();

      for (let b = 0; b < 5; b++) {
        const life = (t * 0.65 + v.id * 0.37 + b * 0.2) % 1;
        const bx = v.x + Math.sin(t * 2.2 + b * 2.1 + v.id) * (4 + life * 16);
        const by = v.y - life * (52 + v.strength * 28);
        const br = 1.3 + (1 - life) * 2.1;
        ctx.strokeStyle = `rgba(242, 206, 152, ${((1 - life) * 0.42).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Render both conspecific bioluminescent courtship filaments AND cross-species
   * symbiotic cleaning mutualism arcs (golden-seafoam braided sparkles) in one indexed pass.
   */
  private drawSocialLinks(
    ctx: CanvasRenderingContext2D,
    frame: RenderFramePacket,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const cBuf = frame.buffers.creatures;
    const count = frame.creatureCount;
    let hasLinks = false;
    for (let i = 0; i < count; i++) {
      const o = i * CREATURE_STRIDE;
      if (
        (cBuf[o + 12] >= 0 && cBuf[o + 13] > 0.12) ||
        (cBuf[o + 15] >= 0 && cBuf[o + 16] === 1 && cBuf[o + 17] > 0.12)
      ) {
        hasLinks = true;
        break;
      }
    }
    if (!hasLinks) return;

    this.creatureIdxById.clear();
    for (let i = 0; i < count; i++) {
      this.creatureIdxById.set(cBuf[i * CREATURE_STRIDE], i);
    }

    const t = frame.simTime;
    ctx.save();
    ctx.lineCap = 'round';

    for (let i = 0; i < count; i++) {
      const o = i * CREATURE_STRIDE;
      const id = cBuf[o];
      const cx = cBuf[o + 2];
      const cy = cBuf[o + 3];
      const hue = cBuf[o + 31];

      // 1. Conspecific bioluminescent courtship filament
      const courtId = cBuf[o + 12];
      const courtGlow = cBuf[o + 13];
      if (courtId >= 0 && courtGlow > 0.12) {
        const pIdx = this.creatureIdxById.get(courtId);
        if (pIdx !== undefined) {
          const po = pIdx * CREATURE_STRIDE;
          if (!(cBuf[po + 12] === id && id > courtId)) {
            const px = cBuf[po + 2];
            const py = cBuf[po + 3];
            if (
              !((cx < minX && px < minX) ||
                (cx > maxX && px > maxX) ||
                (cy < minY && py < minY) ||
                (cy > maxY && py > maxY))
            ) {
              const dx = px - cx;
              const dy = py - cy;
              const dist = Math.hypot(dx, dy);
              if (dist >= 1 && dist <= 260) {
                const nx = -dy / dist;
                const ny = dx / dist;
                const bow = Math.sin(t * 2.8 + id * 0.7) * Math.min(20, dist * 0.18);
                const mx = (cx + px) * 0.5 + nx * bow;
                const my = (cy + py) * 0.5 + ny * bow;
                const distFade = Math.max(0, 1 - dist / 260);
                const glow = Math.min(1, Math.max(courtGlow, cBuf[po + 13])) * distFade;
                const midHue = Math.round((hue + cBuf[po + 31]) * 0.5);

                ctx.strokeStyle = `hsla(${midHue}, 86%, 78%, ${(glow * 0.34).toFixed(3)})`;
                ctx.lineWidth = 1.2 + glow * 0.9;
                ctx.setLineDash([4, 5]);
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.quadraticCurveTo(mx, my, px, py);
                ctx.stroke();

                ctx.setLineDash([]);
                ctx.fillStyle = `hsla(${midHue}, 92%, 86%, ${(glow * 0.62).toFixed(3)})`;
                ctx.beginPath();
                ctx.arc(mx, my, 1.8 + glow * 1.4, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }
      }

      // 2. Cross-species symbiotic cleaning station (cleaner -> host seafoam-gold exchange arcs + motes)
      const symId = cBuf[o + 15];
      const symRole = cBuf[o + 16];
      const symGlow = cBuf[o + 17];
      if (symId >= 0 && symRole === 1 && symGlow > 0.12) {
        const hIdx = this.creatureIdxById.get(symId);
        if (hIdx !== undefined) {
          const ho = hIdx * CREATURE_STRIDE;
          const hx = cBuf[ho + 2];
          const hy = cBuf[ho + 3];
          if (
            !((cx < minX && hx < minX) ||
              (cx > maxX && hx > maxX) ||
              (cy < minY && hy < minY) ||
              (cy > maxY && hy > maxY))
          ) {
            const dx = hx - cx;
            const dy = hy - cy;
            const dist = Math.hypot(dx, dy);
            if (dist >= 1 && dist <= 165) {
              const nx = -dy / dist;
              const ny = dx / dist;
              const bow = Math.min(18, dist * 0.24) * (0.65 + 0.35 * Math.sin(t * 3.4 + id));
              const glow = Math.min(1, symGlow) * Math.max(0.25, 1 - dist / 165);

              // Twin braided seafoam + warm-gold mutualism filaments
              ctx.setLineDash([]);
              ctx.strokeStyle = `rgba(104, 232, 194, ${(glow * 0.48).toFixed(3)})`;
              ctx.lineWidth = 1.25;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              ctx.quadraticCurveTo((cx + hx) * 0.5 + nx * bow, (cy + hy) * 0.5 + ny * bow, hx, hy);
              ctx.stroke();

              ctx.strokeStyle = `rgba(235, 194, 102, ${(glow * 0.42).toFixed(3)})`;
              ctx.lineWidth = 1.05;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              ctx.quadraticCurveTo((cx + hx) * 0.5 - nx * bow, (cy + hy) * 0.5 - ny * bow, hx, hy);
              ctx.stroke();

              // Tiny luminous epibiont/healing sparkles traveling along the mutualism bridge
              for (let s = 0; s < 3; s++) {
                const u = (t * 1.15 + s * 0.333 + id * 0.13) % 1;
                const inv = 1 - u;
                const sign = s % 2 === 0 ? 1 : -1;
                const cpx = (cx + hx) * 0.5 + nx * bow * sign;
                const cpy = (cy + hy) * 0.5 + ny * bow * sign;
                const sx = inv * inv * cx + 2 * inv * u * cpx + u * u * hx;
                const sy = inv * inv * cy + 2 * inv * u * cpy + u * u * hy;
                ctx.fillStyle =
                  s % 2 === 0
                    ? `rgba(148, 248, 218, ${(glow * 0.85).toFixed(3)})`
                    : `rgba(248, 218, 138, ${(glow * 0.85).toFixed(3)})`;
                ctx.beginPath();
                ctx.arc(sx, sy, 1.55, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
        }
      }
    }
    ctx.restore();
  }

  private drawAcousticWaves(
    ctx: CanvasRenderingContext2D,
    frame: RenderFramePacket,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const count = frame.acousticCount;
    if (count <= 0) return;

    const aBuf = frame.buffers.acoustics;
    ctx.save();
    ctx.lineCap = 'round';

    for (let i = 0; i < count; i++) {
      const o = i * ACOUSTIC_STRIDE;
      const wx = aBuf[o];
      const wy = aBuf[o + 1];
      const r = aBuf[o + 2];
      if (wx + r < minX || wx - r > maxX || wy + r < minY || wy - r > maxY) continue;

      const angle = aBuf[o + 3];
      const arcHalf = aBuf[o + 4];
      const kind = acousticCodeToKind(aBuf[o + 5]);
      const hue = Math.round(aBuf[o + 6]);
      const alpha = aBuf[o + 7];
      if (alpha <= 0.015 || r <= 2) continue;

      const isFull = arcHalf >= Math.PI - 0.05;
      const startA = isFull ? 0 : angle - arcHalf;
      const endA = isFull ? Math.PI * 2 : angle + arcHalf;

      if (kind === 'echo') {
        // Subtle dashed calcite-silver return echo bouncing back off basalt reef faces
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = `rgba(218, 232, 236, ${(alpha * 0.48).toFixed(3)})`;
        ctx.lineWidth = 0.95;
        ctx.beginPath();
        ctx.arc(wx, wy, r, startA, endA);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (kind === 'click') {
        // Focused pearlescent sonar click wavefront with secondary inner phase line
        ctx.strokeStyle = `rgba(196, 240, 248, ${(alpha * 0.5).toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(wx, wy, r, startA, endA);
        ctx.stroke();

        if (r > 18) {
          ctx.strokeStyle = `hsla(${hue}, 78%, 84%, ${(alpha * 0.2).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.arc(wx, wy, r - 9, startA + 0.06, endA - 0.06);
          ctx.stroke();
        }
      } else if (kind === 'song') {
        // Broad, silky deep-ocean resonant pressure ring for large medusae & winged rays
        ctx.strokeStyle = `hsla(${hue}, 74%, 82%, ${(alpha * 0.26).toFixed(3)})`;
        ctx.lineWidth = 1.65;
        ctx.beginPath();
        ctx.arc(wx, wy, r, 0, Math.PI * 2);
        ctx.stroke();

        if (r > 24) {
          ctx.strokeStyle = `hsla(${hue}, 82%, 88%, ${(alpha * 0.12).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.arc(wx, wy, r - 14, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (kind === 'alarm') {
        // Tight amber-coral warning wavefront
        ctx.strokeStyle = `rgba(235, 162, 92, ${(alpha * 0.44).toFixed(3)})`;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.arc(wx, wy, r, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Gossamer aquamarine schooling contact chirp
        ctx.strokeStyle = `hsla(${hue}, 78%, 80%, ${(alpha * 0.26).toFixed(3)})`;
        ctx.lineWidth = 0.95;
        ctx.beginPath();
        ctx.arc(wx, wy, r, startA, endA);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawPulses(ctx: CanvasRenderingContext2D, frame: RenderFramePacket): void {
    ctx.save();
    for (let i = 0; i < frame.pulses.length; i++) {
      const p = frame.pulses[i];
      const alpha = Math.max(0, p.alpha);
      if (p.kind === 'speciation') {
        ctx.strokeStyle = `rgba(229, 169, 76, ${(alpha * 0.9).toFixed(3)})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `hsla(${p.hue}, 82%, 76%, ${(alpha * 0.65).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * 0.68, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'symbiosis') {
        ctx.strokeStyle = `rgba(104, 232, 194, ${(alpha * 0.72).toFixed(3)})`;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(235, 194, 102, ${(alpha * 0.54).toFixed(3)})`;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * 0.66, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'mutagen') {
        ctx.strokeStyle = `rgba(186, 128, 245, ${(alpha * 0.85).toFixed(3)})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'bite') {
        ctx.strokeStyle = `rgba(223, 108, 92, ${(alpha * 0.85).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'jetpulse') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle ?? 0);
        ctx.strokeStyle = `hsla(${p.hue}, 82%, 82%, ${(alpha * 0.48).toFixed(3)})`;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.ellipse(0, 0, Math.max(1.5, p.radius * 0.36), p.radius, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (p.kind === 'courtship') {
        ctx.strokeStyle = `hsla(${p.hue}, 88%, 82%, ${(alpha * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `hsla(${p.hue}, 88%, 88%, ${(alpha * 0.38).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * 0.62, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'calcify') {
        ctx.strokeStyle = `rgba(240, 224, 196, ${(alpha * 0.64).toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.setLineDash(CALCIFY_OUTER_DASH);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = `rgba(116, 214, 202, ${(alpha * 0.42).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.setLineDash(CALCIFY_INNER_DASH);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * 0.72, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash(EMPTY_DASH);
      } else {
        ctx.strokeStyle = `hsla(${p.hue}, 74%, 76%, ${(alpha * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawSpecimenReticle(
    ctx: CanvasRenderingContext2D,
    c: Creature,
    spName: string,
    camera: Camera
  ): void {
    const g = c.genome;
    const invZ = 1 / camera.zoom;

    ctx.save();
    const drawCone = (startA: number, endA: number, signal: number, threat: number) => {
      const grad = ctx.createRadialGradient(c.x, c.y, 6, c.x, c.y, g.eyeRange);
      const col =
        threat > signal
          ? `rgba(223, 108, 92, ${(0.08 + threat * 0.16).toFixed(3)})`
          : `rgba(88, 201, 185, ${(0.05 + signal * 0.14).toFixed(3)})`;
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(88, 201, 185, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.arc(c.x, c.y, g.eyeRange, startA, endA);
      ctx.closePath();
      ctx.fill();
    };
    drawCone(c.angle - g.eyeFov, c.angle, c.visionLeftFood, c.visionLeftThreat);
    drawCone(c.angle, c.angle + g.eyeFov, c.visionRightFood, c.visionRightThreat);

    ctx.strokeStyle = 'rgba(233, 229, 218, 0.16)';
    ctx.lineWidth = 1.0 * invZ;
    ctx.beginPath();
    ctx.arc(c.x, c.y, g.eyeRange, c.angle - g.eyeFov, c.angle + g.eyeFov);
    ctx.stroke();

    const boxR = Math.max(22, 17 * g.bodyScale + g.segmentCount * 2.2);
    const arm = 7.5 * invZ;
    ctx.strokeStyle = 'rgba(233, 229, 218, 0.88)';
    ctx.lineWidth = 1.45 * invZ;

    const corners: Array<[number, number]> = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const [sx, sy] of corners) {
      const cx = c.x + sx * boxR;
      const cy = c.y + sy * boxR;
      ctx.beginPath();
      ctx.moveTo(cx - sx * arm, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy - sy * arm);
      ctx.stroke();
    }

    const fontSize = Math.max(10, 12.5 * invZ);
    ctx.font = `italic ${fontSize}px "Iowan Old Style", Georgia, serif`;
    ctx.fillStyle = 'rgba(233, 229, 218, 0.92)';
    ctx.textAlign = 'center';
    ctx.fillText(spName, c.x, c.y - boxR - 7 * invZ);
    ctx.restore();
  }

  private drawToolBrush(
    ctx: CanvasRenderingContext2D,
    overlay: OverlayState,
    camera: Camera
  ): void {
    const invZ = 1 / camera.zoom;
    const x = overlay.cursorWorldX;
    const y = overlay.cursorWorldY;
    let radius = 48;
    let stroke = 'rgba(233, 229, 218, 0.55)';
    let fill = 'rgba(233, 229, 218, 0.05)';

    switch (overlay.activeTool) {
      case 'stir':
        radius = 56;
        stroke = 'rgba(128, 218, 222, 0.65)';
        fill = 'rgba(88, 201, 185, 0.06)';
        break;
      case 'feed':
        radius = 64;
        stroke = 'rgba(130, 216, 174, 0.72)';
        fill = 'rgba(88, 201, 185, 0.08)';
        break;
      case 'rock':
        radius = 28;
        stroke = overlay.rockEraseMode ? 'rgba(229, 169, 76, 0.78)' : 'rgba(186, 205, 214, 0.72)';
        fill = overlay.rockEraseMode ? 'rgba(229, 169, 76, 0.08)' : 'rgba(140, 165, 178, 0.12)';
        break;
      case 'vent':
        radius = 48;
        stroke = 'rgba(238, 152, 74, 0.75)';
        fill = 'rgba(238, 152, 74, 0.08)';
        break;
      case 'jet':
        radius = 52;
        stroke = 'rgba(116, 224, 214, 0.78)';
        fill = 'rgba(88, 201, 185, 0.07)';
        break;
      case 'mutagen':
        radius = 125;
        stroke = 'rgba(196, 146, 245, 0.72)';
        fill = 'rgba(196, 146, 245, 0.06)';
        break;
      case 'spawn':
        radius = 22;
        stroke = 'rgba(88, 201, 185, 0.8)';
        fill = 'rgba(88, 201, 185, 0.09)';
        break;
    }

    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.fillStyle = fill;
    ctx.lineWidth = 1.25 * invZ;
    ctx.setLineDash([5 * invZ, 4 * invZ]);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.setLineDash([]);
    const ch = 4.5 * invZ;
    ctx.beginPath();
    ctx.moveTo(x - ch, y);
    ctx.lineTo(x + ch, y);
    ctx.moveTo(x, y - ch);
    ctx.lineTo(x, y + ch);
    ctx.stroke();

    if (overlay.activeTool === 'jet' && overlay.jetDragStart) {
      const sx = overlay.jetDragStart.x;
      const sy = overlay.jetDragStart.y;
      const ang = Math.atan2(y - sy, x - sx);
      const len = Math.max(26, Math.min(110, Math.hypot(x - sx, y - sy)));
      const ex = sx + Math.cos(ang) * len;
      const ey = sy + Math.sin(ang) * len;
      ctx.strokeStyle = 'rgba(116, 224, 214, 0.92)';
      ctx.lineWidth = 2.0 * invZ;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang - 0.45) * 10 * invZ, ey - Math.sin(ang - 0.45) * 10 * invZ);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang + 0.45) * 10 * invZ, ey - Math.sin(ang + 0.45) * 10 * invZ);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawScaleBar(ctx: CanvasRenderingContext2D, camera: Camera, frame: RenderFramePacket): void {
    const pxPerWorld = camera.getScale() * this.dpr;
    const candidates = [50, 100, 250, 500];
    let chosenUm = 250;
    let barPx = 100;
    for (const um of candidates) {
      const worldUnits = (um / 250) * 100;
      const px = worldUnits * pxPerWorld;
      if (px >= 54 * this.dpr && px <= 165 * this.dpr) {
        chosenUm = um;
        barPx = px;
        break;
      }
    }

    const padX = 20 * this.dpr;
    const bottomInset = camera.viewWidth < 1140 ? 114 : 24;
    const padY = this.canvas.height - bottomInset * this.dpr;
    let solarTag = '';
    if (frame.sunlight <= 0.02) {
      solarTag = '   Abyssal';
    } else if (frame.diurnalCycle) {
      const pct = Math.round(frame.diurnalLight * 100);
      solarTag = `   ${frame.diurnalPhaseLabel} ${pct}%`;
    }
    const label = `${chosenUm} μm   ${camera.getMagnification()}×${solarTag}`;

    ctx.save();
    ctx.font = `${10.5 * this.dpr}px "SF Mono", ui-monospace, Menlo, monospace`;
    const textW = ctx.measureText(label).width;
    const boxW = Math.max(barPx, textW) + 18 * this.dpr;
    const boxH = 34 * this.dpr;
    const lineY = padY - 1 * this.dpr;

    ctx.fillStyle = 'rgba(6, 16, 24, 0.68)';
    ctx.strokeStyle = 'rgba(233, 229, 218, 0.16)';
    ctx.lineWidth = 1 * this.dpr;
    ctx.beginPath();
    ctx.roundRect(padX - 9 * this.dpr, padY - 26 * this.dpr, boxW, boxH, 7 * this.dpr);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(233, 229, 218, 0.74)';
    ctx.fillStyle = 'rgba(233, 229, 218, 0.88)';
    ctx.lineWidth = 1.4 * this.dpr;

    const tickH = 4 * this.dpr;
    ctx.beginPath();
    ctx.moveTo(padX, lineY - tickH);
    ctx.lineTo(padX, lineY);
    ctx.lineTo(padX + barPx, lineY);
    ctx.lineTo(padX + barPx, lineY - tickH);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillText(label, padX, lineY - 9 * this.dpr);
    ctx.restore();
  }

  /** Ultra-delicate screen-space right-edge echosounder bracket marking the Deep Scattering Layer. */
  private drawDslDepthBracket(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    frame: RenderFramePacket
  ): void {
    const scale = camera.getScale() * this.dpr;
    const ty = camera.viewHeight * 0.5 * this.dpr - camera.y * scale;
    const x = this.canvas.width - 14 * this.dpr;
    const topClamp = 84 * this.dpr;
    const botClamp = this.canvas.height - (camera.viewWidth < 1140 ? 124 : 76) * this.dpr;
    const minY = Math.max(topClamp, Math.min(botClamp - 20 * this.dpr, frame.dslBandMinY * scale + ty));
    const maxY = Math.min(botClamp, Math.max(minY + 20 * this.dpr, frame.dslBandMaxY * scale + ty));
    const midY = (minY + maxY) * 0.5;
    const chorus = frame.dslChorusActive;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.strokeStyle = chorus ? 'rgba(235, 194, 102, 0.50)' : 'rgba(138, 212, 224, 0.34)';
    ctx.lineWidth = 1.3 * this.dpr;
    ctx.beginPath();
    ctx.moveTo(x - 6 * this.dpr, minY);
    ctx.lineTo(x, minY);
    ctx.lineTo(x, maxY);
    ctx.lineTo(x - 6 * this.dpr, maxY);
    ctx.stroke();

    ctx.setLineDash([2 * this.dpr, 4 * this.dpr]);
    ctx.strokeStyle = chorus ? 'rgba(235, 194, 102, 0.28)' : 'rgba(138, 212, 224, 0.16)';
    ctx.beginPath();
    ctx.moveTo(x - 28 * this.dpr, midY);
    ctx.lineTo(x - 2 * this.dpr, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `${10 * this.dpr}px "SF Mono", ui-monospace, Menlo, monospace`;
    ctx.fillStyle = chorus ? 'rgba(235, 194, 102, 0.80)' : 'rgba(176, 224, 232, 0.64)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      `DSL ${frame.dslMeanDepthPct}%${chorus ? ' · chorus' : ''}`,
      x - 6 * this.dpr,
      minY - 4 * this.dpr
    );
    ctx.restore();
  }
}
