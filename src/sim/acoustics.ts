import { FluidField } from './fluid';
import { AcousticKind, Creature, Genome, WORLD_HEIGHT, WORLD_WIDTH } from './types';
import { clamp, wrapAngle } from './prng';

export const MAX_ACOUSTIC_WAVES = 48;
/** Float32 elements packed per wave: x, y, radius, angle, arcHalf, kindCode, hue, alpha, freqHz */
export const ACOUSTIC_STRIDE = 9;

export interface AcousticWave {
  active: boolean;
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  speed: number;
  angle: number;
  arcHalf: number;
  kind: AcousticKind;
  sourceId: number;
  sourceSpeciesId: number;
  sourceTrophic: number;
  hue: number;
  freqHz: number;
  alpha: number;
  /** Bitmask preventing the same radial ray from generating duplicate reef echoes */
  reflectedMask: number;
}

export interface CallSignature {
  kind: Exclude<AcousticKind, 'echo'>;
  freqHz: number;
  maxRadius: number;
  speed: number;
  arcHalf: number;
  cooldownSec: number;
}

export interface AcousticSenseOut {
  preyLeft: number;
  preyRight: number;
  threatLeft: number;
  threatRight: number;
  chorus: number;
  echoAvoidX: number;
  echoAvoidY: number;
  heardEcho: boolean;
  heardChorus: boolean;
  heardThreatPing: boolean;
}

export interface AcousticEchoEmission {
  x: number;
  y: number;
  angle: number;
  maxRadius: number;
  speed: number;
  hue: number;
  freqHz: number;
  sourceId: number;
  sourceSpeciesId: number;
  alpha: number;
}

export interface AcousticTelemetry {
  callsPerMin: number;
  echoesPerMin: number;
  activeWaves: number;
}

const ECHO_PROBE_RAYS = 6;

export function acousticKindToCode(kind: AcousticKind): number {
  switch (kind) {
    case 'click':
      return 0;
    case 'chirp':
      return 1;
    case 'song':
      return 2;
    case 'alarm':
      return 3;
    case 'echo':
      return 4;
  }
}

export function acousticCodeToKind(code: number): AcousticKind {
  switch (Math.round(code)) {
    case 0:
      return 'click';
    case 1:
      return 'chirp';
    case 2:
      return 'song';
    case 3:
      return 'alarm';
    default:
      return 'echo';
  }
}

/** Pre-allocate a bounded pool of reusable acoustic wavefront slots (zero hot-loop GC). */
export function createAcousticPool(capacity = MAX_ACOUSTIC_WAVES): AcousticWave[] {
  const pool: AcousticWave[] = new Array(capacity);
  for (let i = 0; i < capacity; i++) {
    pool[i] = {
      active: false,
      x: 0,
      y: 0,
      radius: 0,
      maxRadius: 120,
      speed: 250,
      angle: 0,
      arcHalf: Math.PI,
      kind: 'chirp',
      sourceId: -1,
      sourceSpeciesId: -1,
      sourceTrophic: 0,
      hue: 185,
      freqHz: 440,
      alpha: 0,
      reflectedMask: 0,
    };
  }
  return pool;
}

export function clearAcousticPool(pool: AcousticWave[]): void {
  for (let i = 0; i < pool.length; i++) {
    pool[i].active = false;
    pool[i].alpha = 0;
    pool[i].reflectedMask = 0;
  }
}

export function clearAcousticSense(out: AcousticSenseOut): void {
  out.preyLeft = 0;
  out.preyRight = 0;
  out.threatLeft = 0;
  out.threatRight = 0;
  out.chorus = 0;
  out.echoAvoidX = 0;
  out.echoAvoidY = 0;
  out.heardEcho = false;
  out.heardChorus = false;
  out.heardThreatPing = false;
}

/**
 * Derive an organism's emergent bioacoustic vocal signature directly from existing heritable
 * genome morphology (preserves full `PLG1:` DNA & `WorldSnapshotV1` backward compatibility).
 */
export function deriveCallSignature(g: Genome, stressed = false): CallSignature {
  const scaleInv = clamp(1.38 - g.bodyScale * 0.44, 0.46, 1.15);
  const cpgFactor = 0.8 + g.cpgFreq * 0.22;

  if (stressed) {
    return {
      kind: 'alarm',
      freqHz: Math.round(clamp(760 * scaleInv * cpgFactor, 580, 1480)),
      maxRadius: 155 + g.photophore * 50,
      speed: 290,
      arcHalf: Math.PI,
      cooldownSec: 3.1,
    };
  }

  // Active predators emit focused high-frequency echolocation clicks
  if (g.trophic >= 0.62) {
    return {
      kind: 'click',
      freqHz: Math.round(clamp(820 * scaleInv * cpgFactor, 640, 1650)),
      maxRadius: clamp(g.eyeRange * 1.45 + 75, 165, 325),
      speed: 300,
      arcHalf: 0.78, // ~89° forward sonar beam
      cooldownSec: clamp(2.8 - g.cpgFreq * 0.3, 1.7, 3.3),
    };
  }

  // Larger pulsing medusae & gliding sea-angels emit slow, deep resonant pelagic songs
  if (g.bodyPlan >= 0.56 && g.bodyScale >= 1.02) {
    return {
      kind: 'song',
      freqHz: Math.round(clamp(165 * scaleInv * (0.85 + g.cpgFreq * 0.1), 115, 265)),
      maxRadius: clamp(210 + g.bodyScale * 70 + g.photophore * 55, 230, 390),
      speed: 215,
      arcHalf: Math.PI,
      cooldownSec: clamp(7.4 - g.photophore * 1.4, 4.6, 8.2),
    };
  }

  // Small/medium grazers and schooling pteropods emit bright contact chirps
  return {
    kind: 'chirp',
    freqHz: Math.round(clamp(430 * scaleInv * cpgFactor, 310, 740)),
    maxRadius: clamp(145 + g.photophore * 60 + g.wingSpan * 30, 145, 265),
    speed: 255,
    arcHalf: 1.55,
    cooldownSec: clamp(5.2 - g.cpgFreq * 0.4, 3.2, 5.8),
  };
}

export function formatCallLabel(g: Genome): string {
  const sig = deriveCallSignature(g, false);
  const name = sig.kind === 'click' ? 'Click' : sig.kind === 'song' ? 'Song' : 'Chirp';
  return `${name} · ${sig.freqHz} Hz`;
}

/**
 * Advance one acoustic wavefront and probe a sparse fan of rays against basalt reefs.
 * When a primary wave strikes rock, invokes `onEcho` with a reflected calcite-silver return arc.
 */
export function stepAcousticWave(
  w: AcousticWave,
  dt: number,
  fluid: FluidField,
  onEcho: (echo: AcousticEchoEmission) => void
): void {
  if (!w.active) return;

  const prevR = w.radius;
  w.radius += w.speed * dt;
  const progress = w.radius / Math.max(40, w.maxRadius);
  w.alpha = w.kind === 'echo' ? (1 - progress) * 0.62 : (1 - progress) * 0.88;

  if (w.radius >= w.maxRadius || w.alpha <= 0.015) {
    w.active = false;
    w.alpha = 0;
    return;
  }

  // Primary waves reflect physically off solid basalt reef walls (once per radial sector)
  if (w.kind !== 'echo' && w.radius >= 16 && w.radius > prevR) {
    const isFull = w.arcHalf >= Math.PI - 0.05;
    const span = isFull ? Math.PI * 2 : w.arcHalf * 2;
    const sampleD = Math.max(fluid.cellW, fluid.cellH) * 0.8;

    for (let r = 0; r < ECHO_PROBE_RAYS; r++) {
      const bit = 1 << r;
      if ((w.reflectedMask & bit) !== 0) continue;

      const frac = isFull ? r / ECHO_PROBE_RAYS : (r + 0.5) / ECHO_PROBE_RAYS - 0.5;
      const rayAngle = isFull ? w.angle + frac * span : w.angle + frac * span;
      const px = w.x + Math.cos(rayAngle) * w.radius;
      const py = w.y + Math.sin(rayAngle) * w.radius;

      if (px < 10 || px > WORLD_WIDTH - 10 || py < 10 || py > WORLD_HEIGHT - 10) {
        w.reflectedMask |= bit;
        continue;
      }

      if (fluid.isSolidWorld(px, py)) {
        w.reflectedMask |= bit;

        // Estimate outward basalt reef surface normal from solidDensity finite differences
        const dL = fluid.sampleSolidDensity(px - sampleD, py);
        const dR = fluid.sampleSolidDensity(px + sampleD, py);
        const dU = fluid.sampleSolidDensity(px, py - sampleD);
        const dD = fluid.sampleSolidDensity(px, py + sampleD);
        let nx = dL - dR;
        let ny = dU - dD;
        const nMag = Math.hypot(nx, ny);
        if (nMag > 0.01) {
          nx /= nMag;
          ny /= nMag;
        } else {
          // Fallback: point directly back toward the emitter
          nx = -Math.cos(rayAngle);
          ny = -Math.sin(rayAngle);
        }

        const bounceAngle = Math.atan2(ny, nx);
        const remainR = clamp((w.maxRadius - w.radius) * 0.72 + 48, 56, 155);
        onEcho({
          x: px + nx * 5,
          y: py + ny * 5,
          angle: bounceAngle,
          maxRadius: remainR,
          speed: w.speed * 0.88,
          hue: w.hue,
          freqHz: Math.round(clamp(w.freqHz * 1.12, 160, 2200)),
          sourceId: w.sourceId,
          sourceSpeciesId: w.sourceSpeciesId,
          alpha: clamp(w.alpha * 0.75, 0.16, 0.56),
        });
      }
    }
  }
}

/**
 * Evaluate active acoustic wavefronts currently sweeping over an organism.
 * Produces directional prey eavesdropping, predator-click early warnings, conspecific
 * bioluminescent chorus pulses, and basalt-reef echo obstacle avoidance.
 */
export function senseAcousticWaves(
  c: Creature,
  waves: readonly AcousticWave[],
  out: AcousticSenseOut
): void {
  clearAcousticSense(out);
  const cosA = Math.cos(c.angle);
  const sinA = Math.sin(c.angle);
  const rightX = -sinA;
  const rightY = cosA;
  const isPredator = c.genome.trophic >= 0.58;
  const shellThickness = 22;

  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    if (!w.active || w.alpha < 0.08) continue;

    // Ignore own outgoing primary waves; DO listen to own reflected reef echoes!
    if (w.sourceId === c.id && w.kind !== 'echo') continue;

    const dx = c.x - w.x;
    const dy = c.y - w.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 4 || Math.abs(dist - w.radius) > shellThickness) continue;

    // Check directional beam coverage for clicks, chirps, and reef echoes
    if (w.arcHalf < Math.PI - 0.05) {
      const waveBearing = Math.atan2(dy, dx);
      if (Math.abs(wrapAngle(waveBearing - w.angle)) > w.arcHalf + 0.25) continue;
    }

    // Bearing from creature toward wave origin (for stereo eye/ear cues)
    const invD = 1 / dist;
    const toSrcX = -dx * invD;
    const toSrcY = -dy * invD;
    const sideDot = toSrcX * rightX + toSrcY * rightY;
    const strength = clamp(w.alpha * (1 - dist / Math.max(80, w.maxRadius)) * 1.15, 0, 0.9);
    if (strength <= 0.03) continue;

    if (w.kind === 'echo') {
      // Reflected echo warns fast swimmers away from nearby basalt reef walls
      if (dist < 140) {
        const push = (1 - dist / 140) * w.alpha;
        out.echoAvoidX += (dx * invD) * push;
        out.echoAvoidY += (dy * invD) * push;
        out.heardEcho = true;
      }
      continue;
    }

    if (w.kind === 'click' && !isPredator && w.sourceSpeciesId !== c.speciesId) {
      // Prey alerted by incoming predator sonar click (sonar vs evasion arms race)
      if (sideDot < 0) out.threatLeft = Math.max(out.threatLeft, strength * 0.85);
      else out.threatRight = Math.max(out.threatRight, strength * 0.85);
      out.heardThreatPing = true;
      continue;
    }

    if (w.kind === 'alarm') {
      if (isPredator && w.sourceSpeciesId !== c.speciesId) {
        // Predators eavesdrop on distress pings from vulnerable prey
        if (sideDot < 0) out.preyLeft = Math.max(out.preyLeft, strength * 0.88);
        else out.preyRight = Math.max(out.preyRight, strength * 0.88);
      } else if (w.sourceSpeciesId === c.speciesId) {
        // Conspecifics spread alertness away from the alarm source
        if (sideDot < 0) out.threatLeft = Math.max(out.threatLeft, strength * 0.55);
        else out.threatRight = Math.max(out.threatRight, strength * 0.55);
        out.heardThreatPing = true;
      }
      continue;
    }

    if (w.kind === 'chirp' || w.kind === 'song') {
      if (w.sourceSpeciesId === c.speciesId) {
        // Conspecific acoustic-bioluminescent chorus resonance
        out.chorus = Math.max(out.chorus, strength);
        out.heardChorus = true;
      } else if (isPredator && w.sourceTrophic < 0.48 && dist < 210) {
        // Passive sonar eavesdropping on loud prey chirps/songs
        if (sideDot < 0) out.preyLeft = Math.max(out.preyLeft, strength * 0.65);
        else out.preyRight = Math.max(out.preyRight, strength * 0.65);
      }
    }
  }
}
