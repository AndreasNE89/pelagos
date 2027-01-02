import { FluidField } from './fluid';
import { PelagosWorld } from './world';
import {
  ACOUSTIC_STRIDE,
  AcousticTelemetry,
  MAX_ACOUSTIC_WAVES,
  acousticKindToCode,
} from './acoustics';
import { AcousticClipEvent } from '../audio/wavRecorder';
import {
  ArchetypeId,
  ChallengeStatus,
  Clade,
  Creature,
  CurrentJet,
  EcologicalBulletin,
  EpochSummary,
  FLUID_COLS,
  FLUID_ROWS,
  FieldNote,
  FoodWebEdge,
  Genome,
  HydrothermalVent,
  PuzzleStatePacket,
  ReefTemplateId,
  SimEvent,
  TRAIL_CAPACITY,
  TelemetryPoint,
  VisualPulse,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  WorldConfig,
  WorldRecordEntry,
  WorldSnapshotV1,
} from './types';
import { clamp } from './prng';

export const MAX_RENDER_CREATURES = 320;
export const MAX_RENDER_SEGMENTS = 7;
export const MAX_RENDER_DETRITUS = 340;

/**
 * Stride (in float32 elements) for each packed organism in `FrameBuffers.creatures`.
 * Indices:
 *  0: id, 1: speciesId, 2: x, 3: y, 4: angle,
 *  5: phase, 6: swimDrive, 7: biolumFlash, 8: energyRatio,
 *  9: mutagenGlow, 10: damageFlash, 11: neuralPulse,
 * 12: courtshipTargetId (-1 if none), 13: courtshipGlow,
 * 14: draftingFactor,
 * 15: symbiontPartnerId (-1 if none), 16: symbiontRole (0=none,1=cleaner,2=host), 17: symbiosisGlow,
 * 18..33: visual genome fields (bodyPlan, wingSpan, tentacleCount, segmentCount, bodyScale,
 *         aspectRatio, taper, flagellumLength, ciliaDensity, spineArmor, trophic, chemoGain,
 *         photophore, hue, iridescence, membraneAlpha)
 */
export const CREATURE_STRIDE = 34;
export const SEGMENT_STRIDE = 4; // x, y, angle, radius
export const DETRITUS_STRIDE = 6; // x, y, radius, hue, age, maxAge
export const TRAIL_STRIDE = 1 + TRAIL_CAPACITY * 2; // count, x0, y0, ...

export interface FrameBuffers {
  bufA: Uint8Array;
  bufB: Uint8Array;
  bufBio: Uint8Array;
  creatures: Float32Array;
  segments: Float32Array;
  trails: Float32Array;
  detritus: Float32Array;
  acoustics: Float32Array;
}

export function createFrameBuffers(cols = FLUID_COLS, rows = FLUID_ROWS): FrameBuffers {
  const fluidCells = cols * rows;
  return {
    bufA: new Uint8Array(fluidCells * 4),
    bufB: new Uint8Array(fluidCells * 4),
    bufBio: new Uint8Array(fluidCells * 2),
    creatures: new Float32Array(MAX_RENDER_CREATURES * CREATURE_STRIDE),
    segments: new Float32Array(MAX_RENDER_CREATURES * MAX_RENDER_SEGMENTS * SEGMENT_STRIDE),
    trails: new Float32Array(MAX_RENDER_CREATURES * TRAIL_STRIDE),
    detritus: new Float32Array(MAX_RENDER_DETRITUS * DETRITUS_STRIDE),
    acoustics: new Float32Array(MAX_ACOUSTIC_WAVES * ACOUSTIC_STRIDE),
  };
}

export function collectBufferTransferables(b: FrameBuffers): Transferable[] {
  return [
    b.bufA.buffer,
    b.bufB.buffer,
    b.bufBio.buffer,
    b.creatures.buffer,
    b.segments.buffer,
    b.trails.buffer,
    b.detritus.buffer,
    b.acoustics.buffer,
  ];
}

export interface ObservatoryPacket {
  tick: number;
  maxGeneration: number;
  scenarioId: string;
  config: WorldConfig;
  clades: Clade[];
  fieldNotes: FieldNote[];
  telemetry: TelemetryPoint[];
  worldRecords: WorldRecordEntry[];
  foodWebEdges: FoodWebEdge[];
  epochs: EpochSummary[];
  challenges: ChallengeStatus[];
  acoustics: AcousticTelemetry;
  reefStats: {
    coveragePct: number;
    accretedTotal: number;
    erodedTotal: number;
  };
  oceanStats: {
    meanSalinityPsu: number;
    haloclineDeltaPsu: number;
  };
  dslStats: {
    meanDepthPct: number;
    migratorCount: number;
    chorusActive: boolean;
  };
}

export interface RenderFramePacket {
  buffers: FrameBuffers;
  fluidCols: number;
  fluidRows: number;
  creatureCount: number;
  trailsPacked: boolean;
  detritusCount: number;
  acousticCount: number;
  tick: number;
  simTime: number;
  maxGeneration: number;
  scenarioId: string;
  livingSpeciesCount: number;
  diurnalLight: number;
  diurnalPhaseLabel: 'Day' | 'Dusk' | 'Night' | 'Dawn';
  sunlight: number;
  diurnalCycle: boolean;
  dslMeanDepthPct: number;
  dslBandMinY: number;
  dslBandMaxY: number;
  dslMigratorCount: number;
  dslChorusActive: boolean;
  sunWest: number;
  sunEast: number;
  ventIntensity: number;
  meanFluidKE: number;
  simMsPerTick: number;
  vents: HydrothermalVent[];
  jets: CurrentJet[];
  pulses: VisualPulse[];
  events: SimEvent[];
  inspectedCreature: Creature | null;
  inspectedSpeciesName: string;
  latestBulletin: EcologicalBulletin | null;
  puzzle: PuzzleStatePacket | null;
  observatory: ObservatoryPacket | null;
  jumpingRemaining: number;
  toastMessage?: string;
  autoSelectCreatureId?: number;
}

/**
 * Pack 2D Navier-Stokes fluid scalar & vector fields into compact GPU-ready RGBA8 + RG8 textures.
 * `bufBio` packs biofilm in channel R (even indices) and salinity in channel G (odd indices).
 * Used identically on both the Web Worker thread and main-thread fallback.
 */
export function packFluidBuffers(
  fluid: FluidField,
  bufA: Uint8Array,
  bufB: Uint8Array,
  bufBio: Uint8Array
): void {
  const size = fluid.size;
  const n = fluid.nutrients;
  const pA = fluid.pheromoneA;
  const pB = fluid.pheromoneB;
  const temp = fluid.temp;
  const u = fluid.u;
  const v = fluid.v;
  const curl = fluid.curl;
  const solidDensity = fluid.solidDensity;
  const biofilm = fluid.biofilm;
  const salinity = fluid.salinity;

  for (let k = 0; k < size; k++) {
    const o = k << 2;
    const vn = n[k] * (1 / 2.2);
    const va = pA[k] * (1 / 1.6);
    const vb = pB[k] * (1 / 1.6);
    const vt = temp[k];
    bufA[o] = vn <= 0 ? 0 : vn >= 1 ? 255 : (vn * 255 + 0.5) | 0;
    bufA[o + 1] = va <= 0 ? 0 : va >= 1 ? 255 : (va * 255 + 0.5) | 0;
    bufA[o + 2] = vb <= 0 ? 0 : vb >= 1 ? 255 : (vb * 255 + 0.5) | 0;
    bufA[o + 3] = vt <= 0 ? 0 : vt >= 1 ? 255 : (vt * 255 + 0.5) | 0;

    const vu = u[k] * (1 / 140) + 0.5;
    const vv = v[k] * (1 / 140) + 0.5;
    const vc = curl[k] * (1 / 4.5) + 0.5;
    const vs = solidDensity[k];
    bufB[o] = vu <= 0 ? 0 : vu >= 1 ? 255 : (vu * 255 + 0.5) | 0;
    bufB[o + 1] = vv <= 0 ? 0 : vv >= 1 ? 255 : (vv * 255 + 0.5) | 0;
    bufB[o + 2] = vc <= 0 ? 0 : vc >= 1 ? 255 : (vc * 255 + 0.5) | 0;
    bufB[o + 3] = vs <= 0 ? 0 : vs >= 1 ? 255 : (vs * 255 + 0.5) | 0;

    const bio = biofilm[k];
    const sal = salinity[k];
    const bo = k << 1;
    bufBio[bo] = bio <= 0 ? 0 : bio >= 1 ? 255 : (bio * 255 + 0.5) | 0;
    bufBio[bo + 1] = sal <= 0 ? 0 : sal >= 1 ? 255 : (sal * 255 + 0.5) | 0;
  }
}

/**
 * Sample fluid velocity (world units/sec) directly from packed GPU texture `bufB` (bilinear).
 * Eliminates duplicating raw Float32Array velocity grids across the Worker boundary.
 */
export function samplePackedFluidVelocity(
  bufB: Uint8Array,
  cols: number,
  rows: number,
  wx: number,
  wy: number,
  out: { x: number; y: number }
): void {
  const gx = clamp((wx / WORLD_WIDTH) * cols - 0.5, 0, cols - 1.001);
  const gy = clamp((wy / WORLD_HEIGHT) * rows - 0.5, 0, rows - 1.001);
  const i0 = gx | 0;
  const j0 = gy | 0;
  const i1 = i0 + 1 < cols ? i0 + 1 : i0;
  const j1 = j0 + 1 < rows ? j0 + 1 : j0;
  const sx = gx - i0;
  const sy = gy - j0;

  const o00 = (j0 * cols + i0) << 2;
  const o10 = (j0 * cols + i1) << 2;
  const o01 = (j1 * cols + i0) << 2;
  const o11 = (j1 * cols + i1) << 2;

  const w00 = (1 - sx) * (1 - sy);
  const w10 = sx * (1 - sy);
  const w01 = (1 - sx) * sy;
  const w11 = sx * sy;

  const uNorm = (bufB[o00] * w00 + bufB[o10] * w10 + bufB[o01] * w01 + bufB[o11] * w11) / 255;
  const vNorm =
    (bufB[o00 + 1] * w00 + bufB[o10 + 1] * w10 + bufB[o01 + 1] * w01 + bufB[o11 + 1] * w11) / 255;

  out.x = (uNorm - 0.5) * 140;
  out.y = (vNorm - 0.5) * 140;
}

/** Check whether world coordinate lies on solid basalt reef directly from packed `bufB` alpha channel. */
export function isPackedFluidSolid(
  bufB: Uint8Array,
  cols: number,
  rows: number,
  wx: number,
  wy: number
): boolean {
  const i = clamp(((wx / WORLD_WIDTH) * cols) | 0, 0, cols - 1);
  const j = clamp(((wy / WORLD_HEIGHT) * rows) | 0, 0, rows - 1);
  return bufB[((j * cols + i) << 2) + 3] >= 128;
}

/** Pack an Observatory metadata snapshot (clades, telemetry, food web, epochs, challenges). */
export function packObservatoryPacket(world: PelagosWorld): ObservatoryPacket {
  const dsl = world.getDslSnapshot();
  return {
    tick: world.tick,
    maxGeneration: world.maxGeneration,
    scenarioId: world.scenarioId,
    config: { ...world.config },
    clades: world.taxonomy.getAllClades(),
    fieldNotes: world.taxonomy.notes.slice(),
    telemetry: world.telemetry.slice(),
    worldRecords: world.getWorldRecords(),
    foodWebEdges: world.getFoodWebEdges(8),
    epochs: world.getEpochSummaries(),
    challenges: world.getChallenges(),
    acoustics: world.getAcousticTelemetry(),
    reefStats: {
      coveragePct: world.fluid.computeReefCoveragePct(),
      accretedTotal: world.totalReefAccreted,
      erodedTotal: world.totalReefEroded,
    },
    oceanStats: {
      meanSalinityPsu: Math.round(5 + world.fluid.meanSalinity * 60),
      haloclineDeltaPsu: Math.round(world.fluid.haloclineContrast * 60),
    },
    dslStats: {
      meanDepthPct: Math.round(dsl.meanDepthNorm * 100),
      migratorCount: dsl.migratorCount,
      chorusActive: dsl.chorusActive,
    },
  };
}

export interface PackFrameOptions {
  selectedCreatureId: number | null;
  showTrails: boolean;
  includeObservatory: boolean;
  simMsPerTick: number;
  jumpingRemaining: number;
  toastMessage?: string;
  autoSelectCreatureId?: number;
}

/**
 * Pack the complete visual + telemetry state of a PelagosWorld into pre-allocated typed buffers.
 * Zero per-creature object allocations on the hot path; safe for zero-copy Worker transfers.
 */
export function packWorldFrame(
  world: PelagosWorld,
  buffers: FrameBuffers,
  options: PackFrameOptions
): RenderFramePacket {
  packFluidBuffers(world.fluid, buffers.bufA, buffers.bufB, buffers.bufBio);

  const creatures = world.creatures;
  const cCount = Math.min(creatures.length, MAX_RENDER_CREATURES);
  const cBuf = buffers.creatures;
  const sBuf = buffers.segments;
  const tBuf = buffers.trails;
  const packTrails = options.showTrails;

  let inspectedCreature: Creature | null = null;
  const targetSelectedId = options.autoSelectCreatureId ?? options.selectedCreatureId;

  for (let i = 0; i < cCount; i++) {
    const c = creatures[i];
    const g = c.genome;
    if (targetSelectedId !== null && c.id === targetSelectedId) {
      inspectedCreature = c;
    }

    let neuralSum = 0;
    const hs = c.brainState;
    for (let k = 0; k < hs.length; k++) neuralSum += Math.abs(Math.tanh(hs[k]));
    const neuralPulse = hs.length > 0 ? neuralSum / hs.length : 0.3;

    const base = i * CREATURE_STRIDE;
    cBuf[base] = c.id;
    cBuf[base + 1] = c.speciesId;
    cBuf[base + 2] = c.x;
    cBuf[base + 3] = c.y;
    cBuf[base + 4] = c.angle;
    cBuf[base + 5] = c.phase;
    cBuf[base + 6] = c.swimDrive;
    cBuf[base + 7] = c.biolumFlash;
    cBuf[base + 8] = c.energy / Math.max(1, c.maxEnergy);
    cBuf[base + 9] = c.mutagenGlow;
    cBuf[base + 10] = c.damageFlash;
    cBuf[base + 11] = neuralPulse;
    cBuf[base + 12] = c.courtshipTargetId ?? -1;
    cBuf[base + 13] = c.courtshipGlow;
    cBuf[base + 14] = c.draftingFactor;
    cBuf[base + 15] = c.symbiontPartnerId ?? -1;
    cBuf[base + 16] = c.symbiontRole === 'cleaner' ? 1 : c.symbiontRole === 'host' ? 2 : 0;
    cBuf[base + 17] = c.symbiosisGlow;

    cBuf[base + 18] = g.bodyPlan;
    cBuf[base + 19] = g.wingSpan;
    cBuf[base + 20] = g.tentacleCount;
    cBuf[base + 21] = c.segments.length;
    cBuf[base + 22] = g.bodyScale;
    cBuf[base + 23] = g.aspectRatio;
    cBuf[base + 24] = g.taper;
    cBuf[base + 25] = g.flagellumLength;
    cBuf[base + 26] = g.ciliaDensity;
    cBuf[base + 27] = g.spineArmor;
    cBuf[base + 28] = g.trophic;
    cBuf[base + 29] = g.chemoGain;
    cBuf[base + 30] = g.photophore;
    cBuf[base + 31] = g.hue;
    cBuf[base + 32] = g.iridescence;
    cBuf[base + 33] = g.membraneAlpha;

    const segs = c.segments;
    const segLen = Math.min(segs.length, MAX_RENDER_SEGMENTS);
    const segBase = i * MAX_RENDER_SEGMENTS * SEGMENT_STRIDE;
    for (let s = 0; s < segLen; s++) {
      const so = segBase + s * SEGMENT_STRIDE;
      sBuf[so] = segs[s].x;
      sBuf[so + 1] = segs[s].y;
      sBuf[so + 2] = segs[s].angle;
      sBuf[so + 3] = segs[s].radius;
    }

    if (packTrails) {
      const tBase = i * TRAIL_STRIDE;
      const cnt = c.trailCount;
      tBuf[tBase] = cnt;
      const start = (c.trailHead - cnt + TRAIL_CAPACITY) % TRAIL_CAPACITY;
      for (let s = 0; s < cnt; s++) {
        const idx = (start + s) % TRAIL_CAPACITY;
        tBuf[tBase + 1 + s * 2] = c.trailX[idx];
        tBuf[tBase + 2 + s * 2] = c.trailY[idx];
      }
    }
  }

  const dList = world.detritus;
  const dCount = Math.min(dList.length, MAX_RENDER_DETRITUS);
  const dBuf = buffers.detritus;
  for (let i = 0; i < dCount; i++) {
    const m = dList[i];
    const o = i * DETRITUS_STRIDE;
    dBuf[o] = m.x;
    dBuf[o + 1] = m.y;
    dBuf[o + 2] = m.radius;
    dBuf[o + 3] = m.hue;
    dBuf[o + 4] = m.age;
    dBuf[o + 5] = m.maxAge;
  }

  const aPool = world.acousticWaves;
  const aBuf = buffers.acoustics;
  let aCount = 0;
  for (let i = 0; i < aPool.length && aCount < MAX_ACOUSTIC_WAVES; i++) {
    const w = aPool[i];
    if (!w.active || w.alpha <= 0.015) continue;
    const o = aCount * ACOUSTIC_STRIDE;
    aBuf[o] = w.x;
    aBuf[o + 1] = w.y;
    aBuf[o + 2] = w.radius;
    aBuf[o + 3] = w.angle;
    aBuf[o + 4] = w.arcHalf;
    aBuf[o + 5] = acousticKindToCode(w.kind);
    aBuf[o + 6] = w.hue;
    aBuf[o + 7] = w.alpha;
    aBuf[o + 8] = w.freqHz;
    aCount++;
  }

  const dLight = world.getDiurnalLight();
  const dsl = world.getDslSnapshot();
  const sunWest = world.config.sunlight * world.config.westSunlightMultiplier * dLight;
  const sunEast = world.config.sunlight * world.config.eastSunlightMultiplier * dLight;
  const events = world.drainEvents();

  return {
    buffers,
    fluidCols: world.fluid.cols,
    fluidRows: world.fluid.rows,
    creatureCount: cCount,
    trailsPacked: packTrails,
    detritusCount: dCount,
    acousticCount: aCount,
    tick: world.tick,
    simTime: world.simTime,
    maxGeneration: world.maxGeneration,
    scenarioId: world.scenarioId,
    livingSpeciesCount: world.taxonomy.getLivingClades().length,
    diurnalLight: dLight,
    diurnalPhaseLabel: world.getDiurnalPhaseLabel(),
    sunlight: world.config.sunlight,
    diurnalCycle: world.config.diurnalCycle,
    dslMeanDepthPct: Math.round(dsl.meanDepthNorm * 100),
    dslBandMinY: dsl.bandMinY,
    dslBandMaxY: dsl.bandMaxY,
    dslMigratorCount: dsl.migratorCount,
    dslChorusActive: dsl.chorusActive,
    sunWest,
    sunEast,
    ventIntensity: world.config.ventIntensity,
    meanFluidKE: world.fluid.meanKineticEnergy,
    simMsPerTick: options.simMsPerTick,
    vents: world.vents.map((v) => ({ ...v })),
    jets: world.jets.map((j) => ({ ...j })),
    pulses: world.pulses.map((p) => ({ ...p })),
    events,
    inspectedCreature,
    inspectedSpeciesName: inspectedCreature
      ? world.taxonomy.getSpeciesName(inspectedCreature.speciesId)
      : '',
    latestBulletin: world.latestBulletin ? { ...world.latestBulletin } : null,
    puzzle: world.puzzlePacket,
    observatory: options.includeObservatory ? packObservatoryPacket(world) : null,
    jumpingRemaining: options.jumpingRemaining,
    toastMessage: options.toastMessage,
    autoSelectCreatureId: options.autoSelectCreatureId,
  };
}

/** Worker protocol command messages sent from Main Thread -> Simulation Worker. */
export type SimCommand =
  | { type: 'loadScenario'; scenarioId: string }
  | { type: 'loadPuzzle'; puzzleId: string; runId: number }
  | { type: 'puzzleStrokeStart'; tool: 'rock' | 'stir' }
  | { type: 'setConfig'; patch: Partial<WorldConfig> }
  | { type: 'stir'; x: number; y: number; vx: number; vy: number; radius: number }
  | {
      type: 'feed';
      x: number;
      y: number;
      amount: number;
      radius: number;
      detritusCount: number;
      spread: number;
      energy: number;
      consumeCharge?: boolean;
    }
  | { type: 'feedStrokeEnd' }
  | { type: 'rockLine'; x0: number; y0: number; x1: number; y1: number; radius: number; solid: boolean }
  | { type: 'ventToggle'; x: number; y: number }
  | { type: 'jetAdd'; x: number; y: number; angle: number; strength: number; radius: number }
  | { type: 'jetRemove'; x: number; y: number; maxDist: number }
  | { type: 'mutagen'; x: number; y: number; radius: number }
  | { type: 'sonarPing'; x: number; y: number }
  | { type: 'spawnArchetype'; archetype: ArchetypeId; x: number; y: number }
  | { type: 'spawnGenome'; genome: Genome; x: number; y: number; count: number; label?: string }
  | { type: 'cloneCreature'; id: number }
  | { type: 'mutateCreature'; id: number }
  | { type: 'reviveClade'; cladeId: number; x: number; y: number }
  | { type: 'applyReefTemplate'; templateId: ReefTemplateId }
  | { type: 'restoreEpoch'; index: number }
  | { type: 'importSnapshot'; snapshot: WorldSnapshotV1 }
  | { type: 'startJump'; ticks: number }
  | { type: 'requestExportSnapshot'; requestId: number }
  | { type: 'requestExportWav'; requestId: number; durationSec: number };

export type WorkerInMessage =
  | {
      type: 'init';
      scenarioId: string;
    }
  | {
      type: 'tick';
      steps: number;
      selectedCreatureId: number | null;
      showTrails: boolean;
      observatoryOpen: boolean;
      forceObservatory: boolean;
      commands: SimCommand[];
    }
  | {
      type: 'recycle';
      buffers: FrameBuffers;
    };

export interface ExportWavPayload {
  events: AcousticClipEvent[];
  durationSec: number;
  fluidEnergy: number;
  ventIntensity: number;
  vents: HydrothermalVent[];
}

export type WorkerOutMessage =
  | {
      type: 'frame';
      frame: RenderFramePacket;
    }
  | {
      type: 'exportSnapshot';
      requestId: number;
      snapshot: WorldSnapshotV1;
    }
  | {
      type: 'exportWav';
      requestId: number;
      payload: ExportWavPayload;
    }
  | {
      type: 'error';
      message: string;
    };
