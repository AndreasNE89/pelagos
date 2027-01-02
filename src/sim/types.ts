export const WORLD_WIDTH = 1600;
export const WORLD_HEIGHT = 900;
export const FLUID_COLS = 96;
export const FLUID_ROWS = 54;

export const BRAIN_INPUTS = 12;
export const BRAIN_OUTPUTS = 5;
export const MIN_HIDDEN = 6;
export const MAX_HIDDEN = 10;

export type OpticalMode = 'darkfield' | 'fluorescence' | 'hydrodynamics' | 'thermal' | 'halocline';

export type ToolId = 'observe' | 'stir' | 'feed' | 'rock' | 'vent' | 'jet' | 'mutagen' | 'spawn';

export type TrophicGuild = 'phototroph' | 'omnivore' | 'predator';

export type BodyPlanKind = 'polychaete' | 'pteropod' | 'medusa';

export type CurrentProfile = 'none' | 'gentle-gyre' | 'twin-vortex' | 'upwelling';

export interface BrainGenome {
  hiddenCount: number;
  /** Length: hiddenCount * BRAIN_INPUTS */
  wIn: Float32Array;
  /** Length: hiddenCount * hiddenCount */
  wRec: Float32Array;
  /** Length: BRAIN_OUTPUTS * hiddenCount */
  wOut: Float32Array;
  /** Length: hiddenCount */
  bHidden: Float32Array;
  /** Length: BRAIN_OUTPUTS */
  bOut: Float32Array;
  /** Length: hiddenCount (time constants in seconds) */
  tau: Float32Array;
}

export interface Genome {
  /** Morphogen axis: <0.34 segmented polychaete, 0.34..0.67 winged pteropod ray, >=0.67 pulsing medusa bell */
  bodyPlan: number;
  /** Sweeping lateral translucent wing/fin span (0..1) */
  wingSpan: number;
  /** Trailing sensory/stinging oral tentacles (0..6 integer) */
  tentacleCount: number;
  /** Number of articulated spine segments (2..7) */
  segmentCount: number;
  /** Overall body size multiplier (0.65..1.85) */
  bodyScale: number;
  /** Width-to-length elongation (0.55..1.6, higher = wider/rounder) */
  aspectRatio: number;
  /** Tail taper factor (0.25..0.95) */
  taper: number;
  /** Posterior flagellum propulsion whip (0..1.5) */
  flagellumLength: number;
  /** Lateral cilia/fin array density (0..1) */
  ciliaDensity: number;
  /** Defensive dorsal/lateral spines (0..1) */
  spineArmor: number;
  /** Trophic axis: 0 = phototroph grazer, 0.5 = omnivore filter, 1 = active predator */
  trophic: number;
  /** Photoreceptor sight range in world units (45..220) */
  eyeRange: number;
  /** Half field of view in radians (0.45..2.25) */
  eyeFov: number;
  /** Chemoreceptor antenna gain (0.2..2.0) */
  chemoGain: number;
  /** Bioluminescent photophore strength (0..1) */
  photophore: number;
  /** Thermal niche optimum (0.08..0.92) */
  preferredTemp: number;
  /** Thermal tolerance bandwidth (0.12..0.45) */
  tempTolerance: number;
  /** Energy threshold for reproduction (85..210) */
  reproEnergy: number;
  /** Fraction of energy invested into offspring (0.35..0.55) */
  offspringShare: number;
  /** Central pattern generator base frequency in Hz (0.8..3.2) */
  cpgFreq: number;
  /** Base pigment hue in degrees (0..360) */
  hue: number;
  /** Structural iridescence intensity (0..1) */
  iridescence: number;
  /** Translucent membrane opacity (0.35..0.85) */
  membraneAlpha: number;
  /** Continuous-time recurrent neural network */
  brain: BrainGenome;
}

export interface BodySegment {
  x: number;
  y: number;
  angle: number;
  radius: number;
}

export const TRAIL_CAPACITY = 18;

export interface Creature {
  id: number;
  speciesId: number;
  parentId: number | null;
  generation: number;
  birthTick: number;
  age: number;
  lifespan: number;

  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angularVel: number;

  segments: BodySegment[];
  /** Zero-allocation circular ring buffer for motion ribbon trails */
  trailX: Float32Array;
  trailY: Float32Array;
  trailHead: number;
  trailCount: number;
  phase: number;
  swimDrive: number;
  turnDrive: number;

  energy: number;
  maxEnergy: number;
  health: number;
  maxHealth: number;

  biolumFlash: number;
  biteCooldown: number;
  mateCooldown: number;
  mutagenGlow: number;
  damageFlash: number;
  courtshipTargetId: number | null;
  courtshipGlow: number;
  draftingFactor: number;
  symbiontPartnerId: number | null;
  symbiontRole: 'none' | 'cleaner' | 'host';
  symbiosisGlow: number;
  symbiosisCount: number;
  acousticCooldown: number;
  acousticGlow: number;
  acousticState: 'none' | 'ping' | 'chorus' | 'alert';

  /** Live neural state buffers for simulation + real-time Inspector visualization */
  brainState: Float32Array;
  lastInputs: Float32Array;
  lastOutputs: Float32Array;

  /** Sensory telemetry for eye-strip rendering */
  visionLeftFood: number;
  visionRightFood: number;
  visionLeftThreat: number;
  visionRightThreat: number;
  localTemp: number;
  localNutrient: number;
  localSalinity: number;
  localFluidRelX: number;
  localFluidRelY: number;

  offspringCount: number;
  kills: number;
  foodConsumed: number;
  distanceTraveled: number;
  genome: Genome;
}

export interface DetritusMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  energy: number;
  radius: number;
  hue: number;
  age: number;
  maxAge: number;
}

export interface HydrothermalVent {
  id: number;
  x: number;
  y: number;
  strength: number;
  radius: number;
  temperature: number;
}

export interface CurrentJet {
  id: number;
  x: number;
  y: number;
  angle: number;
  strength: number;
  radius: number;
}

export interface VisualPulse {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  hue: number;
  alpha: number;
  kind: 'birth' | 'bite' | 'mutagen' | 'speciation' | 'death' | 'jetpulse' | 'courtship' | 'symbiosis' | 'calcify';
  /** Optional orientation angle (radians) for directional pulses such as medusa vortex rings. */
  angle?: number;
}

export interface Clade {
  id: number;
  name: string;
  parentId: number | null;
  bornTick: number;
  extinctTick: number | null;
  generation: number;
  peakGeneration: number;
  hue: number;
  trophicGuild: TrophicGuild;
  founderGenome: Genome;
  peakPopulation: number;
  livingCount: number;
  totalBorn: number;
  traitNote: string;
}

export interface FieldNote {
  id: number;
  tick: number;
  generation: number;
  kind: 'speciation' | 'extinction' | 'milestone' | 'intervention' | 'ecology';
  text: string;
  speciesId?: number;
}

export type EcologyEventKind =
  | 'bloom'
  | 'radiation'
  | 'cascade'
  | 'extinction-wave'
  | 'dominance'
  | 'swarm'
  | 'symbiosis'
  | 'geomorph'
  | 'dsl';

export interface EcologicalBulletin {
  kind: EcologyEventKind;
  title: string;
  detail: string;
  tick: number;
  generation: number;
  speciesId?: number;
  hue: number;
}

export interface TelemetryPoint {
  tick: number;
  totalPop: number;
  phototrophs: number;
  omnivores: number;
  predators: number;
  speciesCount: number;
  shannonDiversity: number;
  meanSpeed: number;
  meanSize: number;
  meanArmor: number;
  meanBrainSize: number;
  meanTempPref: number;
  meanNutrients: number;
  reefCoveragePct: number;
  meanSalinity: number;
  haloclineContrast: number;
  dslDepth?: number;
}

export interface WorldRecordEntry {
  category: string;
  valueLabel: string;
  speciesName: string;
  creatureId: number;
  hue: number;
}

export interface WorldConfig {
  sunlight: number;
  diurnalCycle: boolean;
  diurnalPeriod: number;
  viscosity: number;
  vorticity: number;
  mutationRate: number;
  ventIntensity: number;
  ambientTemp: number;
  ambientSalinity: number;
  haloclineStrength: number;
  nutrientRegen: number;
  carryingCapacity: number;
  westSunlightMultiplier: number;
  eastSunlightMultiplier: number;
  currentProfile: CurrentProfile;
  dynamicReefs: boolean;
  reefGrowthRate: number;
}

export type AcousticKind = 'click' | 'chirp' | 'song' | 'alarm' | 'echo';

export interface SimEvent {
  type:
    | 'birth'
    | 'speciation'
    | 'predation'
    | 'extinction'
    | 'mutagen'
    | 'medusa'
    | 'courtship'
    | 'symbiosis'
    | 'acoustic'
    | 'ecology'
    | 'objective'
    | 'puzzle-win'
    | 'puzzle-fail';
  x: number;
  y: number;
  hue: number;
  intensity: number;
  acousticKind?: AcousticKind;
  freqHz?: number;
}

export type ReefTemplateId = 'atoll' | 'venturi' | 'archipelago' | 'clear-reefs';

export interface FoodWebEdge {
  sourceSpeciesId: number;
  targetSpeciesId: number;
  sourceName: string;
  targetName: string;
  sourceHue: number;
  targetHue: number;
  kind: 'predation' | 'mutualism';
  weight: number;
  lastTick: number;
}

export interface EpochSummary {
  index: number;
  tick: number;
  generation: number;
  totalPop: number;
  speciesCount: number;
  phototrophs: number;
  omnivores: number;
  predators: number;
  topSpeciesName: string;
  topSpeciesHue: number;
  label: string;
}

export interface EpochKeyframe extends EpochSummary {
  snapshot: WorldSnapshotV1;
}

export interface ChallengeStatus {
  id: string;
  title: string;
  description: string;
  progress: number;
  progressLabel: string;
  completed: boolean;
  hue: number;
}

export interface SimPerfStats {
  fps: number;
  simMsPerTick: number;
  mode: 'worker' | 'main';
  pendingFrames: number;
}

export type PuzzleZoneKind = 'sanctuary' | 'thermal' | 'nutrient' | 'acoustic' | 'hazard';

export interface PuzzleZone {
  id: string;
  label: string;
  kind: PuzzleZoneKind;
  x: number;
  y: number;
  radius: number;
  readout?: string;
  progress?: number;
}

export interface PuzzleObjectiveView {
  id: string;
  label: string;
  progress: number;
  progressLabel: string;
  satisfied: boolean;
}

export type PuzzleStatus = 'playing' | 'won' | 'failed';

export interface PuzzleStatePacket {
  puzzleId: string;
  runId: number;
  index: number;
  totalPuzzles: number;
  title: string;
  subtitle: string;
  hint: string;
  status: PuzzleStatus;
  failReason: string | null;
  tick: number;
  timeLimitTicks: number;
  parTicks: number;
  parActions: number;
  actionsUsed: number;
  starsEarned: number;
  allowedTools: ToolId[];
  allowSonar: boolean;
  allowFastJump: boolean;
  toolCharges: Partial<Record<ToolId, number>>;
  objectives: PuzzleObjectiveView[];
  zones: PuzzleZone[];
  recommendedMode: OpticalMode;
  isDaily?: boolean;
  dateKey?: string;
}

export interface SavedSpecimen {
  id: string;
  label: string;
  speciesName: string;
  generation: number;
  savedAt: number;
  trophicGuild: TrophicGuild;
  genome: Genome;
  dnaCode: string;
}

export type ArchetypeId = 'grazer' | 'filter' | 'predator' | 'thermophile' | 'medusa' | 'pteropod';

export interface ScenarioDefinition {
  id: string;
  name: string;
  summary: string;
  seed: number;
  config: Partial<WorldConfig>;
  setup: (world: ScenarioWorldBuilder) => void;
}

export interface ScenarioWorldBuilder {
  addVent(x: number, y: number, strength?: number, radius?: number): void;
  addJet(x: number, y: number, angle: number, strength?: number, radius?: number): void;
  drawRockLine(x0: number, y0: number, x1: number, y1: number, radius: number): void;
  drawRockDisk(x: number, y: number, radius: number): void;
  seedNutrientBloom(x: number, y: number, amount: number, radius: number): void;
  spawnArchetype(
    archetype: ArchetypeId,
    x: number,
    y: number,
    count: number,
    spread: number
  ): void;
  spawnArmoredGrazers?(x: number, y: number, count: number, spread: number): void;
  spawnHalophiles?(x: number, y: number, count: number, spread: number): void;
  setSalinityStratification(surfaceSal: number, deepSal: number, haloclineYNorm?: number): void;
}

export interface WorldSnapshotV1 {
  version: 1;
  savedAt: number;
  scenarioId: string;
  tick: number;
  simTime: number;
  maxGeneration: number;
  config: WorldConfig;
  vents: HydrothermalVent[];
  jets: CurrentJet[];
  solidDensityB64: string;
  salinityB64?: string;
  creatures: Array<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    generation: number;
    age: number;
    energy: number;
    health: number;
    speciesName: string;
    dnaCode: string;
  }>;
}
