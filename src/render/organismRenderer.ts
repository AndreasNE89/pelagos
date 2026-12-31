import { PelagosWorld } from '../sim/world';
import { Creature, OpticalMode, TRAIL_CAPACITY, ToolId, WORLD_HEIGHT, WORLD_WIDTH } from '../sim/types';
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
}

/**
 * High-DPI Canvas2D biological & microscopy overlay layered seamlessly above WebGL2 fluid optics.
 * Renders advected marine snow motes, tactile drifting detritus flakes, hydrothermal vent chimneys,
 * directional current jets, optional motion ribbon trails, articulated organisms (polychaetes,
 * winged pteropods, pulsing medusae), biological pulses, vision cones, reticle, and scale bar.
 */
export class OrganismRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private motes: PlanktonMote[] = [];
  private tmpVel = { x: 0, y: 0 };
  private creatureById: Map<number, Creature> = new Map();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D overlay canvas context');
    this.ctx = ctx;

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

  render(world: PelagosWorld, camera: Camera, overlay: OverlayState, dt: number): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const scale = camera.getScale() * this.dpr;
    const tx = camera.viewWidth * 0.5 * this.dpr - camera.x * scale;
    const ty = camera.viewHeight * 0.5 * this.dpr - camera.y * scale;

    // Visible world frustum with margin for fast off-screen culling when zoomed in
    const halfVisW = (camera.viewWidth * 0.5) / camera.getScale() + 85;
    const halfVisH = (camera.viewHeight * 0.5) / camera.getScale() + 85;
    const visMinX = camera.x - halfVisW;
    const visMaxX = camera.x + halfVisW;
    const visMinY = camera.y - halfVisH;
    const visMaxY = camera.y + halfVisH;

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, tx, ty);

    // 1. Suspended flow-advected marine snow & hydrodynamic tracer motes
    this.stepAndDrawMotes(ctx, world, overlay.mode, dt);

    // 1b. Tactile drifting organic detritus / phytoplankton food particles
    this.drawDetritus(ctx, world, visMinX, visMaxX, visMinY, visMaxY);

    // 2. Hydrothermal vent chimneys & persistent directional current jets
    this.drawVents(ctx, world);
    this.drawJets(ctx, world);

    // 3. Biological event ripples (mitosis, speciation, predation, UV mutagen)
    this.drawPulses(ctx, world);

    // 3b. Optional bioluminescent motion ribbon trails
    if (overlay.showTrails) {
      this.drawMotionTrails(ctx, world, visMinX, visMaxX, visMinY, visMaxY);
    }

    // 3c. Gossamer bioluminescent courtship filaments connecting compatible courting pairs
    this.drawCourtshipLinks(ctx, world, visMinX, visMaxX, visMinY, visMaxY);

    // 4. All visible articulated organisms (gradient-free fast tank mode except zoomed/selected specimens!)
    let selected: Creature | null = null;
    const highlightSp = overlay.highlightSpeciesId;
    const useFastTank = camera.zoom < 1.85;

    for (let i = 0; i < world.creatures.length; i++) {
      const c = world.creatures[i];
      const isSelected = c.id === overlay.selectedCreatureId;
      if (isSelected) {
        selected = c;
      }
      if (c.x < visMinX || c.x > visMaxX || c.y < visMinY || c.y > visMaxY) {
        continue;
      }

      let neuralSum = 0;
      const hs = c.brainState;
      for (let k = 0; k < hs.length; k++) neuralSum += Math.abs(Math.tanh(hs[k]));
      const neuralPulse = hs.length > 0 ? neuralSum / hs.length : 0.3;

      drawArticulatedOrganism(ctx, c.genome, c.segments, {
        phase: c.phase,
        swimDrive: c.swimDrive,
        biolumFlash: c.biolumFlash,
        energyRatio: c.energy / Math.max(1, c.maxEnergy),
        mutagenGlow: c.mutagenGlow,
        damageFlash: c.damageFlash,
        neuralPulse,
        fastTankMode: useFastTank && !isSelected,
      });

      if (camera.zoom >= 1.25 && c.draftingFactor > 0.25) {
        const bowR = 12 * c.genome.bodyScale;
        ctx.save();
        ctx.strokeStyle = `rgba(156, 236, 232, ${(c.draftingFactor * 0.42).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, 1.3 / camera.zoom);
        ctx.beginPath();
        ctx.arc(c.x, c.y, bowR, c.angle - 0.72, c.angle + 0.72);
        ctx.stroke();
        ctx.restore();
      }

      if (highlightSp !== null && c.speciesId === highlightSp) {
        ctx.save();
        ctx.strokeStyle = 'rgba(229, 169, 76, 0.78)';
        ctx.lineWidth = 1.6 / camera.zoom;
        ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, 18 * c.genome.bodyScale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Inspected specimen vision cones & precision brass-ivory optical reticle
    if (selected) {
      this.drawSpecimenReticle(ctx, world, selected, camera);
    }

    // 6. Active wet-lab tool brush indicator
    if (overlay.cursorInCanvas && overlay.activeTool !== 'observe') {
      this.drawToolBrush(ctx, overlay, camera);
    }

    ctx.restore();

    // 7. Calibrated screen-space optical scale bar + subtle diurnal illumination phase (bottom-left)
    this.drawScaleBar(ctx, camera, world);
  }

  private stepAndDrawMotes(
    ctx: CanvasRenderingContext2D,
    world: PelagosWorld,
    mode: OpticalMode,
    dt: number
  ): void {
    const fluid = world.fluid;
    const boost = mode === 'hydrodynamics' ? 1.85 : 1.0;

    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      m.px = m.x;
      m.py = m.y;

      fluid.sampleVelocity(m.x, m.y, this.tmpVel);
      m.x += this.tmpVel.x * dt * 1.15;
      m.y += this.tmpVel.y * dt * 1.15;
      m.age += dt;

      if (
        m.age > m.life ||
        m.x < 16 ||
        m.x > WORLD_WIDTH - 16 ||
        m.y < 16 ||
        m.y > WORLD_HEIGHT - 16 ||
        fluid.isSolidWorld(m.x, m.y)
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
            : `rgba(218, 228, 224, ${(alpha * 0.72).toFixed(3)})`;
        ctx.lineWidth = m.size * 0.85;
        ctx.beginPath();
        ctx.moveTo(m.px - this.tmpVel.x * 0.06, m.py - this.tmpVel.y * 0.06);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();
      } else {
        ctx.fillStyle = `rgba(218, 228, 224, ${(alpha * 0.7).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.size * 0.68, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawDetritus(
    ctx: CanvasRenderingContext2D,
    world: PelagosWorld,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const list = world.detritus;
    if (list.length === 0) return;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.x < minX || m.x > maxX || m.y < minY || m.y > maxY) continue;
      const lifeFade = Math.min(1, m.age * 2.2) * Math.min(1, (m.maxAge - m.age) * 0.25);
      if (lifeFade <= 0.02) continue;
      const h = Math.round(m.hue);
      ctx.fillStyle = `hsla(${h}, 72%, 74%, ${(0.58 * lifeFade).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = `hsla(${h}, 86%, 84%, ${(0.18 * lifeFade).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.radius * 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawJets(ctx: CanvasRenderingContext2D, world: PelagosWorld): void {
    const t = world.simTime;
    for (let i = 0; i < world.jets.length; i++) {
      const j = world.jets[i];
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
    world: PelagosWorld,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    ctx.lineCap = 'round';
    for (let i = 0; i < world.creatures.length; i++) {
      const c = world.creatures[i];
      const count = c.trailCount;
      if (count < 3) continue;
      if (c.x < minX - 120 || c.x > maxX + 120 || c.y < minY - 120 || c.y > maxY + 120) continue;

      const start = (c.trailHead - count + TRAIL_CAPACITY) % TRAIL_CAPACITY;
      const hue = Math.round(c.genome.hue);
      let prevIdx = start;
      for (let s = 1; s < count; s++) {
        const curIdx = (start + s) % TRAIL_CAPACITY;
        const frac = s / count;
        ctx.strokeStyle = `hsla(${hue}, 82%, 74%, ${(frac * frac * 0.56).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.95, frac * 3.1 * c.genome.bodyScale);
        ctx.beginPath();
        ctx.moveTo(c.trailX[prevIdx], c.trailY[prevIdx]);
        ctx.lineTo(c.trailX[curIdx], c.trailY[curIdx]);
        ctx.stroke();
        prevIdx = curIdx;
      }
    }
  }

  private drawVents(ctx: CanvasRenderingContext2D, world: PelagosWorld): void {
    const t = world.simTime;
    const ventScale = world.config.ventIntensity;
    for (let i = 0; i < world.vents.length; i++) {
      const v = world.vents[i];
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

  private drawCourtshipLinks(
    ctx: CanvasRenderingContext2D,
    world: PelagosWorld,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    const creatures = world.creatures;
    let hasCourting = false;
    for (let i = 0; i < creatures.length; i++) {
      const c = creatures[i];
      if (c.courtshipTargetId !== null && c.courtshipGlow > 0.12) {
        hasCourting = true;
        break;
      }
    }
    if (!hasCourting) return;

    this.creatureById.clear();
    for (let i = 0; i < creatures.length; i++) {
      this.creatureById.set(creatures[i].id, creatures[i]);
    }

    const t = world.simTime;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < creatures.length; i++) {
      const c = creatures[i];
      if (c.courtshipTargetId === null || c.courtshipGlow <= 0.12) continue;
      const partner = this.creatureById.get(c.courtshipTargetId);
      if (!partner) continue;
      // Avoid double-drawing mutual locks
      if (partner.courtshipTargetId === c.id && c.id > partner.id) continue;
      if (
        (c.x < minX && partner.x < minX) ||
        (c.x > maxX && partner.x > maxX) ||
        (c.y < minY && partner.y < minY) ||
        (c.y > maxY && partner.y > maxY)
      ) {
        continue;
      }

      const dx = partner.x - c.x;
      const dy = partner.y - c.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1 || dist > 260) continue;

      const nx = -dy / dist;
      const ny = dx / dist;
      const bow = Math.sin(t * 2.8 + c.id * 0.7) * Math.min(20, dist * 0.18);
      const mx = (c.x + partner.x) * 0.5 + nx * bow;
      const my = (c.y + partner.y) * 0.5 + ny * bow;
      const distFade = Math.max(0, 1 - dist / 260);
      const glow = Math.min(1, Math.max(c.courtshipGlow, partner.courtshipGlow)) * distFade;
      const hue = Math.round((c.genome.hue + partner.genome.hue) * 0.5);

      ctx.strokeStyle = `hsla(${hue}, 86%, 78%, ${(glow * 0.34).toFixed(3)})`;
      ctx.lineWidth = 1.2 + glow * 0.9;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.quadraticCurveTo(mx, my, partner.x, partner.y);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = `hsla(${hue}, 92%, 86%, ${(glow * 0.62).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(mx, my, 1.8 + glow * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawPulses(ctx: CanvasRenderingContext2D, world: PelagosWorld): void {
    ctx.save();
    for (let i = 0; i < world.pulses.length; i++) {
      const p = world.pulses[i];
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
        // Oriented elliptical medusa hydrodynamic vortex ring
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
    world: PelagosWorld,
    c: Creature,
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

    const spName = world.taxonomy.getSpeciesName(c.speciesId);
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

  private drawScaleBar(ctx: CanvasRenderingContext2D, camera: Camera, world: PelagosWorld): void {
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
    // Lift scale bar above wrapped dock on narrower tablet viewports to prevent overlap
    const bottomInset = camera.viewWidth < 1140 ? 114 : 24;
    const padY = this.canvas.height - bottomInset * this.dpr;
    let solarTag = '';
    if (world.config.sunlight <= 0.02) {
      solarTag = '   Abyssal';
    } else if (world.config.diurnalCycle) {
      const dLight = world.getDiurnalLight();
      const pct = Math.round(dLight * 100);
      const phaseWord = world.getDiurnalPhaseLabel();
      solarTag = `   ${phaseWord} ${pct}%`;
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
}
