import { BodySegment, Genome } from '../sim/types';
import { getBodyPlanKind, getTrophicGuild } from '../sim/genome';

export interface OrganismRenderStyle {
  phase: number;
  swimDrive: number;
  biolumFlash: number;
  energyRatio: number;
  mutagenGlow?: number;
  damageFlash?: number;
  neuralPulse?: number;
  /** Skip per-creature CanvasGradient allocations in full-tank mode (uses pre-baked glow sprites + fast translucent fills). */
  fastTankMode?: boolean;
}

// Pre-allocated scratch buffers for hull contour coordinates (zero per-frame array/object GC!)
const scratchLeftX = new Float32Array(12);
const scratchLeftY = new Float32Array(12);
const scratchRightX = new Float32Array(12);
const scratchRightY = new Float32Array(12);

// Lazy pre-rendered offscreen bioluminescent glow sprite atlas (24 hues x 15 deg, 64x64)
const GLOW_BUCKETS = 24;
const GLOW_SIZE = 64;
let glowAtlas: HTMLCanvasElement[] | null = null;

function getGlowSprite(hue: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!glowAtlas) {
    glowAtlas = new Array(GLOW_BUCKETS);
    for (let i = 0; i < GLOW_BUCKETS; i++) {
      const hDeg = i * (360 / GLOW_BUCKETS);
      const cv = document.createElement('canvas');
      cv.width = GLOW_SIZE;
      cv.height = GLOW_SIZE;
      const gctx = cv.getContext('2d');
      if (gctx) {
        const half = GLOW_SIZE * 0.5;
        const grad = gctx.createRadialGradient(half, half, 1, half, half, half);
        grad.addColorStop(0, `hsla(${hDeg}, 82%, 72%, 1)`);
        grad.addColorStop(0.52, `hsla(${hDeg}, 82%, 62%, 0.34)`);
        grad.addColorStop(1, `hsla(${hDeg}, 82%, 55%, 0)`);
        gctx.fillStyle = grad;
        gctx.fillRect(0, 0, GLOW_SIZE, GLOW_SIZE);
      }
      glowAtlas[i] = cv;
    }
  }
  const bucket = ((Math.round(hue / (360 / GLOW_BUCKETS)) % GLOW_BUCKETS) + GLOW_BUCKETS) % GLOW_BUCKETS;
  return glowAtlas[bucket];
}

/**
 * Draw an articulated translucent darkfield marine organism expressing its full heritable genome:
 * - Polychaete (segmented undulating mantle + beating cilia + flagellum)
 * - Pteropod / Wing-Ray (sweeping veined bioluminescent pelagic wings)
 * - Medusa / Jellyfish (pulsing contracting translucent bell + clover gonads + trailing stinging tentacles)
 * Plus hybrid crossbred traits (spines, mandibles, antennae, chloroplasts, photophores, refractive ocelli).
 */
export function drawArticulatedOrganism(
  ctx: CanvasRenderingContext2D,
  g: Genome,
  segments: readonly BodySegment[],
  style: OrganismRenderStyle
): void {
  const n = segments.length;
  if (n === 0) return;

  const head = segments[0];
  const tail = segments[n - 1];
  const hue = g.hue;
  const iridHue = (hue + 48 + Math.sin(style.phase * 0.45) * 26) % 360;
  const guild = getTrophicGuild(g.trophic);
  const plan = getBodyPlanKind(g.bodyPlan);
  const flash = Math.min(1, style.biolumFlash + (style.mutagenGlow ?? 0) * 0.8);
  const dmg = style.damageFlash ?? 0;
  const fillHue = dmg > 0.2 ? 8 : hue;

  // 1. Soft bioluminescent darkfield scatter halo (GPU sprite blit instead of per-creature createRadialGradient!)
  if (flash > 0.08 || g.photophore > 0.25) {
    const mid = segments[Math.floor(n * (plan === 'medusa' ? 0.15 : 0.4))];
    const glowR = (15 + n * 3.1 + (plan === 'medusa' ? 6 : 0)) * g.bodyScale * (0.85 + flash * 0.65);
    const glowHue = (style.mutagenGlow ?? 0) > 0.25 ? 286 : hue;
    const sprite = getGlowSprite(glowHue);
    if (sprite) {
      const prevA = ctx.globalAlpha;
      ctx.globalAlpha = prevA * (0.14 + flash * 0.26);
      ctx.drawImage(sprite, mid.x - glowR, mid.y - glowR, glowR * 2, glowR * 2);
      ctx.globalAlpha = prevA;
    } else {
      const grad = ctx.createRadialGradient(mid.x, mid.y, 1, mid.x, mid.y, glowR);
      grad.addColorStop(0, `hsla(${glowHue}, 82%, 72%, ${(0.14 + flash * 0.26).toFixed(3)})`);
      grad.addColorStop(1, `hsla(${glowHue}, 82%, 55%, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(mid.x, mid.y, glowR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 2. Trailing Tentacles (primary signature of Medusae, also visible on crossbred chimeras!)
  if (g.tentacleCount > 0) {
    drawTrailingTentacles(ctx, g, segments, style, iridHue, flash, plan === 'medusa');
  }

  // 3. Sweeping Translucent Pelagic Wings (signature of Pteropods, and crossbred winged lineages!)
  if (plan === 'pteropod' || g.wingSpan > 0.42) {
    const effectiveSpan = plan === 'pteropod' ? Math.max(0.45, g.wingSpan) : (g.wingSpan - 0.35) * 1.1;
    drawPelagicWings(ctx, g, segments, style, fillHue, iridHue, flash, effectiveSpan);
  }

  // 4. MEDUSA BODY PLAN: Pulsing translucent umbrella bell + radial canals + clover gonads
  if (plan === 'medusa') {
    drawMedusaBell(ctx, g, head, style, fillHue, iridHue, flash, dmg);
    // Optional predator jaws or spines if genetically spliced into a medusa chimera!
    if (g.trophic > 0.58) {
      drawMandibles(ctx, g, head, style, hue);
    }
    return;
  }

  // 5. Posterior Flagellum whip (sinusoidal hydrodynamic propulsion tail)
  if (g.flagellumLength > 0.08) {
    const whipLen = (10 + g.flagellumLength * 22) * g.bodyScale;
    const backAng = tail.angle + Math.PI;
    const bx = Math.cos(backAng);
    const by = Math.sin(backAng);
    const px = -by;
    const py = bx;
    const amp = (2.2 + style.swimDrive * 4.8) * g.bodyScale;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    const steps = 6;
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const sway = Math.sin(style.phase - n * 0.9 - t * 4.2) * amp * t;
      const fx = tail.x + bx * whipLen * t + px * sway;
      const fy = tail.y + by * whipLen * t + py * sway;
      ctx.lineTo(fx, fy);
    }
    ctx.strokeStyle = `hsla(${iridHue}, 78%, 76%, ${(0.42 + flash * 0.35).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.85, 1.5 * g.bodyScale);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // 6. Lateral Cilia / translucent swimming fin fringes
  if (g.ciliaDensity > 0.14) {
    const pairsPerSeg = Math.max(1, Math.round(1 + g.ciliaDensity * 2));
    const ciliaLen = (3.4 + g.ciliaDensity * 6.2) * g.bodyScale;
    ctx.save();
    ctx.strokeStyle = `hsla(${iridHue}, 74%, 80%, ${(0.32 + g.ciliaDensity * 0.25).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.6, 0.82 * g.bodyScale);
    ctx.lineCap = 'round';
    ctx.beginPath();

    for (let i = 0; i < n; i++) {
      const seg = segments[i];
      const cosA = Math.cos(seg.angle);
      const sinA = Math.sin(seg.angle);
      for (let p = 0; p < pairsPerSeg; p++) {
        const beat = Math.sin(style.phase * 1.4 - i * 1.15 - p * 0.55) * 0.55;
        const offset = (p - (pairsPerSeg - 1) * 0.5) * (seg.radius * 0.55);
        const cx = seg.x - cosA * offset;
        const cy = seg.y - sinA * offset;
        for (const side of [-1, 1]) {
          const baseAng = seg.angle + side * (Math.PI * 0.56) + side * beat * 0.45;
          const sx = cx + Math.cos(seg.angle + side * Math.PI * 0.5) * seg.radius * 0.88;
          const sy = cy + Math.sin(seg.angle + side * Math.PI * 0.5) * seg.radius * 0.88;
          const ex = sx + Math.cos(baseAng) * ciliaLen;
          const ey = sy + Math.sin(baseAng) * ciliaLen;
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 7. Chitinous Defensive Spines
  if (g.spineArmor > 0.22) {
    const spineLen = (3.0 + g.spineArmor * 8.5) * g.bodyScale;
    ctx.save();
    ctx.strokeStyle = `hsla(${(hue + 22) % 360}, 58%, 84%, ${(0.52 + g.spineArmor * 0.36).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.9, 1.32 * g.bodyScale);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const seg = segments[i];
      for (const side of [-1, 1]) {
        const ang = seg.angle + side * 2.15;
        const bx = seg.x + Math.cos(seg.angle + side * 1.65) * seg.radius * 0.82;
        const by = seg.y + Math.sin(seg.angle + side * 1.65) * seg.radius * 0.82;
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(ang) * spineLen, by + Math.sin(ang) * spineLen);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 8. Continuous Translucent Membrane Hull enveloping all articulated segments (zero-allocation scratch buffers)
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    const nx = -Math.sin(seg.angle);
    const ny = Math.cos(seg.angle);
    scratchLeftX[i] = seg.x - nx * seg.radius;
    scratchLeftY[i] = seg.y - ny * seg.radius;
    scratchRightX[i] = seg.x + nx * seg.radius;
    scratchRightY[i] = seg.y + ny * seg.radius;
  }

  const headTipX = head.x + Math.cos(head.angle) * head.radius * 1.18;
  const headTipY = head.y + Math.sin(head.angle) * head.radius * 1.18;
  const tailTipX = tail.x - Math.cos(tail.angle) * tail.radius * 1.05;
  const tailTipY = tail.y - Math.sin(tail.angle) * tail.radius * 1.05;

  ctx.beginPath();
  ctx.moveTo(headTipX, headTipY);

  for (let i = 0; i < n; i++) {
    const px = scratchRightX[i];
    const py = scratchRightY[i];
    const nx = i < n - 1 ? scratchRightX[i + 1] : tailTipX;
    const ny = i < n - 1 ? scratchRightY[i + 1] : tailTipY;
    ctx.quadraticCurveTo(px, py, (px + nx) * 0.5, (py + ny) * 0.5);
  }
  ctx.lineTo(tailTipX, tailTipY);

  for (let i = n - 1; i >= 0; i--) {
    const px = scratchLeftX[i];
    const py = scratchLeftY[i];
    const nx = i > 0 ? scratchLeftX[i - 1] : headTipX;
    const ny = i > 0 ? scratchLeftY[i - 1] : headTipY;
    ctx.quadraticCurveTo(px, py, (px + nx) * 0.5, (py + ny) * 0.5);
  }
  ctx.closePath();

  const baseA = 0.22 + g.membraneAlpha * 0.36;
  if (style.fastTankMode) {
    ctx.fillStyle = `hsla(${Math.round(fillHue)}, 64%, 44%, ${(baseA * 0.86).toFixed(2)})`;
  } else {
    const bodyGrad = ctx.createLinearGradient(headTipX, headTipY, tailTipX, tailTipY);
    bodyGrad.addColorStop(0, `hsla(${fillHue}, 66%, 56%, ${baseA.toFixed(3)})`);
    bodyGrad.addColorStop(0.55, `hsla(${iridHue}, 62%, 34%, ${(baseA * 0.85).toFixed(3)})`);
    bodyGrad.addColorStop(1, `hsla(${fillHue}, 58%, 26%, ${(baseA * 0.52).toFixed(3)})`);
    ctx.fillStyle = bodyGrad;
  }
  ctx.fill();

  ctx.strokeStyle =
    dmg > 0.2
      ? 'rgba(255, 130, 110, 0.95)'
      : `hsla(${Math.round(hue)}, 82%, ${Math.round(72 + flash * 16)}%, ${(0.68 + g.iridescence * 0.26).toFixed(2)})`;
  ctx.lineWidth = Math.max(0.95, 1.32 * g.bodyScale);
  ctx.stroke();

  // 9. Internal Anatomical Structures
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(head.x, head.y);
  for (let i = 1; i < n; i++) {
    ctx.lineTo(segments[i].x, segments[i].y);
  }
  ctx.strokeStyle = `hsla(${hue}, 70%, 84%, 0.34)`;
  ctx.lineWidth = Math.max(0.7, 1.0 * g.bodyScale);
  ctx.stroke();

  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    const orgR = seg.radius * (0.36 + style.energyRatio * 0.22);

    if (i === 0) {
      const nPulse = style.neuralPulse ?? 0.4;
      ctx.fillStyle = `hsla(${iridHue}, 90%, 86%, ${(0.45 + nPulse * 0.45).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(seg.x, seg.y, orgR * 0.85, 0, Math.PI * 2);
      ctx.fill();
    } else if (guild === 'phototroph') {
      ctx.fillStyle = `hsla(${(hue - 14 + 360) % 360}, 78%, 68%, ${(0.38 + style.energyRatio * 0.32).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(seg.x, seg.y, orgR * 0.78, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = `hsla(${hue}, 76%, 72%, ${(0.28 + style.energyRatio * 0.35).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(seg.x, seg.y, orgR * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }

    if (g.photophore > 0.38 && i > 0 && i < n) {
      const lanternA = 0.22 + flash * 0.72;
      ctx.fillStyle = `hsla(${iridHue}, 95%, 90%, ${lanternA.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(seg.x, seg.y, Math.max(1.1, seg.radius * 0.22 * (0.7 + flash * 0.6)), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // 10. Anterior Sensory & Feeding Apparatus
  const cosH = Math.cos(head.angle);
  const sinH = Math.sin(head.angle);
  const rx = -sinH;
  const ry = cosH;

  if (g.chemoGain > 0.45) {
    const antLen = (4.5 + g.chemoGain * 4.5) * g.bodyScale;
    ctx.save();
    ctx.strokeStyle = `hsla(${iridHue}, 75%, 82%, 0.56)`;
    ctx.lineWidth = Math.max(0.65, 0.85 * g.bodyScale);
    for (const side of [-1, 1]) {
      const sx = head.x + cosH * head.radius * 0.75 + rx * side * head.radius * 0.42;
      const sy = head.y + sinH * head.radius * 0.75 + ry * side * head.radius * 0.42;
      const sway = Math.sin(style.phase * 0.7 + side) * 0.16;
      const tipAng = head.angle + side * 0.46 + sway;
      const ctrlAng = head.angle + side * 0.24;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(
        sx + Math.cos(ctrlAng) * antLen * 0.55,
        sy + Math.sin(ctrlAng) * antLen * 0.55,
        sx + Math.cos(tipAng) * antLen,
        sy + Math.sin(tipAng) * antLen
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  if (g.trophic > 0.54) {
    drawMandibles(ctx, g, head, style, hue);
  }

  // Delicate refractive darkfield photoreceptor ocelli
  const eyeOffF = head.radius * 0.42;
  const eyeOffS = head.radius * (0.36 + (g.eyeFov - 0.6) * 0.12);
  const eyeR = Math.max(0.95, (1.05 + (g.eyeRange / 220) * 0.85) * g.bodyScale);
  const ocellusRimHue = guild === 'predator' ? 32 : iridHue;

  for (const side of [-1, 1]) {
    const ex = head.x + cosH * eyeOffF + rx * side * eyeOffS;
    const ey = head.y + sinH * eyeOffF + ry * side * eyeOffS;

    ctx.fillStyle = `hsla(${hue}, 42%, 12%, 0.86)`;
    ctx.strokeStyle = `hsla(${ocellusRimHue}, 82%, 82%, 0.85)`;
    ctx.lineWidth = Math.max(0.55, 0.72 * g.bodyScale);
    ctx.beginPath();
    ctx.arc(ex, ey, eyeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(246, 242, 232, 0.92)';
    ctx.beginPath();
    ctx.arc(ex + cosH * eyeR * 0.34, ey + sinH * eyeR * 0.34, eyeR * 0.34, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Pulsing translucent Medusa jellyfish dome bell with radial mesoglea canals and glowing gonads. */
function drawMedusaBell(
  ctx: CanvasRenderingContext2D,
  g: Genome,
  head: BodySegment,
  style: OrganismRenderStyle,
  fillHue: number,
  iridHue: number,
  flash: number,
  dmg: number
): void {
  const pulse = Math.sin(style.phase);
  // Real jellyfish contraction: narrows laterally while lengthening along swim axis during jet stroke!
  const bellW = (8.8 + g.aspectRatio * 3.8) * g.bodyScale * (1.0 - pulse * 0.19);
  const bellL = (8.2 + g.bodyScale * 2.2) * g.bodyScale * (1.0 + pulse * 0.16);

  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(head.angle);

  // Scalloped translucent dome bell silhouette
  ctx.beginPath();
  ctx.moveTo(-bellL * 0.38, -bellW);
  ctx.bezierCurveTo(bellL * 0.32, -bellW * 1.14, bellL * 1.18, -bellW * 0.62, bellL * 1.14, 0);
  ctx.bezierCurveTo(bellL * 1.18, bellW * 0.62, bellL * 0.32, bellW * 1.14, -bellL * 0.38, bellW);
  // Scalloped bell aperture margin
  ctx.quadraticCurveTo(-bellL * 0.12, bellW * 0.45, -bellL * 0.24, 0);
  ctx.quadraticCurveTo(-bellL * 0.12, -bellW * 0.45, -bellL * 0.38, -bellW);
  ctx.closePath();

  const a0 = 0.34 + g.membraneAlpha * 0.32 + flash * 0.16;
  if (style.fastTankMode) {
    ctx.fillStyle = `hsla(${Math.round(fillHue)}, 74%, 52%, ${(a0 * 0.62).toFixed(2)})`;
  } else {
    const grad = ctx.createRadialGradient(bellL * 0.32, 0, bellW * 0.12, bellL * 0.15, 0, bellW * 1.25);
    grad.addColorStop(0, `hsla(${iridHue}, 84%, 76%, ${(a0 * 0.85).toFixed(3)})`);
    grad.addColorStop(0.55, `hsla(${fillHue}, 72%, 44%, ${(a0 * 0.56).toFixed(3)})`);
    grad.addColorStop(1, `hsla(${fillHue}, 84%, 64%, ${(a0 * 0.78).toFixed(3)})`);
    ctx.fillStyle = grad;
  }
  ctx.fill();

  ctx.strokeStyle =
    dmg > 0.2
      ? 'rgba(255, 130, 110, 0.95)'
      : `hsla(${iridHue}, 88%, ${Math.round(74 + flash * 16)}%, ${(0.76 + g.iridescence * 0.2).toFixed(3)})`;
  ctx.lineWidth = Math.max(1.0, 1.35 * g.bodyScale);
  ctx.stroke();

  // Radial mesoglea canals
  ctx.strokeStyle = `hsla(${iridHue}, 82%, 86%, 0.34)`;
  ctx.lineWidth = 0.75;
  for (const frac of [-0.65, -0.25, 0.25, 0.65]) {
    ctx.beginPath();
    ctx.moveTo(bellL * 0.22, 0);
    ctx.quadraticCurveTo(bellL * 0.45, bellW * frac * 0.6, -bellL * 0.28, bellW * frac);
    ctx.stroke();
  }

  // Internal bioluminescent clover gonad sacs
  const gonadR = bellW * (0.2 + style.energyRatio * 0.12);
  ctx.fillStyle = `hsla(${(fillHue + 28) % 360}, 92%, 78%, ${(0.48 + flash * 0.42).toFixed(3)})`;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(bellL * 0.24, side * gonadR * 0.95, gonadR * 1.15, gonadR * 0.62, side * 0.25, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle marginal sensory rhopalia (tiny gleaming refractive dots along bell edge)
  ctx.fillStyle = 'rgba(246, 242, 232, 0.88)';
  for (const frac of [-0.72, 0, 0.72]) {
    ctx.beginPath();
    ctx.arc(-bellL * 0.28 + Math.abs(frac) * -bellL * 0.06, bellW * frac, Math.max(0.8, 0.95 * g.bodyScale), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

/** Graceful undulating translucent sea-angel / manta pelagic wings with internal veins. */
function drawPelagicWings(
  ctx: CanvasRenderingContext2D,
  g: Genome,
  segments: readonly BodySegment[],
  style: OrganismRenderStyle,
  fillHue: number,
  iridHue: number,
  flash: number,
  spanNorm: number
): void {
  const anchor = segments[Math.min(1, segments.length - 1)];
  const span = (10 + spanNorm * 19) * g.bodyScale;
  const chord = (7 + g.bodyScale * 5.5) * g.bodyScale;
  const flap = Math.sin(style.phase) * 0.34;
  const sweep = -0.35 + Math.cos(style.phase) * 0.18;

  ctx.save();
  ctx.translate(anchor.x, anchor.y);
  ctx.rotate(anchor.angle);

  for (const side of [-1, 1]) {
    const tipX = chord * (sweep - 0.12);
    const tipY = side * span * (0.86 + flap * 0.26);

    ctx.beginPath();
    ctx.moveTo(chord * 0.58, side * anchor.radius * 0.62);
    ctx.bezierCurveTo(
      chord * 0.82,
      side * span * 0.58,
      tipX + chord * 0.45,
      tipY * 1.06,
      tipX,
      tipY
    );
    ctx.bezierCurveTo(
      tipX - chord * 0.45,
      tipY * 0.84,
      -chord * 0.65,
      side * span * 0.35,
      -chord * 0.68,
      side * anchor.radius * 0.55
    );
    ctx.closePath();

    if (style.fastTankMode) {
      ctx.fillStyle = `hsla(${Math.round(iridHue)}, 78%, 64%, ${(0.24 + flash * 0.22).toFixed(2)})`;
    } else {
      const wGrad = ctx.createLinearGradient(0, 0, tipX, tipY);
      wGrad.addColorStop(0, `hsla(${fillHue}, 70%, 54%, ${(0.24 + g.membraneAlpha * 0.24).toFixed(3)})`);
      wGrad.addColorStop(0.65, `hsla(${iridHue}, 78%, 68%, ${(0.18 + flash * 0.24).toFixed(3)})`);
      wGrad.addColorStop(1, `hsla(${iridHue}, 88%, 82%, ${(0.34 + flash * 0.3).toFixed(3)})`);
      ctx.fillStyle = wGrad;
    }
    ctx.fill();

    ctx.strokeStyle = `hsla(${iridHue}, 84%, 80%, ${(0.56 + flash * 0.3).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.75, 1.05 * g.bodyScale);
    ctx.stroke();

    // Delicate wing structural vein
    ctx.strokeStyle = `hsla(${iridHue}, 86%, 88%, 0.34)`;
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.moveTo(chord * 0.12, side * anchor.radius * 0.6);
    ctx.quadraticCurveTo(chord * 0.18, tipY * 0.55, tipX * 0.86, tipY * 0.86);
    ctx.stroke();
  }

  ctx.restore();
}

/** Multi-strand trailing undulating tentacles with luminous nematocyst nodes. */
function drawTrailingTentacles(
  ctx: CanvasRenderingContext2D,
  g: Genome,
  segments: readonly BodySegment[],
  style: OrganismRenderStyle,
  iridHue: number,
  flash: number,
  fromHeadBell: boolean
): void {
  const count = g.tentacleCount;
  const anchor = fromHeadBell ? segments[0] : segments[segments.length - 1];
  const baseBack = anchor.angle + Math.PI;
  const bx = Math.cos(baseBack);
  const by = Math.sin(baseBack);
  const px = -by;
  const py = bx;
  const len = (fromHeadBell ? 22 + g.segmentCount * 3.8 : 14 + g.bodyScale * 10) * g.bodyScale;
  const spread = (fromHeadBell ? 5.8 : 3.2) * g.bodyScale;

  ctx.save();
  ctx.lineCap = 'round';
  for (let t = 0; t < count; t++) {
    const u = count === 1 ? 0 : (t / (count - 1)) * 2 - 1; // -1..1
    const sx = anchor.x + bx * (fromHeadBell ? 2.5 * g.bodyScale : 0) + px * u * spread;
    const sy = anchor.y + by * (fromHeadBell ? 2.5 * g.bodyScale : 0) + py * u * spread;
    const tLen = len * (0.78 + 0.32 * (1 - Math.abs(u) * 0.5));

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    const steps = 6;
    let lastX = sx;
    let lastY = sy;
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const wave =
        Math.sin(style.phase * 1.15 - f * 4.4 + t * 1.05) * (2.6 + f * 5.2) * g.bodyScale;
      const fx = sx + bx * tLen * f + px * (u * spread * f * 0.45 + wave);
      const fy = sy + by * tLen * f + py * (u * spread * f * 0.45 + wave);
      ctx.lineTo(fx, fy);
      lastX = fx;
      lastY = fy;
    }
    ctx.strokeStyle = `hsla(${iridHue}, 82%, 78%, ${(0.34 + flash * 0.36).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.6, (0.95 - Math.abs(u) * 0.25) * g.bodyScale);
    ctx.stroke();

    // Glowing terminal nematocyst bead
    if (flash > 0.15) {
      ctx.fillStyle = `hsla(${iridHue}, 94%, 88%, ${(0.4 + flash * 0.45).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(lastX, lastY, Math.max(0.85, 1.15 * g.bodyScale), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawMandibles(
  ctx: CanvasRenderingContext2D,
  g: Genome,
  head: BodySegment,
  style: OrganismRenderStyle,
  hue: number
): void {
  const cosH = Math.cos(head.angle);
  const sinH = Math.sin(head.angle);
  const rx = -sinH;
  const ry = cosH;
  const jawScale = (g.trophic - 0.45) * 10.5 * g.bodyScale;
  const jawSpread = 0.32 + Math.sin(style.phase * 1.2) * 0.08;
  ctx.save();
  ctx.strokeStyle = `hsla(${(hue + 14) % 360}, 85%, 82%, 0.88)`;
  ctx.lineWidth = Math.max(1.0, 1.45 * g.bodyScale);
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const bx = head.x + cosH * head.radius * 0.82 + rx * side * head.radius * 0.34;
    const by = head.y + sinH * head.radius * 0.82 + ry * side * head.radius * 0.34;
    const midX = bx + Math.cos(head.angle + side * jawSpread) * jawScale * 0.7;
    const midY = by + Math.sin(head.angle + side * jawSpread) * jawScale * 0.7;
    const tipX = bx + Math.cos(head.angle - side * 0.12) * jawScale * 1.05;
    const tipY = by + Math.sin(head.angle - side * 0.12) * jawScale * 1.05;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(midX, midY, tipX, tipY);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Render a standalone centered high-magnification specimen portrait onto any small or studio canvas
 * (used for the Specimen Inspector, Specimen Jar cards, and live Genome Sculptor!).
 */
export function renderSpecimenPortrait(
  canvas: HTMLCanvasElement,
  genome: Genome,
  timeSec = 0
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 4, w * 0.5, h * 0.5, Math.max(w, h) * 0.68);
  bg.addColorStop(0, '#0c212f');
  bg.addColorStop(1, '#050d14');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle calibrated optical reticle hairlines
  ctx.strokeStyle = 'rgba(233, 229, 218, 0.08)';
  ctx.lineWidth = Math.max(1, w / 280);
  ctx.beginPath();
  ctx.moveTo(w * 0.5, 8);
  ctx.lineTo(w * 0.5, h - 8);
  ctx.moveTo(8, h * 0.5);
  ctx.lineTo(w - 8, h * 0.5);
  ctx.stroke();

  const plan = getBodyPlanKind(genome.bodyPlan);
  const count = genome.segmentCount;
  const baseRadius = 5.4 * genome.bodyScale * Math.sqrt(genome.aspectRatio);
  const spacing = (5.2 * genome.bodyScale) / Math.sqrt(genome.aspectRatio);
  const wingExtent = plan === 'pteropod' || genome.wingSpan > 0.42 ? (12 + genome.wingSpan * 21) * genome.bodyScale : 0;
  const totalLen =
    plan === 'medusa'
      ? (44 + genome.segmentCount * 3.8) * genome.bodyScale
      : spacing * (count - 1) + genome.flagellumLength * 18 * genome.bodyScale + baseRadius * 2.8;
  const totalSpan = Math.max(baseRadius * 3.6, wingExtent * 2.25, plan === 'medusa' ? 28 * genome.bodyScale : 14);
  const fitScale = Math.min((w * 0.72) / Math.max(26, totalLen), (h * 0.68) / Math.max(18, totalSpan));

  const segs: BodySegment[] = [];
  const startX = plan === 'medusa' ? 8 * genome.bodyScale : (spacing * (count - 1)) * 0.36;
  const phase = timeSec * genome.cpgFreq * 3.6;

  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    const profile = i === 0 ? 0.92 : 1.04 - t * (1 - genome.taper);
    const waveY = Math.sin(phase - i * 0.85) * 1.9 * i * 0.45;
    const nextWaveY = Math.sin(phase - (i + 0.5) * 0.85) * 1.9 * (i + 0.5) * 0.45;
    segs.push({
      x: startX - i * spacing,
      y: waveY,
      angle: Math.atan2(waveY - nextWaveY, spacing * 0.5),
      radius: Math.max(2.1, baseRadius * profile),
    });
  }

  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.scale(fitScale, fitScale);
  drawArticulatedOrganism(ctx, genome, segs, {
    phase,
    swimDrive: 0.68,
    biolumFlash: 0.48 * genome.photophore,
    energyRatio: 0.82,
    neuralPulse: 0.5 + 0.5 * Math.sin(timeSec * 3.1),
  });
  ctx.restore();
}
