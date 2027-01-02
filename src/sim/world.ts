import {
  ArchetypeId,
  BRAIN_INPUTS,
  BRAIN_OUTPUTS,
  BodySegment,
  ChallengeStatus,
  Creature,
  CurrentJet,
  DetritusMote,
  EcologicalBulletin,
  EpochKeyframe,
  EpochSummary,
  FoodWebEdge,
  Genome,
  HydrothermalVent,
  PuzzleStatePacket,
  ReefTemplateId,
  ScenarioDefinition,
  ScenarioWorldBuilder,
  SimEvent,
  TRAIL_CAPACITY,
  TelemetryPoint,
  ToolId,
  VisualPulse,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  WorldConfig,
  WorldRecordEntry,
  WorldSnapshotV1,
} from './types';
import {
  AcousticEchoEmission,
  AcousticSenseOut,
  AcousticTelemetry,
  AcousticWave,
  acousticCodeToKind,
  acousticKindToCode,
  clearAcousticPool,
  createAcousticPool,
  deriveCallSignature,
  senseAcousticWaves,
  stepAcousticWave,
} from './acoustics';
import {
  DslSnapshot,
  computeDslSnapshot,
  computeDvmProfile,
  computeDvmTargetDepth,
  getPredatorSightMultiplier,
} from './dvm';
import { AcousticClipEvent } from '../audio/wavRecorder';
import {
  CreatureFluidEnv,
  FluidField,
  Vec2Out,
  computeOsmoticOptimal,
  computeOsmoticTolerance,
} from './fluid';
import { PRNG, clamp, wrapAngle } from './prng';
import { stepBrain } from './brain';
import {
  cloneGenome,
  createArchetypeGenome,
  crossoverGenome,
  decodeDNA,
  encodeDNA,
  geneticDistance,
  getBodyPlanKind,
  getTrophicGuild,
  mutateGenome,
} from './genome';
import { TaxonomyRegistry } from './taxonomy';
import { EcologyDetector } from './ecology';
import { evaluateChallenges } from './challenges';
import { stampReefTemplate } from './reefTemplates';
import {
  PuzzleDefinition,
  PuzzleRuntime,
  PuzzleSetupHelper,
  canUsePuzzleTool,
  consumePuzzleTool,
  createPuzzleRuntime,
  evaluatePuzzleStep,
  refundPuzzleTool,
} from './puzzles';

const GRID_COLS = 32;
const GRID_ROWS = 18;
const MAX_CREATURES_CAP = 320;
const FIXED_DT = 1 / 30; // Deterministic 30 Hz physics step (smooth, stable, fast-forward friendly)

export function createDefaultConfig(): WorldConfig {
  return {
    sunlight: 1.0,
    diurnalCycle: true,
    diurnalPeriod: 2400, // ~80s full day/night at 1x
    viscosity: 0.0028,
    vorticity: 1.35,
    mutationRate: 0.22,
    ventIntensity: 1.0,
    ambientTemp: 0.26,
    ambientSalinity: 0.5,
    haloclineStrength: 0,
    nutrientRegen: 1.0,
    carryingCapacity: 170,
    westSunlightMultiplier: 1.0,
    eastSunlightMultiplier: 1.0,
    currentProfile: 'gentle-gyre',
    dynamicReefs: true,
    reefGrowthRate: 1.0,
  };
}

/**
 * Master Pelagos Simulation Engine.
 * Couples incompressible Navier-Stokes fluid flow, chemical gradients, hydrothermal convection,
 * articulated biomechanical swimming, CTRNN neuro-controllers, trophic ecology, and Darwinian speciation.
 */
export class PelagosWorld {
  readonly fluid: FluidField;
  readonly taxonomy: TaxonomyRegistry;
  readonly ecology: EcologyDetector;

  config: WorldConfig;
  rng: PRNG;
  tick = 0;
  simTime = 0;
  maxGeneration = 1;
  scenarioId = 'tidepool-dawn';
  latestBulletin: EcologicalBulletin | null = null;

  creatures: Creature[] = [];
  detritus: DetritusMote[] = [];
  vents: HydrothermalVent[] = [];
  jets: CurrentJet[] = [];
  pulses: VisualPulse[] = [];
  acousticWaves: AcousticWave[] = createAcousticPool();
  telemetry: TelemetryPoint[] = [];
  epochHistory: EpochKeyframe[] = [];
  completedChallengeIds: Set<string> = new Set();
  totalReefEchoes = 0;

  activePuzzle: PuzzleDefinition | null = null;
  puzzleRuntime: PuzzleRuntime | null = null;
  puzzlePacket: PuzzleStatePacket | null = null;
  puzzleFeedStrokeBudget = 0;

  /** Per-frame events drained by the audio engine & UI. */
  pendingEvents: SimEvent[] = [];

  private nextCreatureId = 1;
  private nextVentId = 1;
  private nextJetId = 1;
  private acousticWriteIdx = 0;
  private acousticCallsInBucket = 0;
  private acousticEchoesInBucket = 0;
  private acousticBucketIdx = 0;
  private acousticBucketsFilled = 0;
  private acousticCallsBuckets = new Float32Array(60);
  private acousticEchoesBuckets = new Float32Array(60);
  private lastAcousticEventTick = -999;
  private lastEchoEventTick = -999;
  // Zero-GC circular ring buffer logging recent bioacoustic events for lossless WAV field recordings
  private readonly audioLogCap = 96;
  private audioLogTime = new Float32Array(96);
  private audioLogFreq = new Float32Array(96);
  private audioLogKind = new Uint8Array(96);
  private audioLogX = new Float32Array(96);
  private audioLogIntensity = new Float32Array(96);
  private audioLogHead = 0;
  private audioLogCount = 0;
  private lastEpochCaptureTick = -9999;
  private suppressEpochAutoCapture = false;
  private suppressPuzzlePacketBuild = false;
  private foodWebEdges = new Map<
    string,
    {
      sourceId: number;
      targetId: number;
      kind: 'predation' | 'mutualism';
      weight: number;
      lastTick: number;
    }
  >();

  // Zero-allocation spatial hash buffers
  private gridHead = new Int32Array(GRID_COLS * GRID_ROWS);
  private gridNext = new Int32Array(MAX_CREATURES_CAP);

  // Reusable scratch objects to keep GC silent inside hot loops
  private tmpVel: Vec2Out = { x: 0, y: 0 };
  private tmpRepulse: Vec2Out = { x: 0, y: 0 };
  private tmpAcoustic: AcousticSenseOut = {
    preyLeft: 0,
    preyRight: 0,
    threatLeft: 0,
    threatRight: 0,
    chorus: 0,
    echoAvoidX: 0,
    echoAvoidY: 0,
    heardEcho: false,
    heardChorus: false,
    heardThreatPing: false,
  };
  private readonly handleAcousticEcho = (echo: AcousticEchoEmission): void => {
    this.spawnAcousticEcho(echo);
  };
  private tmpEnv: CreatureFluidEnv = {
    vx: 0,
    vy: 0,
    curl: 0,
    nutrients: 0,
    pheromoneA: 0,
    pheromoneB: 0,
    temp: 0.26,
    salinity: 0.5,
    gradNx: 0,
    gradNy: 0,
    gradAx: 0,
    gradAy: 0,
  };

  constructor(seed = 20261230) {
    this.fluid = new FluidField();
    this.taxonomy = new TaxonomyRegistry();
    this.ecology = new EcologyDetector();
    this.config = createDefaultConfig();
    this.rng = new PRNG(seed);
  }

  get totalReefAccreted(): number {
    return this.fluid.accretedCells;
  }

  get totalReefEroded(): number {
    return this.fluid.erodedCells;
  }

  /** Effective daylight factor in [0.24, 1.0] when diurnal cycle is active. */
  getDiurnalLight(): number {
    if (!this.config.diurnalCycle) return 1.0;
    const phase = (this.tick / Math.max(200, this.config.diurnalPeriod)) * Math.PI * 2;
    return 0.62 + 0.38 * Math.cos(phase);
  }

  /** Named diurnal phase distinguishing ascending Dawn from descending Dusk. */
  getDiurnalPhaseLabel(): 'Day' | 'Dusk' | 'Night' | 'Dawn' {
    if (!this.config.diurnalCycle) return 'Day';
    const period = Math.max(200, this.config.diurnalPeriod);
    const phase = ((this.tick % period) / period) * Math.PI * 2;
    const light = 0.62 + 0.38 * Math.cos(phase);
    if (light >= 0.72) return 'Day';
    if (light < 0.42) return 'Night';
    return Math.sin(phase) >= 0 ? 'Dusk' : 'Dawn';
  }

  getSunlightAt(x: number): number {
    const half = x < WORLD_WIDTH * 0.5 ? this.config.westSunlightMultiplier : this.config.eastSunlightMultiplier;
    return Math.max(0, this.config.sunlight * half * this.getDiurnalLight());
  }

  /** Load a curated wet-lab scenario deterministically from scratch. */
  loadScenario(scenario: ScenarioDefinition, seedOverride?: number): void {
    const seed = seedOverride ?? scenario.seed;
    this.scenarioId = scenario.id;
    this.rng = new PRNG(seed);
    this.config = { ...createDefaultConfig(), ...scenario.config };
    this.fluid.reset(this.config.ambientTemp, this.config.ambientSalinity);
    this.taxonomy.reset();
    this.ecology.reset();
    this.latestBulletin = null;
    this.activePuzzle = null;
    this.puzzleRuntime = null;
    this.puzzlePacket = null;
    this.puzzleFeedStrokeBudget = 0;

    this.creatures = [];
    this.detritus = [];
    this.vents = [];
    this.jets = [];
    this.pulses = [];
    this.resetAcoustics();
    this.telemetry = [];
    this.epochHistory = [];
    this.completedChallengeIds.clear();
    this.foodWebEdges.clear();
    this.lastEpochCaptureTick = 0;
    this.pendingEvents = [];
    this.tick = 0;
    this.simTime = 0;
    this.maxGeneration = 1;
    this.nextCreatureId = 1;
    this.nextVentId = 1;
    this.nextJetId = 1;

    const archetypeSpecies = new Map<ArchetypeId, number>();

    const builder: ScenarioWorldBuilder = {
      addVent: (x, y, strength = 1.0, radius = 48) => {
        this.addVent(x, y, strength, radius);
      },
      addJet: (x, y, angle, strength = 1.0, radius = 56) => {
        this.addJet(x, y, angle, strength, radius);
      },
      drawRockLine: (x0, y0, x1, y1, radius) => {
        const dist = Math.hypot(x1 - x0, y1 - y0);
        const steps = Math.max(1, Math.ceil(dist / (radius * 0.45)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          this.fluid.setSolidDisk(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, true);
        }
      },
      drawRockDisk: (x, y, radius) => {
        this.fluid.setSolidDisk(x, y, radius, true);
      },
      seedNutrientBloom: (x, y, amount, radius) => {
        this.fluid.addNutrient(x, y, amount, radius);
        this.spawnDetritusCluster(x, y, 8, radius * 0.65, 162, 11);
      },
      spawnArchetype: (archetype, x, y, count, spread) => {
        for (let i = 0; i < count; i++) {
          let sx = x;
          let sy = y;
          for (let attempt = 0; attempt < 24; attempt++) {
            const ang = this.rng.range(0, Math.PI * 2);
            const r = Math.sqrt(this.rng.next()) * spread;
            const cx = clamp(x + Math.cos(ang) * r, 36, WORLD_WIDTH - 36);
            const cy = clamp(y + Math.sin(ang) * r, 36, WORLD_HEIGHT - 36);
            if (!this.fluid.isSolidWorld(cx, cy)) {
              sx = cx;
              sy = cy;
              break;
            }
          }
          if (this.fluid.isSolidWorld(sx, sy)) continue;

          const existingSpeciesId = archetypeSpecies.get(archetype);
          if (existingSpeciesId === undefined) {
            const g = createArchetypeGenome(archetype, this.rng);
            const clade = this.taxonomy.registerFounder(g, 0, 1, null);
            archetypeSpecies.set(archetype, clade.id);
            const c = this.createCreatureObject(g, sx, sy, clade.id, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.55, 0.85);
            this.creatures.push(c);
          } else {
            const clade = this.taxonomy.clades.get(existingSpeciesId)!;
            const variant = mutateGenome(clade.founderGenome, 0.08, this.rng);
            this.taxonomy.recordBirthInExisting(existingSpeciesId);
            const c = this.createCreatureObject(variant, sx, sy, existingSpeciesId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.55, 0.85);
            this.creatures.push(c);
          }
        }
      },
      spawnArmoredGrazers: (x, y, count, spread) => {
        let cladeId: number | null = null;
        let founderGenome = createArchetypeGenome('grazer', this.rng);
        founderGenome.spineArmor = this.rng.range(0.5, 0.72);
        founderGenome.trophic = this.rng.range(0.16, 0.34);
        founderGenome.hue = 44; // warm ochre-amber calcivore carapace
        founderGenome.bodyScale = 1.08;
        for (let i = 0; i < count; i++) {
          let sx = x;
          let sy = y;
          for (let attempt = 0; attempt < 24; attempt++) {
            const ang = this.rng.range(0, Math.PI * 2);
            const r = Math.sqrt(this.rng.next()) * spread;
            const cx = clamp(x + Math.cos(ang) * r, 36, WORLD_WIDTH - 36);
            const cy = clamp(y + Math.sin(ang) * r, 36, WORLD_HEIGHT - 36);
            if (!this.fluid.isSolidWorld(cx, cy)) {
              sx = cx;
              sy = cy;
              break;
            }
          }
          if (this.fluid.isSolidWorld(sx, sy)) continue;
          if (cladeId === null) {
            const clade = this.taxonomy.registerFounder(founderGenome, 0, 1, null);
            cladeId = clade.id;
            const c = this.createCreatureObject(founderGenome, sx, sy, cladeId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.58, 0.85);
            this.creatures.push(c);
          } else {
            const variant = mutateGenome(founderGenome, 0.06, this.rng);
            variant.spineArmor = clamp(variant.spineArmor, 0.44, 0.78);
            variant.trophic = clamp(variant.trophic, 0.12, 0.42);
            this.taxonomy.recordBirthInExisting(cladeId);
            const c = this.createCreatureObject(variant, sx, sy, cladeId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.58, 0.85);
            this.creatures.push(c);
          }
        }
      },
      spawnHalophiles: (x, y, count, spread) => {
        let cladeId: number | null = null;
        const founderGenome = createArchetypeGenome('thermophile', this.rng);
        founderGenome.membraneAlpha = this.rng.range(0.76, 0.85);
        founderGenome.spineArmor = this.rng.range(0.64, 0.86);
        founderGenome.preferredTemp = this.rng.range(0.45, 0.65);
        founderGenome.tempTolerance = 0.34;
        founderGenome.iridescence = this.rng.range(0.68, 0.92);
        founderGenome.trophic = this.rng.range(0.22, 0.44);
        founderGenome.hue = 286; // luminous abyssal amethyst-ochre halophile carapace
        for (let i = 0; i < count; i++) {
          let sx = x;
          let sy = y;
          for (let attempt = 0; attempt < 24; attempt++) {
            const ang = this.rng.range(0, Math.PI * 2);
            const r = Math.sqrt(this.rng.next()) * spread;
            const cx = clamp(x + Math.cos(ang) * r, 36, WORLD_WIDTH - 36);
            const cy = clamp(y + Math.sin(ang) * r, 36, WORLD_HEIGHT - 36);
            if (!this.fluid.isSolidWorld(cx, cy)) {
              sx = cx;
              sy = cy;
              break;
            }
          }
          if (this.fluid.isSolidWorld(sx, sy)) continue;
          if (cladeId === null) {
            const clade = this.taxonomy.registerFounder(founderGenome, 0, 1, null);
            cladeId = clade.id;
            const c = this.createCreatureObject(founderGenome, sx, sy, cladeId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.62, 0.88);
            this.creatures.push(c);
          } else {
            const variant = mutateGenome(founderGenome, 0.06, this.rng);
            variant.membraneAlpha = clamp(variant.membraneAlpha, 0.72, 0.85);
            variant.spineArmor = clamp(variant.spineArmor, 0.58, 0.9);
            variant.trophic = clamp(variant.trophic, 0.16, 0.48);
            this.taxonomy.recordBirthInExisting(cladeId);
            const c = this.createCreatureObject(variant, sx, sy, cladeId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.62, 0.88);
            this.creatures.push(c);
          }
        }
      },
      setSalinityStratification: (surfaceSal, deepSal, haloclineYNorm = 0.56) => {
        this.fluid.setSalinityStratification(surfaceSal, deepSal, haloclineYNorm);
      },
    };

    scenario.setup(builder);
    this.fluid.computeReefCoveragePct();

    // Pre-warm fluid, vents, jets & shoreline biofilm slightly so frame 1 already looks alive
    for (let w = 0; w < 18; w++) {
      this.stepVents(FIXED_DT);
      this.stepJets(FIXED_DT);
      const dLight = this.getDiurnalLight();
      this.fluid.step(
        FIXED_DT,
        this.config.viscosity,
        this.config.vorticity,
        this.config.ambientTemp,
        this.config.currentProfile,
        this.config.sunlight * this.config.westSunlightMultiplier * dLight,
        this.config.sunlight * this.config.eastSunlightMultiplier * dLight,
        this.config.nutrientRegen,
        this.simTime,
        this.config.ambientSalinity,
        this.config.haloclineStrength
      );
      this.simTime += FIXED_DT;
    }

    this.taxonomy.addNote(0, 1, 'milestone', `Experiment "${scenario.name}" initialized with ${this.creatures.length} organisms`);
    this.recordTelemetry();
    this.captureEpoch('Origin');
  }

  /** Fast O(clades) living species count with zero array allocations. */
  getLivingSpeciesCount(): number {
    let n = 0;
    for (const c of this.taxonomy.clades.values()) {
      if (c.livingCount > 0) n++;
    }
    return n;
  }

  /** Initialize a handcrafted hydrodynamic / evolutionary puzzle trial deterministically. */
  loadPuzzle(puzzle: PuzzleDefinition, runId = 1): void {
    this.scenarioId = puzzle.id;
    this.rng = new PRNG(puzzle.seed);
    this.config = { ...createDefaultConfig(), ...puzzle.config };
    this.fluid.reset(this.config.ambientTemp, this.config.ambientSalinity);
    this.taxonomy.reset();
    this.ecology.reset();
    this.latestBulletin = null;

    this.creatures = [];
    this.detritus = [];
    this.vents = [];
    this.jets = [];
    this.pulses = [];
    this.resetAcoustics();
    this.telemetry = [];
    this.epochHistory = [];
    this.completedChallengeIds.clear();
    this.foodWebEdges.clear();
    this.lastEpochCaptureTick = 0;
    this.pendingEvents = [];
    this.tick = 0;
    this.simTime = 0;
    this.maxGeneration = 1;
    this.nextCreatureId = 1;
    this.nextVentId = 1;
    this.nextJetId = 1;

    this.activePuzzle = puzzle;
    this.puzzleRuntime = createPuzzleRuntime(puzzle, runId);
    this.puzzleFeedStrokeBudget = 0;

    const archetypeSpecies = new Map<ArchetypeId, number>();

    const pickOpenPoint = (x: number, y: number, spread: number): { x: number; y: number } | null => {
      for (let attempt = 0; attempt < 28; attempt++) {
        const ang = this.rng.range(0, Math.PI * 2);
        const r = Math.sqrt(this.rng.next()) * spread;
        const cx = clamp(x + Math.cos(ang) * r, 36, WORLD_WIDTH - 36);
        const cy = clamp(y + Math.sin(ang) * r, 36, WORLD_HEIGHT - 36);
        if (!this.fluid.isSolidWorld(cx, cy)) return { x: cx, y: cy };
      }
      return this.fluid.isSolidWorld(x, y) ? null : { x, y };
    };

    const helper: PuzzleSetupHelper = {
      addVent: (x, y, strength = 1.0, radius = 48) => {
        this.addVent(x, y, strength, radius);
      },
      addJet: (x, y, angle, strength = 1.0, radius = 56) => {
        this.addJet(x, y, angle, strength, radius);
      },
      drawRockLine: (x0, y0, x1, y1, radius) => {
        const dist = Math.hypot(x1 - x0, y1 - y0);
        const steps = Math.max(1, Math.ceil(dist / (radius * 0.45)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          this.fluid.setSolidDisk(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, true);
        }
      },
      drawRockDisk: (x, y, radius) => {
        this.fluid.setSolidDisk(x, y, radius, true);
      },
      seedNutrientBloom: (x, y, amount, radius) => {
        this.fluid.addNutrient(x, y, amount, radius);
        this.spawnDetritusCluster(x, y, 6, radius * 0.6, 162, 11);
      },
      setUniformNutrients: (level) => {
        this.fluid.nutrients.fill(level);
      },
      setRegionNutrients: (xMin, xMax, level) => {
        for (let j = 0; j < this.fluid.rows; j++) {
          const rowOff = j * this.fluid.cols;
          for (let i = 0; i < this.fluid.cols; i++) {
            const wx = (i + 0.5) * this.fluid.cellW;
            if (wx >= xMin && wx <= xMax) {
              this.fluid.nutrients[rowOff + i] = level;
            }
          }
        }
      },
      setVerticalRegionNutrients: (yMin, yMax, level) => {
        for (let j = 0; j < this.fluid.rows; j++) {
          const wy = (j + 0.5) * this.fluid.cellH;
          if (wy < yMin || wy > yMax) continue;
          const rowOff = j * this.fluid.cols;
          for (let i = 0; i < this.fluid.cols; i++) {
            this.fluid.nutrients[rowOff + i] = level;
          }
        }
      },
      setSalinityStratification: (surfaceSal, deepSal, haloclineYNorm = 0.56) => {
        this.fluid.setSalinityStratification(surfaceSal, deepSal, haloclineYNorm);
      },
      spawnArchetype: (archetype, x, y, count, spread) => {
        for (let i = 0; i < count; i++) {
          const pt = pickOpenPoint(x, y, spread);
          if (!pt) continue;
          const existingId = archetypeSpecies.get(archetype);
          if (existingId === undefined) {
            const g = createArchetypeGenome(archetype, this.rng);
            const clade = this.taxonomy.registerFounder(g, 0, 1, null);
            archetypeSpecies.set(archetype, clade.id);
            const c = this.createCreatureObject(g, pt.x, pt.y, clade.id, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.58, 0.85);
            this.creatures.push(c);
          } else {
            const clade = this.taxonomy.clades.get(existingId)!;
            const variant = mutateGenome(clade.founderGenome, 0.06, this.rng);
            this.taxonomy.recordBirthInExisting(existingId);
            const c = this.createCreatureObject(variant, pt.x, pt.y, existingId, null, 1);
            c.energy = c.maxEnergy * this.rng.range(0.58, 0.85);
            this.creatures.push(c);
          }
        }
      },
      spawnWoundedPredators: (x, y, count, spread) => {
        const gBase = createArchetypeGenome('predator', this.rng);
        gBase.bodyScale = 1.42;
        gBase.trophic = 0.86;
        const clade = this.taxonomy.registerFounder(gBase, 0, 1, null);
        for (let i = 0; i < count; i++) {
          const pt = pickOpenPoint(x, y, spread);
          if (!pt) continue;
          if (i > 0) this.taxonomy.recordBirthInExisting(clade.id);
          const g = i === 0 ? gBase : mutateGenome(gBase, 0.04, this.rng);
          const c = this.createCreatureObject(g, pt.x, pt.y, clade.id, null, 1);
          c.health = c.maxHealth * 0.44;
          c.energy = c.maxEnergy * 0.74;
          c.mateCooldown = 40;
          this.creatures.push(c);
        }
      },
      spawnColdThermophiles: (x, y, count, spread) => {
        const gBase = createArchetypeGenome('thermophile', this.rng);
        gBase.preferredTemp = 0.62;
        gBase.tempTolerance = 0.17;
        const clade = this.taxonomy.registerFounder(gBase, 0, 1, null);
        for (let i = 0; i < count; i++) {
          const pt = pickOpenPoint(x, y, spread);
          if (!pt) continue;
          if (i > 0) this.taxonomy.recordBirthInExisting(clade.id);
          const g = i === 0 ? gBase : mutateGenome(gBase, 0.05, this.rng);
          g.preferredTemp = 0.62;
          g.tempTolerance = 0.17;
          const c = this.createCreatureObject(g, pt.x, pt.y, clade.id, null, 1);
          c.energy = c.maxEnergy * 0.65;
          c.health = c.maxHealth * 0.8;
          this.creatures.push(c);
        }
      },
      spawnSingleCladeFounders: (archetype, x, y, count, spread) => {
        const gBase = createArchetypeGenome(archetype, this.rng);
        const clade = this.taxonomy.registerFounder(gBase, 0, 1, null);
        for (let i = 0; i < count; i++) {
          const pt = pickOpenPoint(x, y, spread);
          if (!pt) continue;
          if (i > 0) this.taxonomy.recordBirthInExisting(clade.id);
          const g = i === 0 ? gBase : mutateGenome(gBase, 0.03, this.rng);
          const c = this.createCreatureObject(g, pt.x, pt.y, clade.id, null, 1);
          c.energy = c.maxEnergy * this.rng.range(0.62, 0.88);
          this.creatures.push(c);
        }
      },
    };

    puzzle.setup(helper);
    this.fluid.computeReefCoveragePct();

    // Pre-warm fluid vents/jets lightly so frame 0 renders crisp flows while keeping tick === 0
    for (let w = 0; w < 10; w++) {
      this.stepVents(FIXED_DT);
      this.stepJets(FIXED_DT);
      this.fluid.step(
        FIXED_DT,
        this.config.viscosity,
        this.config.vorticity,
        this.config.ambientTemp,
        this.config.currentProfile,
        this.config.sunlight * this.config.westSunlightMultiplier,
        this.config.sunlight * this.config.eastSunlightMultiplier,
        this.config.nutrientRegen,
        this.simTime,
        this.config.ambientSalinity,
        this.config.haloclineStrength
      );
      this.simTime += FIXED_DT;
    }

    this.taxonomy.addNote(0, 1, 'milestone', `Trial "${puzzle.title}" initialized`);
    this.recordTelemetry();
    this.captureEpoch('Origin');
    this.refreshPuzzlePacket();
  }

  /** Check whether a wet-lab tool can currently be used (always true in Sandbox mode). */
  canUseTool(tool: ToolId): { ok: boolean; reason?: string } {
    if (!this.activePuzzle || !this.puzzleRuntime) return { ok: true };
    return canUsePuzzleTool(this.activePuzzle, this.puzzleRuntime, tool);
  }

  recordPuzzleToolUse(tool: ToolId, countAction = true): void {
    if (!this.activePuzzle || !this.puzzleRuntime) return;
    consumePuzzleTool(this.activePuzzle, this.puzzleRuntime, tool, countAction);
    this.refreshPuzzlePacket();
  }

  refundPuzzleToolUse(tool: ToolId): void {
    if (!this.activePuzzle || !this.puzzleRuntime) return;
    refundPuzzleTool(this.activePuzzle, this.puzzleRuntime, tool);
    this.refreshPuzzlePacket();
  }

  recordPuzzleSonarPing(): void {
    if (!this.activePuzzle || !this.puzzleRuntime) return;
    if (this.puzzleRuntime.status === 'playing') {
      this.puzzleRuntime.actionsUsed++;
      this.refreshPuzzlePacket();
    }
  }

  refreshPuzzlePacket(): void {
    if (!this.activePuzzle || !this.puzzleRuntime) {
      this.puzzlePacket = null;
      return;
    }
    const res = evaluatePuzzleStep(this, this.activePuzzle, this.puzzleRuntime, false, true);
    this.puzzlePacket = res.packet;
  }

  /** Apply a deterministic hydrodynamic reef blueprint onto the live tank. */
  applyReefTemplate(templateId: ReefTemplateId): { label: string; relocatedCount: number } {
    const res = stampReefTemplate(this.fluid, this.creatures, templateId);
    const noteText =
      templateId === 'clear-reefs'
        ? 'Dissolved all basalt reef barriers to open ocean'
        : `Stamped ${res.label} reef blueprint` +
          (res.relocatedCount > 0 ? ` (${res.relocatedCount} organisms shifted clear)` : '');
    this.taxonomy.addNote(this.tick, this.maxGeneration, 'intervention', noteText);
    return res;
  }

  /** Evaluate live wet-lab evolutionary challenges for the current experiment run. */
  getChallenges(): ChallengeStatus[] {
    return evaluateChallenges({
      tick: this.tick,
      config: this.config,
      creatures: this.creatures,
      telemetry: this.telemetry,
      taxonomy: this.taxonomy,
      completedIds: this.completedChallengeIds,
    });
  }

  /** Return top active cross-species predation & mutualism links for the Food-Web readout. */
  getFoodWebEdges(limit = 8): FoodWebEdge[] {
    const edges: FoodWebEdge[] = [];
    for (const rec of this.foodWebEdges.values()) {
      const src = this.taxonomy.clades.get(rec.sourceId);
      const tgt = this.taxonomy.clades.get(rec.targetId);
      if (!src || !tgt) continue;
      edges.push({
        sourceSpeciesId: rec.sourceId,
        targetSpeciesId: rec.targetId,
        sourceName: src.name,
        targetName: tgt.name,
        sourceHue: src.hue,
        targetHue: tgt.hue,
        kind: rec.kind,
        weight: rec.weight,
        lastTick: rec.lastTick,
      });
    }
    edges.sort((a, b) => b.weight - a.weight);
    return edges.slice(0, limit);
  }

  private recordFoodWebEdge(
    sourceId: number,
    targetId: number,
    kind: 'predation' | 'mutualism',
    delta: number
  ): void {
    if (sourceId === targetId) return;
    const key = `${kind[0]}:${sourceId}:${targetId}`;
    const existing = this.foodWebEdges.get(key);
    if (existing) {
      existing.weight = Math.min(40, existing.weight + delta);
      existing.lastTick = this.tick;
    } else {
      this.foodWebEdges.set(key, {
        sourceId,
        targetId,
        kind,
        weight: delta,
        lastTick: this.tick,
      });
    }
  }

  /** Capture a lightweight Biosphere Time Machine keyframe snapshot. */
  captureEpoch(label?: string): EpochKeyframe {
    const latest = this.telemetry.length > 0 ? this.telemetry[this.telemetry.length - 1] : null;
    const living = this.taxonomy.getLivingClades();
    const top = living[0];
    const kf: EpochKeyframe = {
      index: this.epochHistory.length,
      tick: this.tick,
      generation: this.maxGeneration,
      totalPop: this.creatures.length,
      speciesCount: latest ? latest.speciesCount : living.length,
      phototrophs: latest?.phototrophs ?? 0,
      omnivores: latest?.omnivores ?? 0,
      predators: latest?.predators ?? 0,
      topSpeciesName: top?.name ?? 'Barren',
      topSpeciesHue: top?.hue ?? 180,
      label: label ?? `Gen ${this.maxGeneration}`,
      snapshot: this.exportSnapshot(),
    };
    this.epochHistory.push(kf);
    // Keep Epoch 0 (Origin) intact and slide intermediate history once above 24 keyframes
    if (this.epochHistory.length > 24) {
      this.epochHistory.splice(1, 1);
      for (let i = 0; i < this.epochHistory.length; i++) {
        this.epochHistory[i].index = i;
      }
    }
    this.lastEpochCaptureTick = this.tick;
    return kf;
  }

  /** Lightweight Time Machine metadata list (omitting heavy snapshot strings). */
  getEpochSummaries(): EpochSummary[] {
    return this.epochHistory.map((kf, idx) => ({
      index: idx,
      tick: kf.tick,
      generation: kf.generation,
      totalPop: kf.totalPop,
      speciesCount: kf.speciesCount,
      phototrophs: kf.phototrophs,
      omnivores: kf.omnivores,
      predators: kf.predators,
      topSpeciesName: kf.topSpeciesName,
      topSpeciesHue: kf.topSpeciesHue,
      label: kf.label,
    }));
  }

  /** Branch an alternate evolutionary timeline starting from a captured historical epoch. */
  restoreEpoch(index: number): boolean {
    if (index < 0 || index >= this.epochHistory.length) return false;
    const kf = this.epochHistory[index];
    this.epochHistory = this.epochHistory.slice(0, index + 1);
    this.importSnapshot(kf.snapshot, true);
    this.lastEpochCaptureTick = this.tick;
    this.taxonomy.addNote(
      this.tick,
      this.maxGeneration,
      'intervention',
      `Branched alternate timeline from ${kf.label} (tick ${kf.tick})`
    );
    return true;
  }

  /** Advance many ticks quickly (used by +500 ticks fast-jump), batching epoch captures. */
  stepMany(count: number, dt = FIXED_DT): void {
    const prevSuppress = this.suppressEpochAutoCapture;
    const prevSuppressPacket = this.suppressPuzzlePacketBuild;
    const wasPlaying = this.puzzleRuntime?.status === 'playing';
    let transitioned = false;
    this.suppressEpochAutoCapture = true;
    this.suppressPuzzlePacketBuild = count > 1;
    try {
      for (let i = 0; i < count; i++) {
        this.step(dt);
        if (wasPlaying && this.puzzleRuntime && this.puzzleRuntime.status !== 'playing') {
          transitioned = true;
          break;
        }
        if (i > 0 && i % 250 === 0) {
          this.captureEpoch();
        }
      }
    } finally {
      this.suppressEpochAutoCapture = prevSuppress;
      this.suppressPuzzlePacketBuild = prevSuppressPacket;
    }
    if (this.activePuzzle && this.puzzleRuntime && !transitioned && count > 1) {
      this.refreshPuzzlePacket();
    }
    if (this.tick - this.lastEpochCaptureTick >= 90) {
      this.captureEpoch();
    }
  }

  addJet(x: number, y: number, angle: number, strength = 1.0, radius = 56): CurrentJet {
    const cx = clamp(x, 36, WORLD_WIDTH - 36);
    const cy = clamp(y, 36, WORLD_HEIGHT - 36);
    this.fluid.setSolidDisk(cx, cy, 16, false);
    const jet: CurrentJet = {
      id: this.nextJetId++,
      x: cx,
      y: cy,
      angle,
      strength: clamp(strength, 0.35, 2.2),
      radius: clamp(radius, 34, 96),
    };
    this.jets.push(jet);
    return jet;
  }

  removeJetNear(x: number, y: number, maxDist = 40): boolean {
    let bestIdx = -1;
    let bestD = maxDist;
    for (let i = 0; i < this.jets.length; i++) {
      const d = Math.hypot(this.jets[i].x - x, this.jets[i].y - y);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      this.jets.splice(bestIdx, 1);
      return true;
    }
    return false;
  }

  /** Spawn visible drifting organic detritus / phytoplankton particles advected by fluid currents. */
  spawnDetritusCluster(
    x: number,
    y: number,
    count: number,
    spread: number,
    hue: number,
    energyEach = 10
  ): void {
    const cap = 340;
    for (let i = 0; i < count; i++) {
      if (this.detritus.length >= cap) {
        this.detritus.shift();
      }
      const ang = this.rng.range(0, Math.PI * 2);
      const r = Math.sqrt(this.rng.next()) * spread;
      const dx = clamp(x + Math.cos(ang) * r, 24, WORLD_WIDTH - 24);
      const dy = clamp(y + Math.sin(ang) * r, 24, WORLD_HEIGHT - 24);
      if (this.fluid.isSolidWorld(dx, dy)) continue;
      this.detritus.push({
        x: dx,
        y: dy,
        vx: this.rng.gaussian(0, 8),
        vy: this.rng.gaussian(0, 8),
        energy: energyEach * this.rng.range(0.75, 1.3),
        radius: this.rng.range(1.7, 3.2),
        hue: (hue + this.rng.gaussian(0, 14) + 360) % 360,
        age: 0,
        maxAge: this.rng.range(24, 52),
      });
    }
  }

  /** Compute living World Records hall of fame so users can jump straight to standout evolved specimens. */
  getWorldRecords(): WorldRecordEntry[] {
    if (this.creatures.length === 0) return [];
    let fastest = this.creatures[0];
    let largest = this.creatures[0];
    let oldest = this.creatures[0];
    let prolific = this.creatures[0];
    let hunter = this.creatures[0];

    let maxSpd = -1;
    for (const c of this.creatures) {
      const spd = Math.hypot(c.vx, c.vy);
      if (spd > maxSpd) {
        maxSpd = spd;
        fastest = c;
      }
      if (c.genome.bodyScale * (0.7 + c.genome.segmentCount * 0.14) >
          largest.genome.bodyScale * (0.7 + largest.genome.segmentCount * 0.14)) {
        largest = c;
      }
      if (c.age > oldest.age) oldest = c;
      if (c.offspringCount > prolific.offspringCount) prolific = c;
      if (c.kills > hunter.kills) hunter = c;
    }

    const records: WorldRecordEntry[] = [
      {
        category: 'Fastest swimmer',
        valueLabel: `${Math.round(maxSpd)} μm/s`,
        speciesName: this.taxonomy.getSpeciesName(fastest.speciesId),
        creatureId: fastest.id,
        hue: fastest.genome.hue,
      },
      {
        category: 'Largest specimen',
        valueLabel: `${largest.genome.bodyScale.toFixed(2)}× (${largest.genome.segmentCount} seg)`,
        speciesName: this.taxonomy.getSpeciesName(largest.speciesId),
        creatureId: largest.id,
        hue: largest.genome.hue,
      },
      {
        category: 'Oldest elder',
        valueLabel: `${Math.round(oldest.age)}s (Gen ${oldest.generation})`,
        speciesName: this.taxonomy.getSpeciesName(oldest.speciesId),
        creatureId: oldest.id,
        hue: oldest.genome.hue,
      },
      {
        category: 'Most prolific',
        valueLabel: `${prolific.offspringCount} offspring`,
        speciesName: this.taxonomy.getSpeciesName(prolific.speciesId),
        creatureId: prolific.id,
        hue: prolific.genome.hue,
      },
    ];

    if (hunter.kills > 0) {
      records.push({
        category: 'Apex hunter',
        valueLabel: `${hunter.kills} prey taken`,
        speciesName: this.taxonomy.getSpeciesName(hunter.speciesId),
        creatureId: hunter.id,
        hue: hunter.genome.hue,
      });
    }
    return records;
  }

  /** Serialize the complete evolved biosphere (reefs, vents, jets, config, and all evolved organisms). */
  exportSnapshot(): WorldSnapshotV1 {
    const bytes = new Uint8Array(this.fluid.size);
    for (let i = 0; i < this.fluid.size; i++) {
      bytes[i] = Math.round(clamp(this.fluid.solidDensity[i], 0, 1) * 255);
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const solidDensityB64 = btoa(bin);

    let salBin = '';
    for (let i = 0; i < this.fluid.size; i++) {
      salBin += String.fromCharCode(Math.round(clamp(this.fluid.salinity[i], 0, 1) * 255));
    }
    const salinityB64 = btoa(salBin);

    return {
      version: 1,
      savedAt: Date.now(),
      scenarioId: this.scenarioId,
      tick: this.tick,
      simTime: this.simTime,
      maxGeneration: this.maxGeneration,
      config: { ...this.config },
      vents: this.vents.map((v) => ({ ...v })),
      jets: this.jets.map((j) => ({ ...j })),
      solidDensityB64,
      salinityB64,
      creatures: this.creatures.map((c) => ({
        x: Math.round(c.x * 10) / 10,
        y: Math.round(c.y * 10) / 10,
        vx: Math.round(c.vx * 10) / 10,
        vy: Math.round(c.vy * 10) / 10,
        angle: Math.round(c.angle * 1000) / 1000,
        generation: c.generation,
        age: Math.round(c.age * 10) / 10,
        energy: Math.round(c.energy * 10) / 10,
        health: Math.round(c.health * 10) / 10,
        speciesName: this.taxonomy.getSpeciesName(c.speciesId),
        dnaCode: encodeDNA(c.genome),
      })),
    };
  }

  /** Restore a previously saved biosphere snapshot completely. */
  importSnapshot(snap: WorldSnapshotV1, preserveEpochHistory = false): void {
    if (!snap || snap.version !== 1 || !Array.isArray(snap.creatures)) {
      throw new Error('Invalid Pelagos biosphere snapshot');
    }
    this.scenarioId = snap.scenarioId ?? 'tidepool-dawn';
    this.config = { ...createDefaultConfig(), ...snap.config };
    this.fluid.reset(this.config.ambientTemp, this.config.ambientSalinity);
    this.taxonomy.reset();
    this.ecology.reset();
    this.latestBulletin = null;
    this.activePuzzle = null;
    this.puzzleRuntime = null;
    this.puzzlePacket = null;
    this.puzzleFeedStrokeBudget = 0;

    this.creatures = [];
    this.detritus = [];
    this.pulses = [];
    this.resetAcoustics();
    this.telemetry = [];
    this.foodWebEdges.clear();
    if (!preserveEpochHistory) {
      this.epochHistory = [];
      this.completedChallengeIds.clear();
      this.lastEpochCaptureTick = Math.max(0, Math.round(snap.tick || 0));
    }
    this.pendingEvents = [];
    this.tick = Math.max(0, Math.round(snap.tick || 0));
    this.simTime = Number(snap.simTime || 0);
    this.maxGeneration = Math.max(1, Math.round(snap.maxGeneration || 1));
    this.nextCreatureId = 1;
    this.nextVentId = 1;
    this.nextJetId = 1;

    // Restore basalt reef density & solid boundary mask
    if (snap.solidDensityB64) {
      const bin = atob(snap.solidDensityB64);
      const len = Math.min(bin.length, this.fluid.size);
      for (let i = 0; i < len; i++) {
        const d = bin.charCodeAt(i) / 255;
        this.fluid.solidDensity[i] = d;
        this.fluid.solid[i] = d >= 0.5 ? 1 : 0;
      }
    }
    if (snap.salinityB64) {
      const sBin = atob(snap.salinityB64);
      const sLen = Math.min(sBin.length, this.fluid.size);
      for (let i = 0; i < sLen; i++) {
        const s = clamp(sBin.charCodeAt(i) / 255, 0.05, 0.98);
        this.fluid.salinity[i] = s;
      }
    }
    this.fluid.updateSalinityStats();
    this.fluid.computeReefCoveragePct();

    this.vents = (snap.vents ?? []).map((v) => ({
      ...v,
      id: this.nextVentId++,
    }));
    this.jets = (snap.jets ?? []).map((j) => ({
      ...j,
      id: this.nextJetId++,
    }));

    const speciesByName = new Map<string, number>();
    for (const rec of snap.creatures.slice(0, MAX_CREATURES_CAP)) {
      const genome = decodeDNA(rec.dnaCode);
      let speciesId = speciesByName.get(rec.speciesName);
      if (speciesId === undefined) {
        const clade = this.taxonomy.registerFounder(genome, this.tick, rec.generation, null);
        if (rec.speciesName) clade.name = rec.speciesName;
        speciesId = clade.id;
        speciesByName.set(rec.speciesName, speciesId);
      } else {
        this.taxonomy.recordBirthInExisting(speciesId);
      }
      const c = this.createCreatureObject(genome, rec.x, rec.y, speciesId, null, rec.generation);
      c.vx = rec.vx;
      c.vy = rec.vy;
      c.angle = rec.angle;
      c.age = rec.age;
      c.energy = clamp(rec.energy, 10, c.maxEnergy);
      c.health = clamp(rec.health, 5, c.maxHealth);
      this.updateSegments(c);
      this.creatures.push(c);
    }

    this.taxonomy.addNote(
      this.tick,
      this.maxGeneration,
      'milestone',
      `Restored saved biosphere (${this.creatures.length} organisms, Gen ${this.maxGeneration})`
    );
    this.recordTelemetry();
    if (!preserveEpochHistory) {
      this.captureEpoch('Restored');
    }
  }

  addVent(x: number, y: number, strength = 1.0, radius = 48): HydrothermalVent | null {
    const cx = clamp(x, 36, WORLD_WIDTH - 36);
    const cy = clamp(y, 36, WORLD_HEIGHT - 36);
    // Clear small pocket if placed on rock edge
    this.fluid.setSolidDisk(cx, cy, 18, false);
    const vent: HydrothermalVent = {
      id: this.nextVentId++,
      x: cx,
      y: cy,
      strength: clamp(strength, 0.3, 2.2),
      radius: clamp(radius, 28, 95),
      temperature: 0.96,
    };
    this.vents.push(vent);
    return vent;
  }

  removeVentNear(x: number, y: number, maxDist = 42): boolean {
    let bestIdx = -1;
    let bestD = maxDist;
    for (let i = 0; i < this.vents.length; i++) {
      const d = Math.hypot(this.vents[i].x - x, this.vents[i].y - y);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      this.vents.splice(bestIdx, 1);
      return true;
    }
    return false;
  }

  /** Spawn an arbitrary genome (e.g. from Specimen Jar, Splicer, or Spawn tool). */
  spawnGenome(genome: Genome, x: number, y: number, noteLabel?: string): Creature | null {
    if (this.creatures.length >= MAX_CREATURES_CAP) return null;
    const cx = clamp(x, 30, WORLD_WIDTH - 30);
    const cy = clamp(y, 30, WORLD_HEIGHT - 30);
    if (this.fluid.isSolidWorld(cx, cy)) return null;

    // Match to an existing living species if genetically close, otherwise found a new clade
    let matchedId: number | null = null;
    let bestDist = this.taxonomy.speciationThreshold;
    for (const clade of this.taxonomy.getLivingClades()) {
      const d = geneticDistance(genome, clade.founderGenome);
      if (d < bestDist) {
        bestDist = d;
        matchedId = clade.id;
      }
    }

    let speciesId: number;
    if (matchedId !== null) {
      speciesId = matchedId;
      this.taxonomy.recordBirthInExisting(speciesId);
    } else {
      const clade = this.taxonomy.registerFounder(genome, this.tick, this.maxGeneration, null);
      speciesId = clade.id;
    }

    const creature = this.createCreatureObject(cloneGenome(genome), cx, cy, speciesId, null, this.maxGeneration);
    creature.energy = creature.maxEnergy * 0.78;
    this.creatures.push(creature);
    this.pushPulse(cx, cy, 42, genome.hue, 'birth');
    this.pendingEvents.push({ type: 'birth', x: cx, y: cy, hue: genome.hue, intensity: 0.7 });
    if (noteLabel) {
      this.taxonomy.addNote(
        this.tick,
        this.maxGeneration,
        'intervention',
        `Introduced ${noteLabel} (${this.taxonomy.getSpeciesName(speciesId)})`,
        speciesId
      );
    }
    return creature;
  }

  /** Trigger a localized mutagenic radiation burst affecting organisms in radius. */
  applyMutagenPulse(x: number, y: number, radius = 125): number {
    let mutatedCount = 0;
    for (const c of this.creatures) {
      const d = Math.hypot(c.x - x, c.y - y);
      if (d <= radius) {
        const strength = (1 - d / radius) * 0.85 + 0.2;
        c.genome = mutateGenome(c.genome, clamp(strength * 0.75, 0.25, 0.9), this.rng);
        c.brainState = new Float32Array(c.genome.brain.hiddenCount);
        c.segments = this.buildSegments(c.x, c.y, c.angle, c.genome);
        c.mutagenGlow = 1.0;
        mutatedCount++;

        // Re-evaluate taxonomy if radiation caused dramatic speciation shift
        const clade = this.taxonomy.clades.get(c.speciesId);
        if (clade && geneticDistance(c.genome, clade.founderGenome) > this.taxonomy.speciationThreshold * 1.15) {
          this.taxonomy.recordDeath(c.speciesId, this.tick, c.generation);
          const nextClade = this.taxonomy.registerFounder(c.genome, this.tick, c.generation, c.speciesId);
          c.speciesId = nextClade.id;
        }
      }
    }
    this.pushPulse(x, y, radius, 285, 'mutagen');
    this.pendingEvents.push({ type: 'mutagen', x, y, hue: 285, intensity: clamp(0.4 + mutatedCount * 0.1, 0.4, 1) });
    if (mutatedCount > 0) {
      this.taxonomy.addNote(
        this.tick,
        this.maxGeneration,
        'intervention',
        `Mutagen pulse altered ${mutatedCount} organism${mutatedCount === 1 ? '' : 's'}`
      );
    }
    return mutatedCount;
  }

  /** Directly clone an inspected creature nearby with subtle natural variation. */
  cloneCreature(id: number): Creature | null {
    const src = this.getCreatureById(id);
    if (!src || this.creatures.length >= MAX_CREATURES_CAP) return null;
    const ang = this.rng.range(0, Math.PI * 2);
    const nx = clamp(src.x + Math.cos(ang) * 28, 30, WORLD_WIDTH - 30);
    const ny = clamp(src.y + Math.sin(ang) * 28, 30, WORLD_HEIGHT - 30);
    if (this.fluid.isSolidWorld(nx, ny)) return null;
    this.taxonomy.recordBirthInExisting(src.speciesId);
    const copy = this.createCreatureObject(
      cloneGenome(src.genome),
      nx,
      ny,
      src.speciesId,
      src.id,
      src.generation
    );
    copy.energy = copy.maxEnergy * 0.72;
    this.creatures.push(copy);
    this.pushPulse(nx, ny, 34, copy.genome.hue, 'birth');
    return copy;
  }

  /** Directly mutate a single inspected organism. */
  mutateCreatureById(id: number): boolean {
    const c = this.getCreatureById(id);
    if (!c) return false;
    c.genome = mutateGenome(c.genome, 0.55, this.rng);
    c.brainState = new Float32Array(c.genome.brain.hiddenCount);
    c.segments = this.buildSegments(c.x, c.y, c.angle, c.genome);
    c.mutagenGlow = 1.0;
    this.pushPulse(c.x, c.y, 44, 285, 'mutagen');
    return true;
  }

  getCreatureById(id: number): Creature | null {
    for (let i = 0; i < this.creatures.length; i++) {
      if (this.creatures[i].id === id) return this.creatures[i];
    }
    return null;
  }

  findCreatureAt(wx: number, wy: number, maxRadius = 32): Creature | null {
    let best: Creature | null = null;
    let bestD = maxRadius;
    for (let i = 0; i < this.creatures.length; i++) {
      const c = this.creatures[i];
      const hitPad = 10 * c.genome.bodyScale;
      const d = Math.hypot(c.x - wx, c.y - wy) - hitPad;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  drainEvents(): SimEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const copy = this.pendingEvents.slice();
    this.pendingEvents.length = 0;
    return copy;
  }

  /** Advance the entire coupled fluid + biological + evolutionary world by one fixed tick. */
  step(dt = FIXED_DT): void {
    this.tick++;
    this.simTime += dt;

    // 1. Hydrothermal vent plumes & persistent current jets
    this.stepVents(dt);
    this.stepJets(dt);

    // 2. Navier-Stokes fluid + thermohaline & chemical advection-diffusion
    const dLight = this.getDiurnalLight();
    this.fluid.step(
      dt,
      this.config.viscosity,
      this.config.vorticity,
      this.config.ambientTemp,
      this.config.currentProfile,
      this.config.sunlight * this.config.westSunlightMultiplier * dLight,
      this.config.sunlight * this.config.eastSunlightMultiplier * dLight,
      this.config.nutrientRegen,
      this.simTime,
      this.config.ambientSalinity,
      this.config.haloclineStrength
    );

    // 2b. Advect physical drifting organic detritus / phytoplankton motes
    this.stepDetritus(dt);

    // 2c. Propagate bioacoustic wavefronts & compute basalt reef sonar echoes
    this.stepAcoustics(dt);

    // 2d. Living biogeomorphology: sunlit calcareous coral accretion (every 10 ticks, zero-GC)
    if (this.config.dynamicReefs && this.tick % 10 === 0) {
      const sunW = this.config.sunlight * this.config.westSunlightMultiplier * dLight;
      const sunE = this.config.sunlight * this.config.eastSunlightMultiplier * dLight;
      const geo = this.fluid.stepBiogeomorphology(dt * 10, this.config.reefGrowthRate, sunW, sunE);
      if (geo.accreted > 0) {
        this.pushPulse(geo.lastAccreteX, geo.lastAccreteY, 34, 42, 'calcify');
        for (let ci = 0; ci < this.creatures.length; ci++) {
          const cr = this.creatures[ci];
          if (this.fluid.isSolidWorld(cr.x, cr.y)) {
            this.nudgeCreatureOutOfSolid(cr);
          }
        }
      }
    }

    // 3. Rebuild spatial hash grid for fast perception, predation, and mating
    this.rebuildSpatialGrid();

    // 4. Step every organism: senses -> CTRNN brain -> swimming & fluid reaction -> ecology
    const newborns: Creature[] = [];
    const deadIndices: number[] = [];
    const popRatio = this.creatures.length / Math.max(40, this.config.carryingCapacity);
    // Smooth logistic density regulation keeping populations visually breathable around carryingCapacity
    const crowding = popRatio > 0.65 ? Math.pow((popRatio - 0.65) * 2.1, 1.85) : 0;

    for (let idx = 0; idx < this.creatures.length; idx++) {
      const c = this.creatures[idx];
      if (c.health <= 0) {
        deadIndices.push(idx);
        continue;
      }

      this.stepCreature(c, idx, dt, crowding, newborns);

      if (c.health <= 0 || c.energy <= 0 || c.age >= c.lifespan) {
        deadIndices.push(idx);
      }
    }

    // 5. Process deaths & nutrient recycling (reverse order so splice/swap stays safe)
    for (let i = deadIndices.length - 1; i >= 0; i--) {
      const dIdx = deadIndices[i];
      const dead = this.creatures[dIdx];
      // Decompose biomass into dissolved fluid nutrients AND visible drifting organic detritus flakes!
      const biomass = clamp(0.45 + dead.genome.bodyScale * 0.35 + Math.max(0, dead.energy) * 0.004, 0.4, 1.45);
      this.fluid.addNutrient(dead.x, dead.y, biomass, 28 + dead.genome.bodyScale * 14);
      this.spawnDetritusCluster(
        dead.x,
        dead.y,
        clamp(Math.round(3 + dead.genome.bodyScale * 2.5), 3, 7),
        18 + dead.genome.bodyScale * 10,
        dead.genome.hue,
        12 + dead.genome.bodyScale * 4
      );
      this.pushPulse(dead.x, dead.y, 24, dead.genome.hue, 'death');

      const wentExtinct = this.taxonomy.recordDeath(dead.speciesId, this.tick, this.maxGeneration);
      if (wentExtinct) {
        this.pendingEvents.push({
          type: 'extinction',
          x: dead.x,
          y: dead.y,
          hue: dead.genome.hue,
          intensity: 0.7,
        });
      }

      // Swap-remove for O(1) deletion
      const last = this.creatures.length - 1;
      if (dIdx !== last) {
        this.creatures[dIdx] = this.creatures[last];
      }
      this.creatures.pop();
    }

    // 6. Add newborns spawned this tick
    for (let i = 0; i < newborns.length; i++) {
      if (this.creatures.length < MAX_CREATURES_CAP) {
        this.creatures.push(newborns[i]);
      }
    }

    // 7. Gentle spontaneous spore rescue if ecosystem collapses near zero while resources exist (Sandbox only)
    if (!this.activePuzzle && this.creatures.length < 5 && this.tick % 90 === 0 && (this.config.sunlight > 0.1 || this.vents.length > 0)) {
      this.seedPioneerSpore();
    }

    // 8. Decay transient visual pulses
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i];
      p.radius += (p.maxRadius - p.radius) * Math.min(1, dt * 4.5) + dt * 16;
      p.alpha -= dt * (p.kind === 'speciation' ? 0.55 : 0.95);
      if (p.alpha <= 0.01) {
        this.pulses.splice(i, 1);
      }
    }

    // 9. Periodic telemetry snapshot (every 30 ticks = 1 simulated second)
    if (this.tick % 30 === 0) {
      this.rollAcousticBuckets();
      this.recordTelemetry();
    }

    // 10. Real-time puzzle objective evaluation (Field Trials mode)
    if (this.activePuzzle && this.puzzleRuntime) {
      const prevStatus = this.puzzleRuntime.status;
      const res = evaluatePuzzleStep(
        this,
        this.activePuzzle,
        this.puzzleRuntime,
        true,
        !this.suppressPuzzlePacketBuild
      );
      if (res.packet) {
        this.puzzlePacket = res.packet;
      }
      if (prevStatus === 'playing') {
        if (res.justWon) {
          this.taxonomy.addNote(
            this.tick,
            this.maxGeneration,
            'milestone',
            `Solved trial "${this.activePuzzle.title}" (${this.puzzleRuntime.starsEarned}★ in ${(this.tick / 30).toFixed(1)}s)`
          );
          this.pendingEvents.push({
            type: 'puzzle-win',
            x: WORLD_WIDTH * 0.5,
            y: WORLD_HEIGHT * 0.5,
            hue: 162,
            intensity: 1,
          });
        } else if (res.justFailed) {
          this.taxonomy.addNote(
            this.tick,
            this.maxGeneration,
            'extinction',
            `Trial failed: ${this.puzzleRuntime.failReason ?? 'Time elapsed'}`
          );
          this.pendingEvents.push({
            type: 'puzzle-fail',
            x: WORLD_WIDTH * 0.5,
            y: WORLD_HEIGHT * 0.5,
            hue: 12,
            intensity: 0.85,
          });
        } else if (res.newlyCompletedObjective) {
          this.pendingEvents.push({
            type: 'objective',
            x: WORLD_WIDTH * 0.5,
            y: WORLD_HEIGHT * 0.5,
            hue: 168,
            intensity: 0.75,
          });
        }
      }
    }
  }

  private resetAcoustics(): void {
    clearAcousticPool(this.acousticWaves);
    this.acousticWriteIdx = 0;
    this.acousticCallsInBucket = 0;
    this.acousticEchoesInBucket = 0;
    this.totalReefEchoes = 0;
    this.acousticBucketIdx = 0;
    this.acousticBucketsFilled = 0;
    this.acousticCallsBuckets.fill(0);
    this.acousticEchoesBuckets.fill(0);
    this.lastAcousticEventTick = -999;
    this.lastEchoEventTick = -999;
    this.audioLogHead = 0;
    this.audioLogCount = 0;
  }

  private logAudioEvent(
    kind: 'click' | 'chirp' | 'song' | 'alarm' | 'echo',
    freqHz: number,
    wx: number,
    intensity: number
  ): void {
    const i = this.audioLogHead;
    this.audioLogTime[i] = this.simTime;
    this.audioLogFreq[i] = freqHz;
    this.audioLogKind[i] = acousticKindToCode(kind);
    this.audioLogX[i] = wx;
    this.audioLogIntensity[i] = intensity;
    this.audioLogHead = (i + 1) % this.audioLogCap;
    if (this.audioLogCount < this.audioLogCap) this.audioLogCount++;
  }

  /** Export the last `durationSec` seconds of logged simulation acoustics for lossless WAV rendering. */
  exportAudioClipPayload(durationSec = 8): {
    events: AcousticClipEvent[];
    durationSec: number;
    fluidEnergy: number;
    ventIntensity: number;
    vents: HydrothermalVent[];
  } {
    const dur = clamp(durationSec, 2, 16);
    const windowStart = this.simTime - dur;
    const events: AcousticClipEvent[] = [];
    for (let k = 0; k < this.audioLogCount; k++) {
      const idx = (this.audioLogHead - this.audioLogCount + k + this.audioLogCap) % this.audioLogCap;
      const t = this.audioLogTime[idx];
      if (t < windowStart || t > this.simTime) continue;
      events.push({
        relTimeSec: clamp(t - windowStart, 0, dur - 0.05),
        freqHz: this.audioLogFreq[idx],
        kind: acousticCodeToKind(this.audioLogKind[idx]),
        pan: clamp((this.audioLogX[idx] / WORLD_WIDTH) * 2 - 1, -0.88, 0.88),
        intensity: this.audioLogIntensity[idx],
      });
    }
    return {
      events,
      durationSec: dur,
      fluidEnergy: clamp(Math.sqrt(this.fluid.meanKineticEnergy) / 28, 0, 1.5),
      ventIntensity: this.config.ventIntensity,
      vents: this.vents.map((v) => ({ ...v })),
    };
  }

  /** Zero-allocation Deep Scattering Layer summary for telemetry, acoustics, and darkfield overlays. */
  getDslSnapshot(): DslSnapshot {
    return computeDslSnapshot(this.creatures, this.getDiurnalLight(), this.getDiurnalPhaseLabel());
  }

  private rollAcousticBuckets(): void {
    this.acousticCallsBuckets[this.acousticBucketIdx] = this.acousticCallsInBucket;
    this.acousticEchoesBuckets[this.acousticBucketIdx] = this.acousticEchoesInBucket;
    this.acousticCallsInBucket = 0;
    this.acousticEchoesInBucket = 0;
    this.acousticBucketIdx = (this.acousticBucketIdx + 1) % 60;
    if (this.acousticBucketsFilled < 60) this.acousticBucketsFilled++;
  }

  private allocAcousticSlot(): AcousticWave {
    const w = this.acousticWaves[this.acousticWriteIdx];
    this.acousticWriteIdx = (this.acousticWriteIdx + 1) % this.acousticWaves.length;
    return w;
  }

  private spawnAcousticEcho(echo: AcousticEchoEmission): void {
    const w = this.allocAcousticSlot();
    w.active = true;
    w.x = echo.x;
    w.y = echo.y;
    w.radius = 6;
    w.maxRadius = echo.maxRadius;
    w.speed = echo.speed;
    w.angle = echo.angle;
    w.arcHalf = 1.15;
    w.kind = 'echo';
    w.sourceId = echo.sourceId;
    w.sourceSpeciesId = echo.sourceSpeciesId;
    w.sourceTrophic = 0;
    w.hue = echo.hue;
    w.freqHz = echo.freqHz;
    w.alpha = echo.alpha;
    w.reflectedMask = 0x3f;
    this.acousticEchoesInBucket++;
    this.totalReefEchoes++;
    this.logAudioEvent('echo', echo.freqHz, echo.x, clamp(echo.alpha * 1.1, 0.2, 0.7));

    if (this.tick - this.lastEchoEventTick >= 16) {
      this.lastEchoEventTick = this.tick;
      this.pendingEvents.push({
        type: 'acoustic',
        x: echo.x,
        y: echo.y,
        hue: echo.hue,
        intensity: clamp(echo.alpha * 1.1, 0.2, 0.7),
        acousticKind: 'echo',
        freqHz: echo.freqHz,
      });
    }
  }

  private emitCreatureCall(c: Creature, stressed: boolean): void {
    const g = c.genome;
    const sig = deriveCallSignature(g, stressed);
    const w = this.allocAcousticSlot();
    w.active = true;
    w.x = c.x;
    w.y = c.y;
    w.radius = Math.max(8, 7 * g.bodyScale);
    w.maxRadius = sig.maxRadius;
    w.speed = sig.speed;
    w.angle = c.angle;
    w.arcHalf = sig.arcHalf;
    w.kind = sig.kind;
    w.sourceId = c.id;
    w.sourceSpeciesId = c.speciesId;
    w.sourceTrophic = g.trophic;
    w.hue = stressed ? 24 : g.hue;
    w.freqHz = sig.freqHz;
    w.alpha = 0.86;
    w.reflectedMask = 0;

    c.acousticCooldown = sig.cooldownSec * this.rng.range(0.88, 1.32);
    c.acousticGlow = 1;
    c.acousticState = stressed ? 'alert' : 'ping';
    if (sig.kind !== 'click') {
      c.biolumFlash = Math.min(1, Math.max(c.biolumFlash, 0.42 + g.photophore * 0.22));
    }
    this.acousticCallsInBucket++;
    this.logAudioEvent(sig.kind, sig.freqHz, c.x, stressed ? 0.82 : 0.62);

    const minSpacing = sig.kind === 'song' ? 18 : sig.kind === 'click' ? 9 : 14;
    if (this.tick - this.lastAcousticEventTick >= minSpacing) {
      this.lastAcousticEventTick = this.tick;
      this.pendingEvents.push({
        type: 'acoustic',
        x: c.x,
        y: c.y,
        hue: w.hue,
        intensity: stressed ? 0.82 : 0.62,
        acousticKind: sig.kind,
        freqHz: sig.freqHz,
      });
    }
  }

  /** Emit a user-triggered active hydrophone sonar ping that reflects physically off basalt reefs. */
  sonarPing(x: number, y: number): boolean {
    const px = clamp(x, 24, WORLD_WIDTH - 24);
    const py = clamp(y, 24, WORLD_HEIGHT - 24);
    const w = this.allocAcousticSlot();
    w.active = true;
    w.x = px;
    w.y = py;
    w.radius = 10;
    w.maxRadius = 460;
    w.speed = 320;
    w.angle = 0;
    w.arcHalf = Math.PI;
    w.kind = 'click';
    w.sourceId = -999;
    w.sourceSpeciesId = -999;
    w.sourceTrophic = 0.3;
    w.hue = 186;
    w.freqHz = 960;
    w.alpha = 0.96;
    w.reflectedMask = 0;
    this.acousticCallsInBucket++;
    this.lastAcousticEventTick = this.tick;
    this.logAudioEvent('click', 960, px, 0.95);
    this.pendingEvents.push({
      type: 'acoustic',
      x: px,
      y: py,
      hue: 186,
      intensity: 0.95,
      acousticKind: 'click',
      freqHz: 960,
    });
    return true;
  }

  private stepAcoustics(dt: number): void {
    const waves = this.acousticWaves;
    for (let i = 0; i < waves.length; i++) {
      if (waves[i].active) {
        stepAcousticWave(waves[i], dt, this.fluid, this.handleAcousticEcho);
      }
    }
  }

  getAcousticTelemetry(): AcousticTelemetry {
    let activeWaves = 0;
    for (let i = 0; i < this.acousticWaves.length; i++) {
      if (this.acousticWaves[i].active) activeWaves++;
    }
    let callSum = this.acousticCallsInBucket;
    let echoSum = this.acousticEchoesInBucket;
    for (let i = 0; i < this.acousticBucketsFilled; i++) {
      callSum += this.acousticCallsBuckets[i];
      echoSum += this.acousticEchoesBuckets[i];
    }
    const elapsedSec = Math.max(2, this.acousticBucketsFilled + (this.tick % 30) / 30);
    const scale = 60 / Math.min(60, elapsedSec);
    return {
      callsPerMin: Math.round(callSum * scale),
      echoesPerMin: Math.round(echoSum * scale),
      activeWaves,
    };
  }

  private stepVents(dt: number): void {
    const intensity = this.config.ventIntensity;
    if (intensity <= 0.01 || this.vents.length === 0) return;

    for (let i = 0; i < this.vents.length; i++) {
      const vent = this.vents[i];
      const pulse = 0.82 + 0.18 * Math.sin(this.simTime * 1.4 + vent.id * 2.1);
      const eff = vent.strength * intensity * pulse;

      // Heat fluid around chimney
      this.fluid.addHeat(vent.x, vent.y, vent.temperature, clamp(0.45 * eff * dt * 10, 0, 0.85), vent.radius);

      // Rising convective mineral jet with slight organic sway
      const swayX = Math.sin(this.simTime * 0.9 + vent.id * 1.7) * 18 * eff;
      this.fluid.addVelocityImpulse(vent.x, vent.y, swayX * dt * 12, -55 * eff * dt * 12, vent.radius * 0.72);

      // Warm vent plumes slightly entrain & dilute hypersaline floor brine, aiding thermohaline overturn
      const ventSal = this.fluid.sampleSalinity(vent.x, vent.y);
      if (ventSal > this.config.ambientSalinity + 0.06) {
        this.fluid.addSalinity(
          vent.x,
          vent.y - 8,
          -(ventSal - this.config.ambientSalinity) * 0.34 * eff * dt,
          vent.radius * 0.95
        );
      }

      // Chemosynthetic mineral nutrient plume + occasional visible mineral flake
      this.fluid.addNutrient(vent.x, vent.y - 6, 0.34 * eff * dt, vent.radius * 0.88);
      if (this.tick % 16 === (vent.id % 16) && this.detritus.length < 300) {
        this.spawnDetritusCluster(vent.x, vent.y - 12, 1, 16, 42, 10);
      }
    }
  }

  private stepJets(dt: number): void {
    for (let i = 0; i < this.jets.length; i++) {
      const j = this.jets[i];
      const cosJ = Math.cos(j.angle);
      const sinJ = Math.sin(j.angle);
      const power = 92 * j.strength * dt * 11;
      this.fluid.addVelocityImpulse(j.x, j.y, cosJ * power, sinJ * power, j.radius);
    }
  }

  private stepDetritus(dt: number): void {
    const dList = this.detritus;
    for (let i = dList.length - 1; i >= 0; i--) {
      const m = dList[i];
      m.age += dt;
      if (m.age >= m.maxAge || m.energy <= 0.1) {
        // Remaining aged detritus dissolves back into the fluid nutrient field
        if (m.energy > 0.1) {
          this.fluid.addNutrient(m.x, m.y, m.energy * 0.025, 22);
        }
        const last = dList.length - 1;
        if (i !== last) dList[i] = dList[last];
        dList.pop();
        continue;
      }

      this.fluid.sampleVelocity(m.x, m.y, this.tmpVel);
      m.vx += (this.tmpVel.x - m.vx) * Math.min(1, dt * 4.2);
      m.vy += (this.tmpVel.y + 4.5 - m.vy) * Math.min(1, dt * 4.2); // gentle marine-snow gravity settle
      const nx = clamp(m.x + m.vx * dt, 18, WORLD_WIDTH - 18);
      const ny = clamp(m.y + m.vy * dt, 18, WORLD_HEIGHT - 18);
      if (!this.fluid.isSolidWorld(nx, ny)) {
        m.x = nx;
        m.y = ny;
      } else {
        m.vx *= -0.3;
        m.vy *= -0.3;
      }
    }
  }

  private rebuildSpatialGrid(): void {
    this.gridHead.fill(-1);
    const n = this.creatures.length;
    for (let i = 0; i < n; i++) {
      const c = this.creatures[i];
      const gx = clamp(Math.floor((c.x / WORLD_WIDTH) * GRID_COLS), 0, GRID_COLS - 1);
      const gy = clamp(Math.floor((c.y / WORLD_HEIGHT) * GRID_ROWS), 0, GRID_ROWS - 1);
      const cell = gy * GRID_COLS + gx;
      this.gridNext[i] = this.gridHead[cell];
      this.gridHead[cell] = i;
    }
  }

  private stepCreature(
    c: Creature,
    idx: number,
    dt: number,
    crowding: number,
    newborns: Creature[]
  ): void {
    const g = c.genome;
    c.age += dt;
    if (c.biteCooldown > 0) c.biteCooldown = Math.max(0, c.biteCooldown - dt);
    if (c.mateCooldown > 0) c.mateCooldown = Math.max(0, c.mateCooldown - dt);
    if (c.mutagenGlow > 0) c.mutagenGlow = Math.max(0, c.mutagenGlow - dt * 0.85);
    if (c.damageFlash > 0) c.damageFlash = Math.max(0, c.damageFlash - dt * 2.8);
    if (c.courtshipGlow > 0) c.courtshipGlow = Math.max(0, c.courtshipGlow - dt * 0.9);
    if (c.symbiosisGlow > 0) {
      c.symbiosisGlow = Math.max(0, c.symbiosisGlow - dt * 1.45);
      if (c.symbiosisGlow <= 0.02) {
        c.symbiontPartnerId = null;
        c.symbiontRole = 'none';
      }
    }
    if (c.acousticCooldown > 0) c.acousticCooldown = Math.max(0, c.acousticCooldown - dt);
    if (c.acousticGlow > 0) {
      c.acousticGlow = Math.max(0, c.acousticGlow - dt * 0.95);
      if (c.acousticGlow <= 0.02) {
        c.acousticState = 'none';
      }
    }
    const prevCourtshipTarget = c.courtshipTargetId;

    const cosA = Math.cos(c.angle);
    const sinA = Math.sin(c.angle);
    const rightX = -sinA;
    const rightY = cosA;

    // 1. Fused single-lookup sample of fluid velocity, curl, chemistry & gradients at creature head
    this.fluid.sampleCreatureEnvironment(c.x, c.y, this.tmpEnv);
    const env = this.tmpEnv;
    const localCurl = env.curl;

    // 2. Spatial neighbor pass: stereo photoreceptors, soft repulsion, predation, mating
    let leftFood = 0;
    let rightFood = 0;
    let leftThreat = 0;
    let rightThreat = 0;
    let sepX = 0;
    let sepY = 0;
    let schoolCount = 0;
    let schoolSumX = 0;
    let schoolSumY = 0;
    let alignSumX = 0;
    let alignSumY = 0;
    let maxDrafting = 0;
    let mateCandidate: Creature | null = null;
    let courtshipCandidate: Creature | null = null;
    let courtshipBestDist = Infinity;
    let cleanerHostCandidate: Creature | null = null;
    let cleanerHostBestDist = Infinity;

    const dLightNow = this.getDiurnalLight();
    const isDiurnalDvm = this.config.diurnalCycle && this.config.sunlight >= 0.25;
    const isPredatory = g.trophic > 0.5;
    // Visual predators lose a little sight range in deep dark water during bright daylight
    const sightR =
      g.eyeRange *
      (isPredatory ? getPredatorSightMultiplier(c.y, dLightNow, isDiurnalDvm) : 1.0);
    const sightR2 = sightR * sightR;
    const gx = clamp(Math.floor((c.x / WORLD_WIDTH) * GRID_COLS), 0, GRID_COLS - 1);
    const gy = clamp(Math.floor((c.y / WORLD_HEIGHT) * GRID_ROWS), 0, GRID_ROWS - 1);
    const cellSpan = Math.min(4, Math.ceil(sightR / (WORLD_WIDTH / GRID_COLS)));

    const cBodyR = 7.5 * g.bodyScale;
    const isCleaner = g.trophic < 0.42 && g.bodyScale < 1.18 && g.ciliaDensity >= 0.22;
    const canReproduceReady = c.energy > g.reproEnergy * 0.78 && c.mateCooldown <= 0 && c.age > 2.2;

    for (let dyCell = -cellSpan; dyCell <= cellSpan; dyCell++) {
      const nyCell = gy + dyCell;
      if (nyCell < 0 || nyCell >= GRID_ROWS) continue;
      const rowOff = nyCell * GRID_COLS;
      for (let dxCell = -cellSpan; dxCell <= cellSpan; dxCell++) {
        const nxCell = gx + dxCell;
        if (nxCell < 0 || nxCell >= GRID_COLS) continue;

        let j = this.gridHead[rowOff + nxCell];
        while (j !== -1) {
          if (j !== idx) {
            const other = this.creatures[j];
            if (other.health > 0) {
              const dx = other.x - c.x;
              const dy = other.y - c.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < sightR2 && d2 > 0.001) {
                const dist = Math.sqrt(d2);
                const invD = 1 / dist;
                const dirX = dx * invD;
                const dirY = dy * invD;

                // Soft contact separation
                const minDist = cBodyR + 7.5 * other.genome.bodyScale;
                if (dist < minDist) {
                  const push = (minDist - dist) / minDist;
                  sepX -= dirX * push * 58;
                  sepY -= dirY * push * 58;
                }

                // Stereo vision angle relative to heading
                const forwardDot = dirX * cosA + dirY * sinA;
                const sideDot = dirX * rightX + dirY * rightY;
                const relAngle = Math.atan2(sideDot, forwardDot);
                const sameSpecies = other.speciesId === c.speciesId;
                const otherIsReceptiveHost =
                  isCleaner &&
                  !sameSpecies &&
                  (other.genome.bodyScale >= g.bodyScale * 1.16 || other.genome.trophic >= 0.48) &&
                  (other.health < other.maxHealth * 0.96 || other.energy > other.maxEnergy * 0.52) &&
                  other.energy > other.maxEnergy * 0.32 &&
                  (other.symbiontPartnerId === null || other.symbiontPartnerId === c.id);

                if (Math.abs(relAngle) <= g.eyeFov) {
                  const proximity = (1 - dist / sightR) ** 1.25;
                  const preySuitability =
                    !sameSpecies &&
                    isPredatory &&
                    (g.trophic - other.genome.trophic > 0.14 || g.bodyScale > other.genome.bodyScale * 1.15);
                  const threatLevel =
                    !sameSpecies &&
                    !otherIsReceptiveHost &&
                    other.genome.trophic > 0.56 &&
                    (other.genome.trophic - g.trophic > 0.12 || other.genome.bodyScale > g.bodyScale * 1.05);

                  if (preySuitability) {
                    if (relAngle < 0) leftFood = Math.max(leftFood, proximity);
                    else rightFood = Math.max(rightFood, proximity);
                  } else if (threatLevel) {
                    if (relAngle < 0) leftThreat = Math.max(leftThreat, proximity);
                    else rightThreat = Math.max(rightThreat, proximity);
                  }
                }

                // Conspecific schooling (cohesion + heading alignment) & slipstream drafting
                if (sameSpecies) {
                  const otherCos = Math.cos(other.angle);
                  const otherSin = Math.sin(other.angle);
                  const sameHeadingDot = otherCos * cosA + otherSin * sinA;

                  if (dist > minDist * 1.1 && Math.abs(relAngle) <= Math.max(g.eyeFov, 1.9)) {
                    schoolSumX += other.x;
                    schoolSumY += other.y;
                    alignSumX += otherCos;
                    alignSumY += otherSin;
                    schoolCount++;
                  }

                  if (
                    other.swimDrive > 0.15 &&
                    forwardDot > 0.55 &&
                    sameHeadingDot > 0.62 &&
                    dist >= minDist * 0.85 &&
                    dist <= minDist + 68
                  ) {
                    const distNorm = clamp(1 - (dist - minDist) / 68, 0, 1);
                    const draft =
                      distNorm * ((forwardDot - 0.55) / 0.45) * ((sameHeadingDot - 0.62) / 0.38);
                    if (draft > maxDrafting) maxDrafting = draft;
                  }
                }

                // Predation contact check (injured or satiated hosts honor the cleaning-station truce)
                const otherIsCleaner =
                  other.genome.trophic < 0.42 &&
                  other.genome.bodyScale < 1.18 &&
                  other.genome.ciliaDensity >= 0.22;
                const hostAcceptsCleaning =
                  !sameSpecies &&
                  otherIsCleaner &&
                  (c.health < c.maxHealth * 0.94 || c.energy > c.maxEnergy * 0.56) &&
                  c.energy > c.maxEnergy * 0.3 &&
                  (g.bodyScale >= other.genome.bodyScale * 1.16 || g.trophic >= 0.48);
                const cleaningTruce =
                  (c.symbiontPartnerId === other.id && c.energy > c.maxEnergy * 0.3) ||
                  hostAcceptsCleaning;
                if (
                  isPredatory &&
                  !cleaningTruce &&
                  c.biteCooldown <= 0 &&
                  dist < minDist + 7.0 &&
                  forwardDot > 0.35 &&
                  !sameSpecies &&
                  (g.trophic > other.genome.trophic + 0.1 || g.bodyScale > other.genome.bodyScale * 1.12)
                ) {
                  this.executeBite(c, other);
                }

                // Cross-species symbiotic cleaning station detection (small agile cleaners tend larger/injured hosts)
                if (otherIsReceptiveHost && dist < sightR * 0.85) {
                  if (dist < cleanerHostBestDist) {
                    cleanerHostBestDist = dist;
                    cleanerHostCandidate = other;
                  }
                }

                // Bioluminescent courtship locking & sexual recombination check (same/close species)
                if (
                  canReproduceReady &&
                  other.energy > other.genome.reproEnergy * 0.68 &&
                  other.mateCooldown <= 0 &&
                  other.age > 2.2 &&
                  (sameSpecies || geneticDistance(g, other.genome) < 0.48)
                ) {
                  if (mateCandidate === null && dist < minDist + 14) {
                    mateCandidate = other;
                  } else if (dist < courtshipBestDist) {
                    courtshipBestDist = dist;
                    courtshipCandidate = other;
                  }
                }
              }
            }
          }
          j = this.gridNext[j];
        }
      }
    }

    // 2b. Bioacoustic wavefront sensing: echolocation prey bearings, early threat warnings,
    // conspecific acoustic-bioluminescent choruses, and basalt-reef echo avoidance.
    senseAcousticWaves(c, this.acousticWaves, this.tmpAcoustic);
    const ac = this.tmpAcoustic;
    if (ac.preyLeft > leftFood) leftFood = ac.preyLeft;
    if (ac.preyRight > rightFood) rightFood = ac.preyRight;
    if (ac.threatLeft > leftThreat) leftThreat = ac.threatLeft;
    if (ac.threatRight > rightThreat) rightThreat = ac.threatRight;
    if (ac.heardEcho) {
      sepX += ac.echoAvoidX * 42;
      sepY += ac.echoAvoidY * 42;
    }
    if (ac.heardChorus) {
      c.biolumFlash = Math.min(1, c.biolumFlash + ac.chorus * 0.28);
      c.courtshipGlow = Math.min(1, c.courtshipGlow + ac.chorus * 0.16);
      if (c.acousticState !== 'alert') {
        c.acousticState = 'chorus';
        c.acousticGlow = Math.max(c.acousticGlow, 0.58);
      }
    }
    if (ac.heardThreatPing) {
      c.acousticState = 'alert';
      c.acousticGlow = Math.max(c.acousticGlow, 0.65);
    }

    c.visionLeftFood = leftFood;
    c.visionRightFood = rightFood;
    c.visionLeftThreat = leftThreat;
    c.visionRightThreat = rightThreat;
    const localSal = env.salinity ?? this.config.ambientSalinity;
    c.localTemp = env.temp;
    c.localNutrient = env.nutrients;
    c.localSalinity = localSal;
    c.localFluidRelX = (env.vx - c.vx) * cosA + (env.vy - c.vy) * sinA;
    c.localFluidRelY = -(env.vx - c.vx) * sinA + (env.vy - c.vy) * cosA;

    // 3. Populate 12 normalized sensory channels for the CTRNN brain
    const inp = c.lastInputs;
    // Lateral chemical gradients projected onto right-hand axis (+ = richer on right, - = richer on left)
    const gradNRight = (env.gradNx * rightX + env.gradNy * rightY) * 28 * g.chemoGain;
    const gradARight = (env.gradAx * rightX + env.gradAy * rightY) * 26 * g.chemoGain;
    const tempDiff = env.temp - g.preferredTemp;
    const thermalComfort = 1 - clamp(Math.abs(tempDiff) / Math.max(0.1, g.tempTolerance), 0, 2);

    inp[0] = clamp(leftFood, 0, 1);
    inp[1] = clamp(rightFood, 0, 1);
    inp[2] = clamp(leftThreat, 0, 1);
    inp[3] = clamp(rightThreat, 0, 1);
    inp[4] = clamp(env.nutrients * 0.85, 0, 1.5);
    inp[5] = Math.tanh(gradNRight);
    inp[6] = Math.tanh(gradARight);
    inp[7] = clamp(env.pheromoneB * 1.4, 0, 1.5);
    inp[8] = Math.tanh(localCurl * 0.45);
    inp[9] = clamp(thermalComfort, -1, 1);
    inp[10] = clamp((c.energy / c.maxEnergy) * 2 - 1, -1, 1);
    inp[11] = Math.sin(c.phase);

    // 4. Step CTRNN neural network
    stepBrain(g.brain, c.brainState, inp, c.lastOutputs, dt);

    const out = c.lastOutputs;
    const thrustDrive = clamp((out[0] + 0.6) * 0.72, 0.08, 1.15);
    const turnDrive = clamp(out[1], -1, 1);
    const burstDrive = out[2] > 0.25 ? clamp((out[2] - 0.25) / 0.75, 0, 1) : 0;
    const flashDrive = clamp((out[3] + 0.15) * 0.88, 0, 1);
    const secreteDrive = out[4];

    c.draftingFactor = c.draftingFactor * 0.82 + clamp(maxDrafting, 0, 1) * 0.18;

    // Derive gentle conspecific schooling & mutual courtship attraction (no new genome genes needed)
    let socialTurn = 0;
    let socialPushX = 0;
    let socialPushY = 0;
    const threatMag = leftThreat + rightThreat;
    const sociality = clamp(1 - Math.max(0, g.trophic - 0.52) * 1.55, 0.2, 1.0);

    if (schoolCount > 0 && threatMag < 0.45) {
      const calm = 1 - threatMag * 1.8;
      const weight = sociality * calm;
      const invSc = 1 / schoolCount;
      const toCx = schoolSumX * invSc - c.x;
      const toCy = schoolSumY * invSc - c.y;
      const cDist = Math.hypot(toCx, toCy);
      if (cDist > 26) {
        const cxDir = toCx / cDist;
        const cyDir = toCy / cDist;
        socialTurn += (cosA * cyDir - sinA * cxDir) * 0.72 * weight;
        socialPushX += cxDir * 14 * weight;
        socialPushY += cyDir * 14 * weight;
      }
      const alignMag = Math.hypot(alignSumX, alignSumY);
      if (alignMag > 0.05) {
        const axDir = alignSumX / alignMag;
        const ayDir = alignSumY / alignMag;
        socialTurn += (cosA * ayDir - sinA * axDir) * 1.15 * weight;
      }
    }

    let nextCourtshipTarget: number | null = null;
    if (courtshipCandidate !== null && threatMag < 0.45) {
      nextCourtshipTarget = courtshipCandidate.id;
      const cdx = courtshipCandidate.x - c.x;
      const cdy = courtshipCandidate.y - c.y;
      const cd = Math.hypot(cdx, cdy);
      if (cd > 1) {
        const invCd = 1 / cd;
        socialTurn += (cosA * cdy - sinA * cdx) * invCd * 1.85;
        socialPushX += cdx * invCd * 20;
        socialPushY += cdy * invCd * 20;
      }
      c.courtshipGlow = Math.min(1, c.courtshipGlow + dt * 2.4);
      if (prevCourtshipTarget !== nextCourtshipTarget && c.id < courtshipCandidate.id) {
        const mx = (c.x + courtshipCandidate.x) * 0.5;
        const my = (c.y + courtshipCandidate.y) * 0.5;
        this.pushPulse(mx, my, 38, g.hue, 'courtship');
        this.pendingEvents.push({
          type: 'courtship',
          x: mx,
          y: my,
          hue: g.hue,
          intensity: 0.55,
        });
      }
    }
    c.courtshipTargetId = nextCourtshipTarget;

    // Cross-species symbiotic cleaning mutualism: cleaner approaches host flank, grooms epibionts for energy, heals host
    if (cleanerHostCandidate !== null && threatMag < 0.42) {
      const host = cleanerHostCandidate;
      const hdx = host.x - c.x;
      const hdy = host.y - c.y;
      const hd = Math.hypot(hdx, hdy);
      const dockRadius = cBodyR + 7.5 * host.genome.bodyScale + 26;
      if (hd > 1) {
        const invHd = 1 / hd;
        if (hd > dockRadius * 0.72) {
          socialTurn += (cosA * hdy - sinA * hdx) * invHd * 1.45;
          socialPushX += hdx * invHd * 18;
          socialPushY += hdy * invHd * 18;
        }
      }
      if (hd <= dockRadius) {
        const isNewBond = c.symbiontPartnerId !== host.id || c.symbiosisGlow < 0.08;
        c.symbiontPartnerId = host.id;
        c.symbiontRole = 'cleaner';
        c.symbiosisGlow = Math.min(1, c.symbiosisGlow + dt * 3.8);
        host.symbiontPartnerId = c.id;
        host.symbiontRole = 'host';
        host.symbiosisGlow = Math.min(1, host.symbiosisGlow + dt * 3.8);

        // Smooth station-keeping alongside host body
        c.vx += (host.vx - c.vx) * Math.min(1, dt * 2.8);
        c.vy += (host.vy - c.vy) * Math.min(1, dt * 2.8);

        // Mutualistic exchange: cleaner feeds on epibionts, host rapidly regenerates health
        c.energy = Math.min(c.maxEnergy, c.energy + 6.8 * dt);
        c.foodConsumed += 0.04 * dt;
        host.health = Math.min(host.maxHealth, host.health + 10.5 * dt);
        host.biolumFlash = Math.min(1, Math.max(host.biolumFlash, 0.35 * host.symbiosisGlow));

        if (isNewBond) {
          c.symbiosisCount++;
          host.symbiosisCount++;
          const mx = (c.x + host.x) * 0.5;
          const my = (c.y + host.y) * 0.5;
          this.pushPulse(mx, my, 36, 152, 'symbiosis');
          this.pendingEvents.push({
            type: 'symbiosis',
            x: mx,
            y: my,
            hue: 152,
            intensity: 0.6,
          });
          this.recordFoodWebEdge(c.speciesId, host.speciesId, 'mutualism', 1.0);
        } else if (this.tick % 15 === (c.id % 15)) {
          this.recordFoodWebEdge(c.speciesId, host.speciesId, 'mutualism', 0.35);
        }
      }
    }

    c.swimDrive = thrustDrive + burstDrive * 0.65;
    c.turnDrive = turnDrive;
    const courtshipShimmer =
      nextCourtshipTarget !== null
        ? 0.42 + 0.36 * Math.abs(Math.sin(c.phase * 1.6))
        : 0;
    c.biolumFlash = Math.min(
      1,
      Math.max(c.biolumFlash * 0.84 + flashDrive * g.photophore * 0.16, courtshipShimmer * c.courtshipGlow)
    );
    if (nextCourtshipTarget !== null && this.tick % 4 === (c.id & 3)) {
      this.fluid.addPheromoneA(c.x, c.y, 0.09, 18);
    }

    // Emergent phototactic Diel Vertical Migration (Deep Scattering Layer)
    if (isDiurnalDvm && threatMag < 0.42) {
      const dvmProf = computeDvmProfile(g);
      if (dvmProf.strength > 0) {
        const target = computeDvmTargetDepth(dvmProf, dLightNow);
        const targetY = target.targetNormY * WORLD_HEIGHT;
        const dyTarget = targetY - c.y;
        const distNorm = clamp(Math.abs(dyTarget) / 140, 0, 1);
        if (distNorm > 0.14) {
          const dirY = dyTarget >= 0 ? 1 : -1;
          const pull = target.strength * distNorm * (dvmProf.role === 'migrator' ? 1.0 : 0.48);
          socialPushY += dirY * 14.5 * pull;
          socialTurn += cosA * dirY * 0.58 * pull;
        }
        // Twilight acoustic-bioluminescent scattering chorus during Dusk/Dawn transitions
        if (dvmProf.role === 'migrator' && dLightNow <= 0.62 && dLightNow >= 0.3) {
          c.biolumFlash = Math.min(1, Math.max(c.biolumFlash, 0.24 * g.photophore));
        }
      }
    }

    // Emergent vocalization: alarm pings, predator sonar clicks, schooling chirps & pelagic medusa songs
    if (c.acousticCooldown <= 0 && !this.fluid.isSolidWorld(c.x, c.y)) {
      const inTwilightChorus = isDiurnalDvm && dLightNow <= 0.64 && g.photophore >= 0.42;
      if (threatMag > 0.42 && this.rng.chance(0.32)) {
        this.emitCreatureCall(c, true);
      } else if (isPredatory && (leftFood + rightFood > 0.08 || this.rng.chance(0.09))) {
        this.emitCreatureCall(c, false);
      } else if (
        (schoolCount > 0 || nextCourtshipTarget !== null || ac.heardChorus || inTwilightChorus) &&
        this.rng.chance(inTwilightChorus ? 0.16 : 0.11)
      ) {
        this.emitCreatureCall(c, false);
      } else if (g.bodyPlan >= 0.56 && g.bodyScale >= 1.02 && this.rng.chance(0.12)) {
        this.emitCreatureCall(c, false);
      } else {
        c.acousticCooldown = this.rng.range(1.1, 2.4);
      }
    }

    // Advance CPG oscillator phase
    c.phase += dt * g.cpgFreq * (0.72 + 0.85 * thrustDrive + 0.85 * burstDrive) * Math.PI * 2;
    if (c.phase > Math.PI * 200) c.phase -= Math.PI * 200;

    // 5. Hydrodynamics & Two-Way Fluid-Body Coupling (body-plan specialized!)
    const plan = getBodyPlanKind(g.bodyPlan);
    const mass = (0.65 + g.segmentCount * 0.22) * (g.bodyScale * g.bodyScale) * (1 + g.spineArmor * 0.42);
    let propulsivePower: number;
    if (plan === 'medusa') {
      // Pulsing bell jet propulsion: rhythmic vortex-ring bursts!
      const contraction = Math.max(0, Math.sin(c.phase));
      const jetPulse = contraction * contraction * contraction;
      propulsivePower = (22 + g.bodyScale * 26 + g.wingSpan * 18) * (1 + burstDrive * 0.75) * (0.28 + 1.55 * jetPulse);
      if (jetPulse > 0.92 && thrustDrive > 0.4) {
        if (this.tick % 6 === (c.id % 6)) {
          const backX = c.x - cosA * (9 * g.bodyScale);
          const backY = c.y - sinA * (9 * g.bodyScale);
          this.pushPulse(backX, backY, 18 + g.bodyScale * 10, g.hue, 'jetpulse', c.angle);
        }
        if (this.rng.chance(0.06)) {
          this.pendingEvents.push({ type: 'medusa', x: c.x, y: c.y, hue: g.hue, intensity: 0.45 });
        }
      }
    } else if (plan === 'pteropod') {
      // Sweeping translucent pelagic wings: smooth high-efficiency glide!
      const flap = 0.65 + 0.45 * Math.abs(Math.sin(c.phase));
      propulsivePower = (30 + g.wingSpan * 48 + g.flagellumLength * 22 + g.ciliaDensity * 18) * (1 + burstDrive * 0.82) * flap;
    } else {
      propulsivePower =
        (28 + g.flagellumLength * 52 + g.ciliaDensity * 22) *
        (1 + burstDrive * 0.92) *
        (0.75 + 0.25 * Math.abs(Math.sin(c.phase)));
    }
    const armorDrag = 1 + g.spineArmor * 0.55;
    const thrustAccel = (thrustDrive * propulsivePower) / (mass * armorDrag);

    // Steering torque (cilia & nimble compact bodies turn much sharper)
    const turnAgility = (2.1 + g.ciliaDensity * 2.9) / (0.65 + g.bodyScale * 0.45);
    c.angularVel += (turnDrive * turnAgility * 6.5 + socialTurn * turnAgility * 0.95 + localCurl * 0.42) * dt;
    c.angularVel *= Math.exp(-5.4 * dt);
    c.angle = wrapAngle(c.angle + c.angularVel * dt);

    const newCos = Math.cos(c.angle);
    const newSin = Math.sin(c.angle);

    // Apply thrust + soft neighbor separation + obstacle avoidance steering
    this.fluid.sampleObstacleRepulsion(c.x, c.y, this.tmpRepulse);
    const repMag = Math.hypot(this.tmpRepulse.x, this.tmpRepulse.y);
    if (repMag > 0.002) {
      const repForce = Math.min(220, repMag * 950);
      const rx = this.tmpRepulse.x / repMag;
      const ry = this.tmpRepulse.y / repMag;
      c.vx += rx * repForce * dt;
      c.vy += ry * repForce * dt;
      // Gently steer heading away from reef rock face
      const cross = newCos * ry - newSin * rx;
      c.angle = wrapAngle(c.angle + cross * 2.4 * dt);
    }

    // Smooth open-water tank perimeter steering (prevents organisms from crowding against glass margins)
    const wallMargin = 74;
    let wallPushX = 0;
    let wallPushY = 0;
    if (c.x < wallMargin) wallPushX = (wallMargin - c.x) / wallMargin;
    else if (c.x > WORLD_WIDTH - wallMargin) wallPushX = -((c.x - (WORLD_WIDTH - wallMargin)) / wallMargin);
    if (c.y < wallMargin) wallPushY = (wallMargin - c.y) / wallMargin;
    else if (c.y > WORLD_HEIGHT - wallMargin) wallPushY = -((c.y - (WORLD_HEIGHT - wallMargin)) / wallMargin);

    if (wallPushX !== 0 || wallPushY !== 0) {
      const wMag = Math.hypot(wallPushX, wallPushY);
      const wxDir = wallPushX / wMag;
      const wyDir = wallPushY / wMag;
      c.vx += wxDir * wMag * 95 * dt;
      c.vy += wyDir * wMag * 95 * dt;
      const crossWall = newCos * wyDir - newSin * wxDir;
      c.angle = wrapAngle(c.angle + crossWall * 3.1 * wMag * dt);
    }

    c.vx += (newCos * thrustAccel + sepX + socialPushX) * dt;
    c.vy += (newSin * thrustAccel + sepY + socialPushY) * dt;

    // Anisotropic hydrodynamic drag against local Navier-Stokes fluid velocity
    const relVx = c.vx - env.vx;
    const relVy = c.vy - env.vy;
    const vPar = relVx * newCos + relVy * newSin;
    const vPerp = -relVx * newSin + relVy * newCos;
    const dragPar = Math.exp(-(1.35 + g.spineArmor * 0.55) * dt);
    const dragPerp = Math.exp(-(4.6 + g.aspectRatio * 1.4) * dt);
    const dampedPar = vPar * dragPar;
    const dampedPerp = vPerp * dragPerp;
    c.vx = env.vx + dampedPar * newCos - dampedPerp * newSin;
    c.vy = env.vy + dampedPar * newSin + dampedPerp * newCos;

    // Clamp max velocity
    const speed = Math.hypot(c.vx, c.vy);
    const maxSpd = 185 + g.flagellumLength * 45;
    if (speed > maxSpd) {
      const s = maxSpd / speed;
      c.vx *= s;
      c.vy *= s;
    }

    // Inject equal-and-opposite swimming wake momentum back into the Navier-Stokes fluid!
    const tail = c.segments[c.segments.length - 1];
    const wakeScale = (0.12 + g.flagellumLength * 0.14) * thrustDrive * (1 + burstDrive * 0.8);
    const lateralWhip = Math.cos(c.phase) * 10 * g.flagellumLength * thrustDrive;
    this.fluid.addVelocityImpulse(
      tail.x,
      tail.y,
      (-newCos * thrustAccel * wakeScale - newSin * lateralWhip) * dt * 2.4,
      (-newSin * thrustAccel * wakeScale + newCos * lateralWhip) * dt * 2.4,
      15 + g.bodyScale * 8
    );

    // Chemical pheromone secretion into fluid wake
    if (secreteDrive > 0.28) {
      this.fluid.addPheromoneA(tail.x, tail.y, (secreteDrive - 0.25) * 0.16 * dt * 8, 16);
    } else if (secreteDrive < -0.45) {
      this.fluid.addPheromoneB(tail.x, tail.y, (-secreteDrive - 0.4) * 0.12 * dt * 8, 16);
    }

    // Integrate position with solid-rock & tank-wall collision reflection
    const prevX = c.x;
    const prevY = c.y;
    let nextX = c.x + c.vx * dt;
    let nextY = c.y + c.vy * dt;

    const pad = 22;
    if (nextX < pad) {
      nextX = pad;
      c.vx = Math.abs(c.vx) * 0.55;
      c.angle = wrapAngle(Math.PI - c.angle);
    } else if (nextX > WORLD_WIDTH - pad) {
      nextX = WORLD_WIDTH - pad;
      c.vx = -Math.abs(c.vx) * 0.55;
      c.angle = wrapAngle(Math.PI - c.angle);
    }
    if (nextY < pad) {
      nextY = pad;
      c.vy = Math.abs(c.vy) * 0.55;
      c.angle = wrapAngle(-c.angle);
    } else if (nextY > WORLD_HEIGHT - pad) {
      nextY = WORLD_HEIGHT - pad;
      c.vy = -Math.abs(c.vy) * 0.55;
      c.angle = wrapAngle(-c.angle);
    }

    const hitRock = this.fluid.isSolidWorld(nextX, nextY);
    const rockProbeX = nextX;
    const rockProbeY = nextY;
    if (hitRock) {
      // Try sliding along X or Y independently before bouncing
      if (!this.fluid.isSolidWorld(nextX, prevY)) {
        nextY = prevY;
        c.vy *= -0.45;
      } else if (!this.fluid.isSolidWorld(prevX, nextY)) {
        nextX = prevX;
        c.vx *= -0.45;
      } else {
        nextX = prevX;
        nextY = prevY;
        c.vx *= -0.5;
        c.vy *= -0.5;
        c.angle = wrapAngle(c.angle + Math.PI * 0.65);
      }
    }

    c.x = nextX;
    c.y = nextY;
    c.distanceTraveled += Math.hypot(c.x - prevX, c.y - prevY);

    // Living biogeomorphology: armored benthic grazers & filter feeders bio-erode reef margins
    if (
      this.config.dynamicReefs &&
      g.spineArmor >= 0.32 &&
      g.trophic <= 0.56 &&
      (hitRock || repMag > 0.004)
    ) {
      const erodeStrength = (0.4 + g.spineArmor * 0.75) * dt;
      const erode = this.fluid.bioErodeAt(
        hitRock ? rockProbeX : c.x,
        hitRock ? rockProbeY : c.y,
        erodeStrength,
        this.config.reefGrowthRate
      );
      if (erode.nutrientReleased > 0) {
        c.energy = Math.min(c.maxEnergy, c.energy + erode.nutrientReleased * 24);
        c.foodConsumed += erode.nutrientReleased * 0.35;
        if (erode.eroded) {
          this.pushPulse(c.x, c.y, 28, 174, 'calcify');
        }
      }
    }

    // Record zero-allocation circular trail ring buffer every 3 ticks
    if (this.tick % 3 === 0) {
      c.trailX[c.trailHead] = c.x;
      c.trailY[c.trailHead] = c.y;
      c.trailHead = (c.trailHead + 1) % TRAIL_CAPACITY;
      if (c.trailCount < TRAIL_CAPACITY) c.trailCount++;
    }

    // 6. Update articulated trailing spine kinematics
    this.updateSegments(c);

    // 7. Ecological Energetics (Photosynthesis + Grazing + Physical Detritus Feeding + Chemosynthesis)
    const sunHere = this.getSunlightAt(c.x);
    const photoShare = Math.pow(Math.max(0, 1 - g.trophic), 1.45);
    const photoGain = sunHere * photoShare * (4.1 + g.bodyScale * 2.4) * dt;

    // Grazing / filter-feeding dissolved nutrients + reef algae biofilm
    const grazeAffinity = Math.max(0.08, 1 - g.trophic * 0.82) * (0.55 + g.ciliaDensity * 0.45);
    const desiredNutrient = grazeAffinity * 0.16 * g.bodyScale * dt;
    const taken = this.fluid.consumeNutrient(c.x, c.y, desiredNutrient);
    let grazeGain = taken * 124;
    c.foodConsumed += taken;

    // Osmoregulation selection: halophiles thriving in rich deep brine pools assimilate nutrients more efficiently
    const optSal = computeOsmoticOptimal(g);
    const salTol = computeOsmoticTolerance(g);
    if (localSal > 0.68 && optSal > 0.56) {
      grazeGain *= 1.28;
    }

    // Tactile consumption of drifting organic detritus / plankton motes!
    if (g.trophic < 0.72 && this.detritus.length > 0) {
      const eatR = (13 + g.bodyScale * 8 + g.tentacleCount * 2.2);
      const eatR2 = eatR * eatR;
      for (let di = this.detritus.length - 1; di >= 0; di--) {
        const m = this.detritus[di];
        const dx = m.x - c.x;
        const dy = m.y - c.y;
        if (dx * dx + dy * dy <= eatR2) {
          grazeGain += m.energy * (1 - g.trophic * 0.55);
          c.foodConsumed += m.energy * 0.015;
          const last = this.detritus.length - 1;
          if (di !== last) this.detritus[di] = this.detritus[last];
          this.detritus.pop();
          break; // eat at most one mote per tick
        }
      }
    }

    // Hydrothermal chemosynthesis (rewards thermophilic clades living near hot mineral vents!)
    let chemoGain = 0;
    if (env.temp > 0.36 && g.preferredTemp > 0.36) {
      const heatFactor = clamp((env.temp - 0.32) * 1.9, 0, 1.25);
      const tempRatio = (env.temp - g.preferredTemp) / Math.max(0.16, g.tempTolerance);
      const specFit = Math.exp(-(tempRatio * tempRatio));
      chemoGain = heatFactor * specFit * (1 - g.trophic * 0.62) * 11.2 * dt;
    }

    // Metabolic expenditures
    const basalCost =
      (1.85 +
        mass * 0.72 +
        g.eyeRange * 0.0045 +
        g.spineArmor * 0.52 +
        g.brain.hiddenCount * 0.075 +
        g.photophore * flashDrive * 0.32) *
      (1 + crowding * 1.25);
    const swimCost =
      (thrustDrive * 0.92 + burstDrive * 3.2) *
      (0.55 + g.bodyScale * 0.45) *
      (1 - c.draftingFactor * 0.24);

    // Thermal & osmotic mismatch penalties (osmotic penalty is zero in standard 35 PSU oceans)
    const thermalDelta = Math.abs(env.temp - g.preferredTemp) / Math.max(0.12, g.tempTolerance);
    const thermalPenalty = thermalDelta > 1.05 ? (thermalDelta - 1.05) * 2.2 : 0;
    const salDiff = Math.abs(localSal - optSal);
    const osmoticPenalty = salDiff > salTol ? ((salDiff - salTol) / Math.max(0.12, salTol)) * 2.1 : 0;

    c.energy = clamp(
      c.energy + photoGain + grazeGain + chemoGain - (basalCost + swimCost + thermalPenalty + osmoticPenalty) * dt,
      0,
      c.maxEnergy
    );

    // Slow regeneration when well-fed; health drain when thermally or osmotically stressed
    if (c.energy > c.maxEnergy * 0.45 && thermalPenalty < 0.2 && osmoticPenalty < 0.25 && c.health < c.maxHealth) {
      c.health = Math.min(c.maxHealth, c.health + 5.0 * dt);
    }
    if (thermalPenalty > 1.4) {
      c.health -= (thermalPenalty - 1.4) * 3.2 * dt;
    }
    if (osmoticPenalty > 1.35) {
      c.health -= (osmoticPenalty - 1.35) * 1.8 * dt;
    }

    // 8. Reproduction (sexual recombination if compatible mate is near, else mitosis/budding)
    if (this.creatures.length + newborns.length < MAX_CREATURES_CAP && c.mateCooldown <= 0 && c.age > 2.2) {
      if (mateCandidate !== null && c.energy > g.reproEnergy * 0.78) {
        const child = this.reproduce(c, mateCandidate);
        if (child) newborns.push(child);
      } else if (c.energy >= g.reproEnergy) {
        const child = this.reproduce(c, null);
        if (child) newborns.push(child);
      }
    }
  }

  private executeBite(predator: Creature, prey: Creature): void {
    const pg = predator.genome;
    const tg = prey.genome;
    predator.biteCooldown = 0.78;

    const jawPower = (15 + pg.trophic * 23) * pg.bodyScale * (1 + Math.max(0, predator.lastOutputs[2]) * 0.42);
    const medusaSting = getBodyPlanKind(tg.bodyPlan) === 'medusa' ? Math.min(0.35, tg.tentacleCount * 0.06) : 0;
    const armorReduction = Math.max(0.28, 1 - tg.spineArmor * 0.54 - medusaSting * 0.5);
    const damage = jawPower * armorReduction;

    prey.health -= damage;
    prey.damageFlash = 1.0;

    // Spine & medusa nematocyst recoil cost for predator attacking defended prey
    if (tg.spineArmor > 0.28 || medusaSting > 0.12) {
      predator.energy = Math.max(1, predator.energy - (tg.spineArmor * 9.5 + medusaSting * 14));
    }

    // Realistic trophic energy assimilation from bite (+ bonus on kill)
    let gained = damage * 0.96;
    if (prey.health <= 0) {
      gained += 14 + prey.energy * 0.3;
      predator.kills++;
    }
    predator.energy = Math.min(predator.maxEnergy, predator.energy + gained);
    predator.foodConsumed += gained * 0.01;

    // Release alarm pheromone burst & predation shock ripple
    this.recordFoodWebEdge(predator.speciesId, prey.speciesId, 'predation', prey.health <= 0 ? 1.5 : 0.45);
    this.fluid.addPheromoneB(prey.x, prey.y, 0.72, 34);
    this.pushPulse(prey.x, prey.y, 32, 12, 'bite');
    this.pendingEvents.push({
      type: 'predation',
      x: prey.x,
      y: prey.y,
      hue: pg.hue,
      intensity: clamp(damage / 45, 0.25, 1),
    });
  }

  private reproduce(parentA: Creature, parentB: Creature | null): Creature | null {
    const gA = parentA.genome;
    const tail = parentA.segments[parentA.segments.length - 1];
    const spawnX = clamp(tail.x + this.rng.gaussian(0, 6), 28, WORLD_WIDTH - 28);
    const spawnY = clamp(tail.y + this.rng.gaussian(0, 6), 28, WORLD_HEIGHT - 28);
    if (this.fluid.isSolidWorld(spawnX, spawnY)) return null;

    const baseGenome = parentB ? crossoverGenome(gA, parentB.genome, this.rng) : cloneGenome(gA);
    const childGenome = mutateGenome(baseGenome, this.config.mutationRate, this.rng);

    const nextGen = Math.max(parentA.generation, parentB?.generation ?? parentA.generation) + 1;
    if (nextGen > this.maxGeneration) this.maxGeneration = nextGen;

    const { speciesId, speciated } = this.taxonomy.classifyOffspring(
      childGenome,
      parentA.speciesId,
      this.tick,
      nextGen
    );

    const child = this.createCreatureObject(
      childGenome,
      spawnX,
      spawnY,
      speciesId,
      parentA.id,
      nextGen
    );

    // Conserve energy across parent(s) and offspring (predators carry longer gestation cooldown)
    const predCooldown = gA.trophic > 0.65 ? 5.2 : 3.4;
    if (parentB) {
      const shareA = parentA.energy * 0.26;
      const shareB = parentB.energy * 0.26;
      parentA.energy -= shareA;
      parentB.energy -= shareB;
      child.energy = clamp(shareA + shareB, 25, child.maxEnergy);
      parentA.mateCooldown = predCooldown;
      parentB.mateCooldown = parentB.genome.trophic > 0.65 ? 5.2 : 3.4;
      parentA.courtshipTargetId = null;
      parentA.courtshipGlow = 0;
      parentB.courtshipTargetId = null;
      parentB.courtshipGlow = 0;
      parentA.offspringCount++;
      parentB.offspringCount++;
    } else {
      const share = parentA.energy * gA.offspringShare;
      parentA.energy -= share;
      child.energy = clamp(share * 0.92, 24, child.maxEnergy);
      parentA.mateCooldown = predCooldown;
      parentA.offspringCount++;
    }

    child.vx = parentA.vx * 0.6 + this.rng.gaussian(0, 12);
    child.vy = parentA.vy * 0.6 + this.rng.gaussian(0, 12);
    child.angle = wrapAngle(parentA.angle + this.rng.range(-0.6, 0.6));
    this.updateSegments(child);

    if (speciated) {
      this.pushPulse(spawnX, spawnY, 68, childGenome.hue, 'speciation');
      this.pendingEvents.push({
        type: 'speciation',
        x: spawnX,
        y: spawnY,
        hue: childGenome.hue,
        intensity: 1.0,
      });
    } else {
      this.pushPulse(spawnX, spawnY, 26, childGenome.hue, 'birth');
      this.pendingEvents.push({
        type: 'birth',
        x: spawnX,
        y: spawnY,
        hue: childGenome.hue,
        intensity: 0.45,
      });
    }

    return child;
  }

  private createCreatureObject(
    genome: Genome,
    x: number,
    y: number,
    speciesId: number,
    parentId: number | null,
    generation: number
  ): Creature {
    const angle = this.rng.range(-Math.PI, Math.PI);
    const maxEnergy = Math.max(genome.reproEnergy * 1.28, 120 + genome.bodyScale * 65);
    const maxHealth = 52 + genome.bodyScale * 38 + genome.spineArmor * 26;
    const lifespan = 110 + genome.bodyScale * 68 + this.rng.range(-15, 25);

    const trailX = new Float32Array(TRAIL_CAPACITY);
    const trailY = new Float32Array(TRAIL_CAPACITY);
    trailX[0] = x;
    trailY[0] = y;

    return {
      id: this.nextCreatureId++,
      speciesId,
      parentId,
      generation,
      birthTick: this.tick,
      age: 0,
      lifespan,
      x,
      y,
      vx: Math.cos(angle) * 14,
      vy: Math.sin(angle) * 14,
      angle,
      angularVel: 0,
      segments: this.buildSegments(x, y, angle, genome),
      trailX,
      trailY,
      trailHead: 1,
      trailCount: 1,
      phase: this.rng.range(0, Math.PI * 2),
      swimDrive: 0.4,
      turnDrive: 0,
      energy: maxEnergy * 0.62,
      maxEnergy,
      health: maxHealth,
      maxHealth,
      biolumFlash: 0.2 * genome.photophore,
      biteCooldown: 0,
      mateCooldown: 2.0,
      mutagenGlow: 0,
      damageFlash: 0,
      courtshipTargetId: null,
      courtshipGlow: 0,
      draftingFactor: 0,
      symbiontPartnerId: null,
      symbiontRole: 'none',
      symbiosisGlow: 0,
      symbiosisCount: 0,
      acousticCooldown: this.rng.range(0.6, 3.8),
      acousticGlow: 0,
      acousticState: 'none',
      brainState: new Float32Array(genome.brain.hiddenCount),
      lastInputs: new Float32Array(BRAIN_INPUTS),
      lastOutputs: new Float32Array(BRAIN_OUTPUTS),
      visionLeftFood: 0,
      visionRightFood: 0,
      visionLeftThreat: 0,
      visionRightThreat: 0,
      localTemp: this.config.ambientTemp,
      localNutrient: 0.4,
      localSalinity: this.config.ambientSalinity,
      localFluidRelX: 0,
      localFluidRelY: 0,
      offspringCount: 0,
      kills: 0,
      foodConsumed: 0,
      distanceTraveled: 0,
      genome,
    };
  }

  private buildSegments(x: number, y: number, angle: number, g: Genome): BodySegment[] {
    const count = g.segmentCount;
    const baseRadius = 5.4 * g.bodyScale * Math.sqrt(g.aspectRatio);
    const spacing = 5.2 * g.bodyScale / Math.sqrt(g.aspectRatio);
    const segs: BodySegment[] = [];
    const backX = -Math.cos(angle);
    const backY = -Math.sin(angle);

    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0;
      // Head slightly narrower than mid-thorax, tapering organically toward tail
      const profile = i === 0 ? 0.92 : 1.04 - t * (1 - g.taper);
      segs.push({
        x: x + backX * spacing * i,
        y: y + backY * spacing * i,
        angle,
        radius: Math.max(2.1, baseRadius * profile),
      });
    }
    return segs;
  }

  private updateSegments(c: Creature): void {
    const g = c.genome;
    const segs = c.segments;
    const spacing = (5.2 * g.bodyScale) / Math.sqrt(g.aspectRatio);

    segs[0].x = c.x;
    segs[0].y = c.y;
    segs[0].angle = c.angle;

    for (let i = 1; i < segs.length; i++) {
      const prev = segs[i - 1];
      const cur = segs[i];
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const targetAngle = Math.atan2(-dy, -dx);

      // Traveling swimming wave + steering curvature along articulated spine
      const waveAmp = (0.14 + 0.24 * c.swimDrive) * (0.4 + 0.6 * (i / segs.length));
      const wave = Math.sin(c.phase - i * 0.92) * waveAmp - c.turnDrive * 0.14;
      const desiredBack = wrapAngle(prev.angle + Math.PI + wave);

      // Blend physical trailing follow with muscular spine curvature
      const followBack = Math.atan2(dy, dx);
      const diff = wrapAngle(desiredBack - followBack);
      const segBack = wrapAngle(followBack + diff * 0.34);

      cur.x = prev.x + Math.cos(segBack) * spacing;
      cur.y = prev.y + Math.sin(segBack) * spacing;
      cur.angle = wrapAngle(segBack + Math.PI);
      // Keep finite
      if (!Number.isFinite(targetAngle)) cur.angle = prev.angle;
    }
  }

  private seedPioneerSpore(): void {
    for (let attempt = 0; attempt < 20; attempt++) {
      const x = this.rng.range(90, WORLD_WIDTH - 90);
      const y = this.rng.range(90, WORLD_HEIGHT - 90);
      if (this.fluid.isSolidWorld(x, y)) continue;
      const archetype = this.config.sunlight < 0.2 ? 'thermophile' : 'grazer';
      const g = createArchetypeGenome(archetype, this.rng);
      this.spawnGenome(g, x, y, 'spontaneous pioneer spore');
      break;
    }
  }

  /** Revive an extinct or living clade directly from its preserved founder genome. */
  reviveClade(cladeId: number, x: number, y: number): Creature | null {
    const clade = this.taxonomy.clades.get(cladeId);
    if (!clade || this.creatures.length >= MAX_CREATURES_CAP) return null;
    const cx = clamp(x, 30, WORLD_WIDTH - 30);
    const cy = clamp(y, 30, WORLD_HEIGHT - 30);
    if (this.fluid.isSolidWorld(cx, cy)) return null;

    const wasExtinct = clade.livingCount === 0;
    this.taxonomy.recordBirthInExisting(clade.id, Math.max(clade.generation, this.maxGeneration));
    const creature = this.createCreatureObject(
      cloneGenome(clade.founderGenome),
      cx,
      cy,
      clade.id,
      null,
      Math.max(clade.generation, this.maxGeneration)
    );
    creature.energy = creature.maxEnergy * 0.82;
    this.creatures.push(creature);
    this.pushPulse(cx, cy, 48, clade.hue, wasExtinct ? 'speciation' : 'birth');
    this.pendingEvents.push({
      type: wasExtinct ? 'speciation' : 'birth',
      x: cx,
      y: cy,
      hue: clade.hue,
      intensity: 0.8,
    });
    this.taxonomy.addNote(
      this.tick,
      this.maxGeneration,
      'intervention',
      wasExtinct
        ? `Revived extinct fossil ${clade.name} from paleontological archive`
        : `Reintroduced founder specimen of ${clade.name}`,
      clade.id
    );
    return creature;
  }

  /** Gently shift a creature overlapping newly accreted coral crust to the nearest open neighbor cell. */
  private nudgeCreatureOutOfSolid(c: Creature): void {
    const stepX = this.fluid.cellW;
    const stepY = this.fluid.cellH;
    for (let ring = 1; ring <= 4; ring++) {
      for (let d = 0; d < 8; d++) {
        const ang = (d * Math.PI) / 4;
        const nx = clamp(c.x + Math.cos(ang) * stepX * ring, 26, WORLD_WIDTH - 26);
        const ny = clamp(c.y + Math.sin(ang) * stepY * ring, 26, WORLD_HEIGHT - 26);
        if (!this.fluid.isSolidWorld(nx, ny)) {
          c.x = nx;
          c.y = ny;
          this.updateSegments(c);
          return;
        }
      }
    }
  }

  private pushPulse(
    x: number,
    y: number,
    maxRadius: number,
    hue: number,
    kind: VisualPulse['kind'],
    angle?: number
  ): void {
    if (this.pulses.length > 56) this.pulses.shift();
    this.pulses.push({
      x,
      y,
      radius: kind === 'jetpulse' ? 3 : 4,
      maxRadius,
      hue,
      alpha: kind === 'speciation' ? 0.95 : kind === 'jetpulse' ? 0.56 : 0.72,
      kind,
      angle,
    });
  }

  private recordTelemetry(): void {
    const n = this.creatures.length;
    let photo = 0;
    let omni = 0;
    let pred = 0;
    let sumSpeed = 0;
    let sumSize = 0;
    let sumArmor = 0;
    let sumBrain = 0;
    let sumTemp = 0;

    const counts = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const c = this.creatures[i];
      const guild = getTrophicGuild(c.genome.trophic);
      if (guild === 'phototroph') photo++;
      else if (guild === 'predator') pred++;
      else omni++;

      sumSpeed += Math.hypot(c.vx, c.vy);
      sumSize += c.genome.bodyScale;
      sumArmor += c.genome.spineArmor;
      sumBrain += c.genome.brain.hiddenCount;
      sumTemp += c.genome.preferredTemp;

      counts.set(c.speciesId, (counts.get(c.speciesId) ?? 0) + 1);
    }

    // Shannon diversity index H' = -sum(p_i * ln(p_i))
    let shannon = 0;
    if (n > 0) {
      for (const cnt of counts.values()) {
        const p = cnt / n;
        if (p > 0) shannon -= p * Math.log(p);
      }
    }

    this.telemetry.push({
      tick: this.tick,
      totalPop: n,
      phototrophs: photo,
      omnivores: omni,
      predators: pred,
      speciesCount: counts.size,
      shannonDiversity: shannon,
      meanSpeed: n > 0 ? sumSpeed / n : 0,
      meanSize: n > 0 ? sumSize / n : 0,
      meanArmor: n > 0 ? sumArmor / n : 0,
      meanBrainSize: n > 0 ? sumBrain / n : 0,
      meanTempPref: n > 0 ? sumTemp / n : 0,
      meanNutrients: this.fluid.meanNutrients,
      reefCoveragePct: this.fluid.computeReefCoveragePct(),
      meanSalinity: this.fluid.meanSalinity,
      haloclineContrast: this.fluid.haloclineContrast,
      dslDepth: this.getDslSnapshot().meanDepthNorm,
    });

    if (this.telemetry.length > 240) {
      this.telemetry.shift();
    }

    // Decay and prune rolling Food-Web interaction edges so readout reflects live ecology
    for (const [key, rec] of this.foodWebEdges.entries()) {
      rec.weight *= 0.94;
      const src = this.taxonomy.clades.get(rec.sourceId);
      const tgt = this.taxonomy.clades.get(rec.targetId);
      if (
        rec.weight < 0.12 ||
        this.tick - rec.lastTick > 900 ||
        !src ||
        !tgt ||
        (src.livingCount === 0 && tgt.livingCount === 0)
      ) {
        this.foodWebEdges.delete(key);
      }
    }

    // Evaluate evolutionary challenges so completions persist immediately across ticks
    this.getChallenges();

    // Auto-capture periodic Biosphere Time Machine keyframes
    if (!this.suppressEpochAutoCapture && this.tick - this.lastEpochCaptureTick >= 180) {
      this.captureEpoch();
    }

    // Evaluate macro-ecological transitions and record naturalist bulletins
    const dslSnap = this.config.diurnalCycle ? this.getDslSnapshot() : null;
    const bulletin = this.ecology.evaluate(
      this.tick,
      this.maxGeneration,
      this.telemetry,
      this.taxonomy,
      this.creatures,
      this.activePuzzle ? 0 : this.totalReefAccreted,
      this.activePuzzle ? 0 : this.totalReefEroded,
      dslSnap ? dslSnap.meanDepthNorm : undefined,
      dslSnap ? dslSnap.migratorCount : 0
    );
    if (bulletin) {
      this.latestBulletin = bulletin;
      this.taxonomy.addNote(
        bulletin.tick,
        bulletin.generation,
        'ecology',
        `${bulletin.title}: ${bulletin.detail}`,
        bulletin.speciesId
      );
      this.pendingEvents.push({
        type: 'ecology',
        x: WORLD_WIDTH * 0.5,
        y: WORLD_HEIGHT * 0.5,
        hue: bulletin.hue,
        intensity: 0.7,
      });
    }
  }
}
