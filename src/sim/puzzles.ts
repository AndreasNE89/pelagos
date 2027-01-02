import { FluidField } from './fluid';
import { PRNG, clamp } from './prng';
import {
  ArchetypeId,
  Creature,
  OpticalMode,
  PuzzleObjectiveView,
  PuzzleStatePacket,
  PuzzleStatus,
  PuzzleZone,
  ScenarioWorldBuilder,
  ToolId,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  WorldConfig,
} from './types';

/**
 * Minimal world view required by puzzle setup and objective evaluation.
 * Keeps `puzzles.ts` cleanly decoupled from `PelagosWorld` circular imports.
 */
export interface PuzzleWorldRef {
  readonly fluid: FluidField;
  readonly creatures: readonly Creature[];
  readonly tick: number;
  readonly maxGeneration: number;
  readonly totalReefEchoes: number;
  readonly totalReefAccreted: number;
  readonly totalReefEroded: number;
  getLivingSpeciesCount(): number;
}

export interface PuzzleSetupHelper extends ScenarioWorldBuilder {
  /** Directly customize fluid fields or freshly spawned creatures after archetype setup. */
  setUniformNutrients(level: number): void;
  setRegionNutrients(xMin: number, xMax: number, level: number): void;
  setVerticalRegionNutrients(yMin: number, yMax: number, level: number): void;
  spawnWoundedPredators(x: number, y: number, count: number, spread: number): void;
  spawnColdThermophiles(x: number, y: number, count: number, spread: number): void;
  spawnSingleCladeFounders(archetype: ArchetypeId, x: number, y: number, count: number, spread: number): void;
}

export interface PuzzleRuntime {
  puzzleId: string;
  runId: number;
  status: PuzzleStatus;
  failReason: string | null;
  actionsUsed: number;
  starsEarned: number;
  wonTick: number | null;
  toolCharges: Partial<Record<ToolId, number>>;
  sustainTicks: Record<string, number>;
  completedObjIds: Set<string>;
}

export interface PuzzleEvalResult {
  objectives: PuzzleObjectiveView[];
  zones: PuzzleZone[];
  allComplete: boolean;
  /** Optional immediate failure condition (e.g., all protected creatures died). */
  earlyFailReason?: string;
}

export interface PuzzleDefinition {
  id: string;
  title: string;
  subtitle: string;
  hint: string;
  seed: number;
  recommendedMode: OpticalMode;
  defaultSpawnArchetype?: ArchetypeId;
  allowedTools: ToolId[];
  /** Per-tool charge limits; omit or set -1 for unlimited uses. */
  toolLimits: Partial<Record<ToolId, number>>;
  allowSonar: boolean;
  allowFastJump: boolean;
  timeLimitTicks: number;
  parTicks: number;
  parActions: number;
  config: Partial<WorldConfig>;
  zones: readonly PuzzleZone[];
  setup: (w: PuzzleSetupHelper) => void;
  evaluate: (
    world: PuzzleWorldRef,
    rt: PuzzleRuntime,
    puzzle: PuzzleDefinition,
    advanceTimers: boolean
  ) => PuzzleEvalResult;
}

// ---- Zero-allocation spatial & fluid measurement helpers ----

export function countCreaturesInZone(
  creatures: readonly Creature[],
  zx: number,
  zy: number,
  zr: number,
  predicate?: (c: Creature) => boolean
): number {
  const r2 = zr * zr;
  let count = 0;
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i];
    if (c.health <= 0) continue;
    const dx = c.x - zx;
    const dy = c.y - zy;
    if (dx * dx + dy * dy <= r2 && (!predicate || predicate(c))) {
      count++;
    }
  }
  return count;
}

export function measureZoneMeanField(
  fluid: FluidField,
  field: Float32Array,
  zx: number,
  zy: number,
  zr: number
): number {
  const r2 = zr * zr;
  const minI = Math.max(0, Math.floor((zx - zr) / fluid.cellW - 0.5));
  const maxI = Math.min(fluid.cols - 1, Math.ceil((zx + zr) / fluid.cellW - 0.5));
  const minJ = Math.max(0, Math.floor((zy - zr) / fluid.cellH - 0.5));
  const maxJ = Math.min(fluid.rows - 1, Math.ceil((zy + zr) / fluid.cellH - 0.5));
  let sum = 0;
  let samples = 0;
  for (let j = minJ; j <= maxJ; j++) {
    const wy = (j + 0.5) * fluid.cellH;
    const dy = wy - zy;
    if (dy * dy > r2) continue;
    const rowOff = j * fluid.cols;
    for (let i = minI; i <= maxI; i++) {
      const wx = (i + 0.5) * fluid.cellW;
      const dx = wx - zx;
      if (dx * dx + dy * dy <= r2 && !fluid.solid[rowOff + i]) {
        sum += field[rowOff + i];
        samples++;
      }
    }
  }
  return samples > 0 ? sum / samples : 0;
}

export function countSolidCells(fluid: FluidField): number {
  let solid = 0;
  for (let i = 0; i < fluid.solid.length; i++) {
    if (fluid.solid[i]) solid++;
  }
  return solid;
}

/** Check whether a vertical basalt wall around `wallX` has at least `minGapRows` contiguous open rows. */
export function hasCarvedPassageAtX(
  fluid: FluidField,
  wallX: number,
  minGapRows = 3
): boolean {
  const colCenter = clamp(Math.floor((wallX / WORLD_WIDTH) * fluid.cols), 1, fluid.cols - 2);
  let bestRun = 0;
  let run = 0;
  for (let j = 2; j < fluid.rows - 2; j++) {
    const rowOff = j * fluid.cols;
    const open =
      !fluid.solid[rowOff + colCenter - 1] &&
      !fluid.solid[rowOff + colCenter] &&
      !fluid.solid[rowOff + colCenter + 1];
    if (open) {
      run++;
      if (run > bestRun) bestRun = run;
    } else {
      run = 0;
    }
  }
  return bestRun >= minGapRows;
}

function advanceSustain(
  rt: PuzzleRuntime,
  key: string,
  active: boolean,
  targetTicks: number,
  advanceTimers: boolean
): number {
  const cur = rt.sustainTicks[key] ?? 0;
  if (!advanceTimers) return cur;
  const next = active ? Math.min(targetTicks, cur + 1) : Math.max(0, cur - 2);
  rt.sustainTicks[key] = next;
  return next;
}

function advanceCumulative(
  rt: PuzzleRuntime,
  key: string,
  active: boolean,
  targetTicks: number,
  advanceTimers: boolean
): number {
  const cur = rt.sustainTicks[key] ?? 0;
  if (!advanceTimers) return cur;
  const next = active ? Math.min(targetTicks, cur + 1) : cur;
  rt.sustainTicks[key] = next;
  return next;
}

// ---- 8 Handcrafted Hydrodynamic & Evolutionary Field Trials ----

export const PUZZLES: readonly PuzzleDefinition[] = [
  // TRIAL 1: Hydrodynamic Currents & Jets
  {
    id: 'current-shepherd',
    title: 'Current Shepherd',
    subtitle: 'Channel a steady current across the central strait to guide grazers into the eastern sanctuary.',
    hint: 'Select Jet (6) and drag from left to right near the center strait to sweep the western school eastward.',
    seed: 700101,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'jet', 'stir'],
    toolLimits: { jet: 2, stir: -1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 900,
    parTicks: 420,
    parActions: 1,
    config: {
      sunlight: 0.95,
      diurnalCycle: false,
      viscosity: 0.0022,
      vorticity: 1.35,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.26,
      nutrientRegen: 0.5,
      carryingCapacity: 110,
      westSunlightMultiplier: 0.85,
      eastSunlightMultiplier: 1.15,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'east-sanctuary',
        label: 'Eastern Sanctuary',
        kind: 'sanctuary',
        x: 1220,
        y: 450,
        radius: 215,
      },
    ],
    setup: (w) => {
      // Basalt strait walls framing a clean central corridor
      w.drawRockLine(760, 16, 760, 275, 26);
      w.drawRockLine(760, 625, 760, WORLD_HEIGHT - 16, 26);
      w.setUniformNutrients(0.18);
      w.seedNutrientBloom(1220, 450, 1.5, 200);
      w.spawnArchetype('grazer', 350, 450, 18, 135);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const inside = countCreaturesInZone(world.creatures, z.x, z.y, z.radius);
      const goal = 8;
      const holdGoal = 45;
      const held = advanceSustain(rt, 'sanctuary', inside >= goal, holdGoal, advanceTimers);
      const countFrac = clamp(inside / goal, 0, 1);
      const holdFrac = held / holdGoal;
      const combined = inside >= goal ? 0.65 + holdFrac * 0.35 : countFrac * 0.65;
      const done = held >= holdGoal;

      return {
        objectives: [
          {
            id: 'guide-grazers',
            label: `Guide ${goal}+ organisms into Eastern Sanctuary (hold 1.5s)`,
            progress: done ? 1 : combined,
            progressLabel: done
              ? `${inside}/${goal} locked`
              : inside >= goal
                ? `${inside}/${goal} · ${(held / 30).toFixed(1)}s`
                : `${inside} / ${goal}`,
            satisfied: done,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${inside}/${goal}`,
            progress: done ? 1 : combined,
          },
        ],
        allComplete: done,
        earlyFailReason: world.creatures.length < goal ? 'Too few living organisms remain to fill the sanctuary.' : undefined,
      };
    },
  },

  // TRIAL 2: Basalt Carving & Chemotaxis
  {
    id: 'breach-barrier',
    title: 'Breach the Barrier',
    subtitle: 'Carve a passage through the volcanic dike so trapped grazers can reach the sunlit eastern lagoon.',
    hint: 'Choose Reef (4) → Carve to open a wide central gap, then drop a Feed (3) trail through the gap to draw grazers east.',
    seed: 700202,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'rock', 'feed', 'stir'],
    toolLimits: { rock: -1, feed: 4, stir: -1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 1050,
    parTicks: 540,
    parActions: 4,
    config: {
      sunlight: 1.0,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.3,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.25,
      nutrientRegen: 0.85,
      carryingCapacity: 110,
      westSunlightMultiplier: 0.06,
      eastSunlightMultiplier: 1.35,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'east-lagoon',
        label: 'Sunlit Lagoon',
        kind: 'sanctuary',
        x: 1180,
        y: 450,
        radius: 235,
      },
    ],
    setup: (w) => {
      // Unbroken vertical basalt dike separating dark West from sunlit East
      w.drawRockLine(760, 10, 760, WORLD_HEIGHT - 10, 26);
      w.setRegionNutrients(0, 760, 0.06);
      w.setRegionNutrients(760, WORLD_WIDTH, 1.35);
      w.seedNutrientBloom(1180, 450, 1.5, 220);
      w.spawnArchetype('grazer', 460, 450, 18, 125);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const breached = hasCarvedPassageAtX(world.fluid, 760, 3);
      const inside = countCreaturesInZone(world.creatures, z.x, z.y, z.radius);
      const goal = 7;
      const holdGoal = 45;
      const held = advanceSustain(rt, 'lagoon', breached && inside >= goal, holdGoal, advanceTimers);
      const doneMigrate = held >= holdGoal;
      const migFrac = inside >= goal && breached ? 0.65 + (held / holdGoal) * 0.35 : clamp(inside / goal, 0, 1) * 0.65;

      return {
        objectives: [
          {
            id: 'carve-breach',
            label: 'Carve an open channel through the basalt barrier',
            progress: breached ? 1 : 0,
            progressLabel: breached ? 'Open' : 'Sealed',
            satisfied: breached,
          },
          {
            id: 'migrate-east',
            label: `Lead ${goal}+ organisms into the Sunlit Lagoon (hold 1.5s)`,
            progress: doneMigrate ? 1 : migFrac,
            progressLabel: doneMigrate
              ? `${inside}/${goal} locked`
              : inside >= goal && breached
                ? `${inside}/${goal} · ${(held / 30).toFixed(1)}s`
                : `${inside} / ${goal}`,
            satisfied: doneMigrate,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${inside}/${goal}`,
            progress: doneMigrate ? 1 : migFrac,
          },
        ],
        allComplete: breached && doneMigrate,
        earlyFailReason: world.creatures.length < goal ? 'Colony collapsed before reaching the sunlit lagoon.' : undefined,
      };
    },
  },

  // TRIAL 3: Hydrothermal Boussinesq Convection
  {
    id: 'abyssal-hearth',
    title: 'Abyssal Hearth',
    subtitle: 'Ignite hydrothermal vents beneath the freezing trench before the thermophile colony succumbs to the cold.',
    hint: 'Switch to Vent (5) and place 2 hydrothermal chimneys along the floor beneath the central ring. Thermal mode (4th optical tab) reveals the heat plume.',
    seed: 700303,
    recommendedMode: 'thermal',
    allowedTools: ['observe', 'vent', 'jet'],
    toolLimits: { vent: 3, jet: 2 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 840,
    parTicks: 390,
    parActions: 2,
    config: {
      sunlight: 0.0,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.5,
      mutationRate: 0.08,
      ventIntensity: 1.4,
      ambientTemp: 0.08,
      nutrientRegen: 0.02,
      carryingCapacity: 100,
      westSunlightMultiplier: 0,
      eastSunlightMultiplier: 0,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'abyssal-trench',
        label: 'Abyssal Trench ≥ 20°C',
        kind: 'thermal',
        x: 800,
        y: 470,
        radius: 215,
      },
    ],
    setup: (w) => {
      w.drawRockLine(180, WORLD_HEIGHT - 120, 360, WORLD_HEIGHT - 60, 24);
      w.drawRockLine(1240, WORLD_HEIGHT - 60, 1420, WORLD_HEIGHT - 120, 24);
      w.setUniformNutrients(0.14);
      w.spawnColdThermophiles(800, 465, 18, 130);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const meanT = measureZoneMeanField(world.fluid, world.fluid.temp, z.x, z.y, z.radius);
      const curC = Math.round(4 + meanT * 44);
      const targetTemp = 0.36; // ~20 C
      const alive = world.creatures.length;
      const aliveGoal = 12;
      const holdGoal = 60;
      const warmOk = meanT >= targetTemp;
      const held = advanceSustain(rt, 'warm', warmOk && alive >= aliveGoal, holdGoal, advanceTimers);
      const doneWarm = held >= holdGoal;
      const tempFrac = clamp((meanT - 0.08) / (targetTemp - 0.08), 0, 1);
      const prog = warmOk ? 0.65 + (held / holdGoal) * 0.35 : tempFrac * 0.65;

      return {
        objectives: [
          {
            id: 'warm-trench',
            label: 'Warm Abyssal Trench average to ≥ 20°C (hold 2.0s)',
            progress: doneWarm ? 1 : prog,
            progressLabel: doneWarm
              ? `${curC}°C locked`
              : warmOk
                ? `${curC}°C · ${(held / 30).toFixed(1)}s`
                : `${curC}°C / 20°C`,
            satisfied: doneWarm,
          },
          {
            id: 'save-colony',
            label: `Keep ≥ ${aliveGoal} thermophiles alive`,
            progress: clamp(alive / aliveGoal, 0, 1),
            progressLabel: `${alive} alive`,
            satisfied: alive >= aliveGoal,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${curC}°C`,
            progress: doneWarm ? 1 : prog,
          },
        ],
        allComplete: doneWarm && alive >= aliveGoal,
        earlyFailReason: alive < aliveGoal ? `Only ${alive} thermophiles survived the abyssal freeze.` : undefined,
      };
    },
  },

  // TRIAL 4: Defensive Reef Architecture
  {
    id: 'predator-lockdown',
    title: 'Predator Lockdown',
    subtitle: 'Seal the canyon gate before the inbound current carries apex predators into the western grazer nursery.',
    hint: 'Select Reef (4) → Build reef and quickly close the vertical gap at the center ridge. Use Stir (2) if a predator slips through first.',
    seed: 700404,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'rock', 'stir'],
    toolLimits: { rock: -1, stir: -1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 780,
    parTicks: 460,
    parActions: 3,
    config: {
      sunlight: 1.05,
      diurnalCycle: false,
      viscosity: 0.0022,
      vorticity: 1.35,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.26,
      nutrientRegen: 0.95,
      carryingCapacity: 130,
      westSunlightMultiplier: 1.15,
      eastSunlightMultiplier: 0.9,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'west-nursery',
        label: 'Western Nursery (0 Predators)',
        kind: 'sanctuary',
        x: 340,
        y: 450,
        radius: 255,
      },
    ],
    setup: (w) => {
      // Partial bulkhead with an open central gate vulnerable to incoming predators
      w.drawRockLine(660, 12, 660, 290, 26);
      w.drawRockLine(660, 610, 660, WORLD_HEIGHT - 12, 26);
      // Inbound jet sweeping predators directly toward the open gate
      w.addJet(1080, 450, Math.PI, 1.35, 76);
      w.addJet(840, 450, Math.PI, 1.1, 64);
      w.seedNutrientBloom(340, 450, 1.4, 210);
      w.spawnArchetype('grazer', 330, 450, 18, 140);
      w.spawnArchetype('predator', 980, 450, 12, 130);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const predsInside = countCreaturesInZone(
        world.creatures,
        z.x,
        z.y,
        z.radius,
        (c) => c.genome.trophic > 0.62
      );
      let grazersAlive = 0;
      for (let i = 0; i < world.creatures.length; i++) {
        if (world.creatures[i].genome.trophic < 0.45) grazersAlive++;
      }
      const grazerGoal = 12;
      const holdGoal = 360; // 12s safe containment
      const safeNow = predsInside === 0 && grazersAlive >= grazerGoal;
      const held = advanceCumulative(rt, 'safe-nursery', safeNow, holdGoal, advanceTimers);
      const done = held >= holdGoal;

      return {
        objectives: [
          {
            id: 'seal-nursery',
            label: `Hold 0 predators in Nursery & ≥ ${grazerGoal} grazers for 12s`,
            progress: done ? 1 : held / holdGoal,
            progressLabel: done
              ? 'Secured'
              : predsInside > 0
                ? `${predsInside} intruder${predsInside === 1 ? '' : 's'}!`
                : `${(held / 30).toFixed(1)}s / 12.0s`,
            satisfied: done,
          },
          {
            id: 'grazers-safe',
            label: `Protect ≥ ${grazerGoal} phototroph grazers`,
            progress: clamp(grazersAlive / grazerGoal, 0, 1),
            progressLabel: `${grazersAlive} alive`,
            satisfied: grazersAlive >= grazerGoal,
          },
        ],
        zones: [
          {
            ...z,
            kind: predsInside > 0 ? 'hazard' : 'sanctuary',
            readout: predsInside > 0 ? `${predsInside} pred` : `${(held / 30).toFixed(0)}s/12s`,
            progress: done ? 1 : held / holdGoal,
          },
        ],
        allComplete: done && grazersAlive >= grazerGoal,
        earlyFailReason: grazersAlive < grazerGoal ? 'Predators decimated the nursery grazers.' : undefined,
      };
    },
  },

  // TRIAL 5: Hydrodynamic Scalar Transport
  {
    id: 'nutrient-siphon',
    title: 'Nutrient Siphon',
    subtitle: 'No Feed tool is available — breach the mineral reservoir wall and pump its emerald plume into the barren eastern lagoon.',
    hint: 'Carve a narrow nozzle through the central basalt wall (4 → Carve), then aim 1–2 rightward Jets (6) from the glowing western vents through your opening.',
    seed: 700505,
    recommendedMode: 'fluorescence',
    allowedTools: ['observe', 'jet', 'rock', 'stir'],
    toolLimits: { jet: 3, rock: -1, stir: -1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 960,
    parTicks: 480,
    parActions: 3,
    config: {
      sunlight: 0.78,
      diurnalCycle: false,
      viscosity: 0.0018,
      vorticity: 1.45,
      mutationRate: 0.08,
      ventIntensity: 2.0,
      ambientTemp: 0.25,
      nutrientRegen: 0.0,
      carryingCapacity: 110,
      westSunlightMultiplier: 0.8,
      eastSunlightMultiplier: 0.85,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'east-siphon-lagoon',
        label: 'East Lagoon Nutrients ≥ 34%',
        kind: 'nutrient',
        x: 1100,
        y: 450,
        radius: 225,
      },
    ],
    setup: (w) => {
      // Complete basalt dam sealing the western hydrothermal nutrient reservoir from the barren east
      w.drawRockLine(720, 10, 720, WORLD_HEIGHT - 10, 26);
      w.setRegionNutrients(0, 720, 1.35);
      w.setRegionNutrients(720, WORLD_WIDTH, 0.04);
      // Twin booming mineral vents replenishing the western reservoir
      w.addVent(310, 560, 1.9, 64);
      w.addVent(490, 540, 1.9, 64);
      w.seedNutrientBloom(460, 450, 2.2, 220);
      w.spawnArchetype('pteropod', 1120, 450, 14, 145);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const meanN = measureZoneMeanField(world.fluid, world.fluid.nutrients, z.x, z.y, z.radius);
      const pct = Math.round(meanN * 100);
      const targetN = 0.34;
      const alive = world.creatures.length;
      const aliveGoal = 8;
      const holdGoal = 45;
      const richOk = meanN >= targetN;
      const held = advanceSustain(rt, 'siphon', richOk && alive >= aliveGoal, holdGoal, advanceTimers);
      const doneSiphon = held >= holdGoal;
      const baseFrac = clamp((meanN - 0.04) / (targetN - 0.04), 0, 1);
      const prog = richOk ? 0.65 + (held / holdGoal) * 0.35 : baseFrac * 0.65;

      return {
        objectives: [
          {
            id: 'pump-nutrients',
            label: 'Siphon dissolved nutrients to ≥ 34% in East Lagoon (hold 1.5s)',
            progress: doneSiphon ? 1 : prog,
            progressLabel: doneSiphon
              ? `${pct}% locked`
              : richOk
                ? `${pct}% · ${(held / 30).toFixed(1)}s`
                : `${pct}% / 34%`,
            satisfied: doneSiphon,
          },
          {
            id: 'sustain-rays',
            label: `Keep ≥ ${aliveGoal} winged rays alive`,
            progress: clamp(alive / aliveGoal, 0, 1),
            progressLabel: `${alive} alive`,
            satisfied: alive >= aliveGoal,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${pct}%`,
            progress: doneSiphon ? 1 : prog,
          },
        ],
        allComplete: doneSiphon && alive >= aliveGoal,
        earlyFailReason: alive < aliveGoal ? 'Lagoon rays starved before nutrients arrived.' : undefined,
      };
    },
  },

  // TRIAL 6: Emergent Symbiotic Mutualism
  {
    id: 'cleaning-station',
    title: 'Cleaning Station',
    subtitle: 'Introduce small agile cleaners inside the coral atoll to heal the wounded predators via cross-species symbiosis.',
    hint: 'Choose Spawn (8) → Polychaete and drop 4–6 small grazers inside the lagoon beside the wounded predators. Well-fed predators honor the cleaning truce.',
    seed: 700606,
    recommendedMode: 'darkfield',
    defaultSpawnArchetype: 'grazer',
    allowedTools: ['observe', 'spawn', 'feed', 'jet'],
    toolLimits: { spawn: 8, feed: 2, jet: 1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 900,
    parTicks: 420,
    parActions: 5,
    config: {
      sunlight: 0.9,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.3,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.26,
      nutrientRegen: 0.8,
      carryingCapacity: 110,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'cleaning-lagoon',
        label: 'Atoll Cleaning Station',
        kind: 'sanctuary',
        x: 800,
        y: 450,
        radius: 245,
      },
    ],
    setup: (w) => {
      // Sculpted coral atoll ring containing the wounded hosts
      const cx = WORLD_WIDTH * 0.5;
      const cy = WORLD_HEIGHT * 0.5;
      const rx = 295;
      const ry = 225;
      const arcs: Array<[number, number]> = [
        [0.2, Math.PI * 0.5 - 0.2],
        [Math.PI * 0.5 + 0.2, Math.PI - 0.2],
        [Math.PI + 0.2, Math.PI * 1.5 - 0.2],
        [Math.PI * 1.5 + 0.2, Math.PI * 2 - 0.2],
      ];
      for (const [a0, a1] of arcs) {
        for (let s = 0; s <= 12; s++) {
          const a = a0 + ((a1 - a0) * s) / 12;
          w.drawRockDisk(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 24);
        }
      }
      w.seedNutrientBloom(cx, cy, 1.3, 200);
      w.spawnWoundedPredators(cx, cy, 6, 130);
    },
    evaluate: (world, _rt, puzzle, _advanceTimers) => {
      const z = puzzle.zones[0];
      let totalCleanings = 0;
      let healedPredators = 0;
      let totalPredators = 0;
      for (let i = 0; i < world.creatures.length; i++) {
        const c = world.creatures[i];
        if (c.genome.trophic > 0.62) {
          totalPredators++;
          totalCleanings += c.symbiosisCount;
          if (c.health >= c.maxHealth * 0.88) healedPredators++;
        }
      }
      const cleanGoal = 4;
      const healGoal = 4;
      const cleanOk = totalCleanings >= cleanGoal;
      const healOk = healedPredators >= healGoal;
      const avgProg = (clamp(totalCleanings / cleanGoal, 0, 1) + clamp(healedPredators / healGoal, 0, 1)) * 0.5;

      return {
        objectives: [
          {
            id: 'establish-mutualism',
            label: `Log ≥ ${cleanGoal} cross-species symbiotic cleanings`,
            progress: clamp(totalCleanings / cleanGoal, 0, 1),
            progressLabel: `${totalCleanings} / ${cleanGoal}`,
            satisfied: cleanOk,
          },
          {
            id: 'heal-hosts',
            label: `Restore ≥ ${healGoal} host predators above 88% integrity`,
            progress: clamp(healedPredators / healGoal, 0, 1),
            progressLabel: `${healedPredators} / ${healGoal}`,
            satisfied: healOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${totalCleanings}/${cleanGoal} cleans`,
            progress: avgProg,
          },
        ],
        allComplete: cleanOk && healOk,
        earlyFailReason: totalPredators < healGoal ? 'Too few host predators survived.' : undefined,
      };
    },
  },

  // TRIAL 7: Bioacoustics & Basalt Reef Echoes
  {
    id: 'echoes-canyon',
    title: 'Echoes in the Canyon',
    subtitle: 'Sculpt basalt reflector walls around the open basin and emit sonar waves to bounce 10 reef echoes.',
    hint: 'Select Reef (4) → Build reef to curve basalt walls around the central circle, then press E (or click Ping sonar) inside the basin.',
    seed: 700707,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'rock', 'jet'],
    toolLimits: { rock: -1, jet: 1 },
    allowSonar: true,
    allowFastJump: false,
    timeLimitTicks: 840,
    parTicks: 330,
    parActions: 5,
    config: {
      sunlight: 0.78,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.35,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.25,
      nutrientRegen: 0.9,
      carryingCapacity: 110,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'resonance-basin',
        label: 'Resonance Basin (Build Walls + E)',
        kind: 'acoustic',
        x: 800,
        y: 450,
        radius: 265,
      },
    ],
    setup: (w) => {
      w.seedNutrientBloom(800, 450, 1.4, 240);
      w.spawnArchetype('medusa', 800, 450, 8, 175);
      w.spawnArchetype('pteropod', 800, 450, 8, 185);
    },
    evaluate: (world, _rt, puzzle, _advanceTimers) => {
      const z = puzzle.zones[0];
      const solid = countSolidCells(world.fluid);
      const solidGoal = 24;
      const echoes = world.totalReefEchoes;
      const echoGoal = 10;
      const alive = world.creatures.length;
      const wallOk = solid >= solidGoal;
      const echoOk = echoes >= echoGoal;
      const prog = (clamp(solid / solidGoal, 0, 1) * 0.35 + clamp(echoes / echoGoal, 0, 1) * 0.65);

      return {
        objectives: [
          {
            id: 'build-reflectors',
            label: 'Sculpt basalt acoustic reflector walls',
            progress: clamp(solid / solidGoal, 0, 1),
            progressLabel: wallOk ? 'Built' : `${Math.round(clamp(solid / solidGoal, 0, 1) * 100)}%`,
            satisfied: wallOk,
          },
          {
            id: 'trigger-echoes',
            label: `Register ≥ ${echoGoal} physical basalt reef echoes (press E)`,
            progress: clamp(echoes / echoGoal, 0, 1),
            progressLabel: `${echoes} / ${echoGoal}`,
            satisfied: echoOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${echoes}/${echoGoal} echoes`,
            progress: prog,
          },
        ],
        allComplete: wallOk && echoOk && alive >= 10,
        earlyFailReason: alive < 10 ? 'Too many organisms were lost during reef sculpting.' : undefined,
      };
    },
  },

  // TRIAL 8: Grand Finale — Open-Ended Evolutionary Speciation
  {
    id: 'darwins-crucible',
    title: "Darwin's Crucible",
    subtitle: 'Spark a genuine adaptive radiation from one ancestral species using mutagenesis, hydrothermal niches, and fast-forward.',
    hint: 'Fire Mutagen (7) bursts over separate groups, place a Vent (5) + Reef divider to split niches, Feed (3) generously, and use 4×/8× or +500 ticks.',
    seed: 700808,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'mutagen', 'vent', 'rock', 'feed', 'jet'],
    toolLimits: { mutagen: 4, vent: 2, rock: -1, feed: 4, jet: 2 },
    allowSonar: true,
    allowFastJump: true,
    timeLimitTicks: 2400,
    parTicks: 1100,
    parActions: 6,
    config: {
      sunlight: 1.05,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.45,
      mutationRate: 0.1, // Low baseline so passive waiting stays near 1-2 species; active UV mutagen + niche splitting radiates!
      ventIntensity: 1.25,
      ambientTemp: 0.24,
      nutrientRegen: 1.25,
      carryingCapacity: 175,
      westSunlightMultiplier: 1.15,
      eastSunlightMultiplier: 0.65,
      currentProfile: 'upwelling',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'crucible-basin',
        label: 'Adaptive Radiation Basin',
        kind: 'sanctuary',
        x: 800,
        y: 450,
        radius: 330,
      },
    ],
    setup: (w) => {
      w.seedNutrientBloom(520, 450, 1.5, 220);
      w.seedNutrientBloom(1080, 450, 1.5, 220);
      w.spawnSingleCladeFounders('filter', 800, 450, 28, 250);
    },
    evaluate: (world, _rt, puzzle, _advanceTimers) => {
      const z = puzzle.zones[0];
      const spp = world.getLivingSpeciesCount();
      const sppGoal = 5;
      const gen = world.maxGeneration;
      const genGoal = 4;
      const pop = world.creatures.length;
      const popGoal = 24;

      const sppOk = spp >= sppGoal;
      const genOk = gen >= genGoal;
      const popOk = pop >= popGoal;
      const prog =
        (clamp(spp / sppGoal, 0, 1) + clamp(gen / genGoal, 0, 1) + clamp(pop / popGoal, 0, 1)) / 3;

      return {
        objectives: [
          {
            id: 'speciate',
            label: `Evolve ≥ ${sppGoal} distinct living species simultaneously`,
            progress: clamp(spp / sppGoal, 0, 1),
            progressLabel: `${spp} / ${sppGoal} spp`,
            satisfied: sppOk,
          },
          {
            id: 'generations',
            label: `Reach Generation ${genGoal}+ with ≥ ${popGoal} organisms`,
            progress: (clamp(gen / genGoal, 0, 1) + clamp(pop / popGoal, 0, 1)) * 0.5,
            progressLabel: `Gen ${gen}/${genGoal} · ${pop} org`,
            satisfied: genOk && popOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${spp}/${sppGoal} spp · G${gen}`,
            progress: prog,
          },
        ],
        allComplete: sppOk && genOk && popOk,
        earlyFailReason: pop === 0 ? 'Ecosystem went extinct.' : undefined,
      };
    },
  },

  // TRIAL 9: Living Biogeomorphology — Coral Accretion
  {
    id: 'calcifying-reef',
    title: 'Calcifying Reef',
    subtitle: 'Reef building is locked — channel mineral-rich western plumes onto the sunlit central outcrops so biofilms calcify into new coral reef.',
    hint: 'Aim 1–2 rightward Jets (6) from the glowing western reservoir across the three central pillars, and drop Feed (3) or Vents (5) beside the outcrops to spark coral accretion.',
    seed: 700909,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'jet', 'feed', 'vent'],
    toolLimits: { jet: 2, feed: 3, vent: 2 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 1080,
    parTicks: 540,
    parActions: 4,
    config: {
      sunlight: 1.1,
      diurnalCycle: false,
      viscosity: 0.0022,
      vorticity: 1.35,
      mutationRate: 0.08,
      ventIntensity: 1.55,
      ambientTemp: 0.26,
      nutrientRegen: 0.0,
      carryingCapacity: 48,
      westSunlightMultiplier: 0.65,
      eastSunlightMultiplier: 1.25,
      currentProfile: 'none',
      dynamicReefs: true,
      reefGrowthRate: 6.0,
    },
    zones: [
      {
        id: 'coral-outcrops',
        label: 'Central Coral Outcrops (+10 cells)',
        kind: 'nutrient',
        x: 840,
        y: 450,
        radius: 255,
      },
    ],
    setup: (w) => {
      // Three sunlit volcanic coral seed pillars in the barren central strait
      w.drawRockDisk(840, 275, 28);
      w.drawRockDisk(840, 450, 30);
      w.drawRockDisk(840, 625, 28);

      // Rich calm western nutrient reservoir separated from the barren central & eastern basin
      w.setRegionNutrients(0, 440, 1.85);
      w.setRegionNutrients(440, WORLD_WIDTH, 0.02);
      w.seedNutrientBloom(280, 450, 2.2, 210);
      w.spawnArchetype('pteropod', 280, 450, 15, 130);
    },
    evaluate: (world, _rt, puzzle, _advanceTimers) => {
      const z = puzzle.zones[0];
      const accreted = world.totalReefAccreted;
      const accreteGoal = 10;
      const alive = world.creatures.length;
      const aliveGoal = 10;
      const accreteOk = accreted >= accreteGoal;
      const aliveOk = alive >= aliveGoal;
      const prog = clamp(accreted / accreteGoal, 0, 1);

      return {
        objectives: [
          {
            id: 'accrete-coral',
            label: `Accrete ≥ ${accreteGoal} new living coral reef cells around the outcrops`,
            progress: prog,
            progressLabel: `${accreted} / ${accreteGoal} cells`,
            satisfied: accreteOk,
          },
          {
            id: 'sustain-reef-life',
            label: `Sustain ≥ ${aliveGoal} living organisms`,
            progress: clamp(alive / aliveGoal, 0, 1),
            progressLabel: `${alive} alive`,
            satisfied: aliveOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `+${accreted}/${accreteGoal} reef`,
            progress: prog,
          },
        ],
        allComplete: accreteOk && aliveOk,
        earlyFailReason: alive < aliveGoal ? 'Too few organisms survived to sustain the living reef.' : undefined,
      };
    },
  },

  // TRIAL 10: Pelagic Capstone — Hydrothermal, Bioacoustic & Trophic Mastery
  {
    id: 'pelagic-capstone',
    title: 'Pelagic Capstone',
    subtitle: 'Combine every discipline: warm the abyssal trench, bounce 6 basalt reef sonar echoes, and sustain a balanced 3-species food web.',
    hint: 'Place 1–2 Vents (5) below the southern trench to pass 18°C, build basalt reflector walls (4) and press E for 6 sonar echoes, and use Feed (3) or Mutagen (7) to sustain ≥ 3 species (8+ phototrophs, 3+ predators).',
    seed: 701010,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'vent', 'rock', 'jet', 'feed', 'mutagen'],
    toolLimits: { vent: 2, rock: -1, jet: 2, feed: 3, mutagen: 2 },
    allowSonar: true,
    allowFastJump: true,
    timeLimitTicks: 1350,
    parTicks: 660,
    parActions: 6,
    config: {
      sunlight: 0.95,
      diurnalCycle: false,
      viscosity: 0.0023,
      vorticity: 1.45,
      mutationRate: 0.14,
      ventIntensity: 1.45,
      ambientTemp: 0.12,
      nutrientRegen: 0.85,
      carryingCapacity: 155,
      westSunlightMultiplier: 1.05,
      eastSunlightMultiplier: 0.95,
      currentProfile: 'gentle-gyre',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'capstone-trench',
        label: 'Abyssal Trench ≥ 18°C',
        kind: 'thermal',
        x: 800,
        y: 590,
        radius: 205,
      },
    ],
    setup: (w) => {
      w.seedNutrientBloom(460, 330, 1.4, 210);
      w.seedNutrientBloom(1140, 330, 1.4, 210);
      w.spawnArchetype('grazer', 460, 330, 15, 150);
      w.spawnArchetype('pteropod', 1140, 330, 11, 150);
      w.spawnArchetype('predator', 800, 310, 6, 175);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const meanT = measureZoneMeanField(world.fluid, world.fluid.temp, z.x, z.y, z.radius);
      const curC = Math.round(4 + meanT * 44);
      const targetTemp = 0.32; // ~18 C
      const warmNow = meanT >= targetTemp;
      const holdGoal = 45;
      const held = advanceSustain(rt, 'capstone-warm', warmNow, holdGoal, advanceTimers);
      const warmOk = held >= holdGoal;
      const tempFrac = clamp((meanT - 0.12) / (targetTemp - 0.12), 0, 1);
      const warmProg = warmNow ? 0.65 + (held / holdGoal) * 0.35 : tempFrac * 0.65;

      const echoes = world.totalReefEchoes;
      const echoGoal = 6;
      const echoOk = echoes >= echoGoal;

      const spp = world.getLivingSpeciesCount();
      let phototrophs = 0;
      let predators = 0;
      for (let i = 0; i < world.creatures.length; i++) {
        const t = world.creatures[i].genome.trophic;
        if (t < 0.35) phototrophs++;
        else if (t >= 0.67) predators++;
      }
      const sppGoal = 3;
      const photoGoal = 8;
      const predGoal = 3;
      const webOk = spp >= sppGoal && phototrophs >= photoGoal && predators >= predGoal;
      const webProg =
        (clamp(spp / sppGoal, 0, 1) +
          clamp(phototrophs / photoGoal, 0, 1) +
          clamp(predators / predGoal, 0, 1)) /
        3;

      return {
        objectives: [
          {
            id: 'capstone-heat',
            label: 'Warm Abyssal Trench average to ≥ 18°C (hold 1.5s)',
            progress: warmOk ? 1 : warmProg,
            progressLabel: warmOk
              ? `${curC}°C locked`
              : warmNow
                ? `${curC}°C · ${(held / 30).toFixed(1)}s`
                : `${curC}°C / 18°C`,
            satisfied: warmOk,
          },
          {
            id: 'capstone-echoes',
            label: `Register ≥ ${echoGoal} physical basalt reef sonar echoes (press E)`,
            progress: clamp(echoes / echoGoal, 0, 1),
            progressLabel: `${echoes} / ${echoGoal}`,
            satisfied: echoOk,
          },
          {
            id: 'capstone-web',
            label: `Sustain ≥ ${sppGoal} species (${photoGoal}+ phototrophs, ${predGoal}+ predators)`,
            progress: webProg,
            progressLabel: `${spp} spp · ${phototrophs}P/${predators}H`,
            satisfied: webOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${curC}°C · ${echoes}/${echoGoal} echoes`,
            progress: warmOk ? 1 : warmProg,
          },
        ],
        allComplete: warmOk && echoOk && webOk,
        earlyFailReason: world.creatures.length === 0 ? 'Ecosystem went extinct.' : undefined,
      };
    },
  },

  // TRIAL 11: Thermohaline Stratification & Halocline Overturn
  {
    id: 'halocline-crossing',
    title: 'Halocline Crossing',
    subtitle: 'A dense hypersaline brine layer traps all mineral nutrients along the abyssal floor — ignite deep vents and lift plumes to overturn the halocline.',
    hint: 'Switch to Salinity mode to see the sharp halocline. Place 2 Vents (5) along the deep floor and aim 1–2 upward Jets (6) to punch nutrient-rich brine into the Upper Sanctuary.',
    seed: 701111,
    recommendedMode: 'halocline',
    allowedTools: ['observe', 'vent', 'jet', 'stir'],
    toolLimits: { vent: 2, jet: 2, stir: -1 },
    allowSonar: false,
    allowFastJump: false,
    timeLimitTicks: 960,
    parTicks: 480,
    parActions: 4,
    config: {
      sunlight: 0.68,
      diurnalCycle: false,
      viscosity: 0.002,
      vorticity: 1.4,
      mutationRate: 0.08,
      ventIntensity: 1.65,
      ambientTemp: 0.24,
      ambientSalinity: 0.5,
      haloclineStrength: 0.25,
      nutrientRegen: 0.0,
      carryingCapacity: 110,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'upper-sanctuary',
        label: 'Upper Sanctuary Nutrients ≥ 28%',
        kind: 'nutrient',
        x: 800,
        y: 250,
        radius: 215,
      },
    ],
    setup: (w) => {
      // Sharp halocline locks rich nutrients inside the deep hypersaline floor pool
      w.setSalinityStratification(0.24, 0.88, 0.56);
      w.setVerticalRegionNutrients(0, 520, 0.04);
      w.setVerticalRegionNutrients(520, WORLD_HEIGHT, 1.85);
      w.seedNutrientBloom(800, 725, 2.2, 250);
      w.seedNutrientBloom(500, 735, 1.8, 185);
      w.seedNutrientBloom(1100, 735, 1.8, 185);
      w.spawnArchetype('grazer', 800, 230, 18, 220);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const z = puzzle.zones[0];
      const contrast = Math.max(0, world.fluid.haloclineContrast);
      const contrastPsu = Math.round(contrast * 60);
      const targetContrast = 0.28;
      const mixedNow = contrast <= targetContrast;
      const holdGoal = 45;
      const mixHeld = advanceSustain(rt, 'overturn', mixedNow, holdGoal, advanceTimers);
      const mixOk = mixHeld >= holdGoal;
      const mixBase = clamp((0.62 - contrast) / (0.62 - targetContrast), 0, 1);
      const mixProg = mixedNow ? 0.65 + (mixHeld / holdGoal) * 0.35 : mixBase * 0.65;

      const meanN = measureZoneMeanField(world.fluid, world.fluid.nutrients, z.x, z.y, z.radius);
      const pct = Math.round(meanN * 100);
      const targetN = 0.28;
      const richNow = meanN >= targetN;
      const nutHeld = advanceSustain(rt, 'upwell', richNow, holdGoal, advanceTimers);
      const nutOk = nutHeld >= holdGoal;
      const nutBase = clamp((meanN - 0.04) / (targetN - 0.04), 0, 1);
      const nutProg = richNow ? 0.65 + (nutHeld / holdGoal) * 0.35 : nutBase * 0.65;

      const alive = world.creatures.length;
      const aliveGoal = 10;
      const aliveOk = alive >= aliveGoal;

      return {
        objectives: [
          {
            id: 'overturn-halocline',
            label: 'Overturn halocline contrast to ≤ 17 PSU (hold 1.5s)',
            progress: mixOk ? 1 : mixProg,
            progressLabel: mixOk
              ? `${contrastPsu} PSU locked`
              : mixedNow
                ? `${contrastPsu} PSU · ${(mixHeld / 30).toFixed(1)}s`
                : `Δ${contrastPsu} / ≤17 PSU`,
            satisfied: mixOk,
          },
          {
            id: 'lift-nutrients',
            label: 'Lift Upper Sanctuary nutrients to ≥ 28% (hold 1.5s)',
            progress: nutOk ? 1 : nutProg,
            progressLabel: nutOk
              ? `${pct}% locked`
              : richNow
                ? `${pct}% · ${(nutHeld / 30).toFixed(1)}s`
                : `${pct}% / 28%`,
            satisfied: nutOk,
          },
          {
            id: 'sustain-surface',
            label: `Keep ≥ ${aliveGoal} organisms alive`,
            progress: clamp(alive / aliveGoal, 0, 1),
            progressLabel: `${alive} alive`,
            satisfied: aliveOk,
          },
        ],
        zones: [
          {
            ...z,
            readout: `${pct}% · Δ${contrastPsu} PSU`,
            progress: nutOk ? 1 : nutProg,
          },
        ],
        allComplete: mixOk && nutOk && aliveOk,
        earlyFailReason: alive < aliveGoal ? 'Surface colony collapsed above the brine barrier.' : undefined,
      };
    },
  },
  {
    id: 'scattering-layer',
    title: 'Scattering Layer',
    subtitle: 'Guide a migrating bioluminescent layer through a twilight ridge while mapping its echoes.',
    hint: 'Place eastward upwelling Jets above the central basalt ridge, Feed the Eastern Photic Sanctuary (1260, 215), and press E to ping echoes off the acoustic shelves.',
    seed: 20270912,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'jet', 'feed'],
    toolLimits: { jet: 4, feed: 3 },
    allowSonar: true,
    allowFastJump: false,
    timeLimitTicks: 2400,
    parTicks: 660,
    parActions: 4,
    config: {
      sunlight: 1.05,
      diurnalCycle: true,
      diurnalPeriod: 900,
      viscosity: 0.0022,
      vorticity: 1.4,
      mutationRate: 0.08,
      ventIntensity: 0.9,
      ambientTemp: 0.24,
      nutrientRegen: 0.55,
      carryingCapacity: 150,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.1,
      currentProfile: 'none',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'photic-sanctuary',
        label: 'Photic Sanctuary',
        x: 1260,
        y: 215,
        radius: 145,
        kind: 'sanctuary',
        readout: '0/7 migrators',
        progress: 0,
      },
      {
        id: 'echo-shelf',
        label: 'Acoustic Ridge',
        x: 760,
        y: 445,
        radius: 115,
        kind: 'acoustic',
        readout: '0/6 echoes',
        progress: 0,
      },
    ],
    setup: (w) => {
      w.setUniformNutrients(0.14);
      // Slanted acoustic basalt ridge deflecting passive vertical ascent westward
      w.drawRockLine(430, 445, 700, 435, 24);
      w.drawRockLine(860, 455, 1180, 385, 24);
      w.drawRockDisk(1196, 380, 22);
      w.addVent(520, WORLD_HEIGHT - 110, 0.95, 50);

      // Deep scattering layer community starting in the western/central twilight floor
      w.seedNutrientBloom(520, 680, 1.35, 190);
      w.spawnArchetype('pteropod', 520, 640, 14, 155);
      w.spawnArchetype('medusa', 680, 665, 12, 160);
      w.spawnArchetype('grazer', 440, 595, 8, 130);
    },
    evaluate: (world, rt, puzzle, advanceTimers) => {
      const zSanct = puzzle.zones[0];
      const zEcho = puzzle.zones[1];

      const migratorCount = countCreaturesInZone(
        world.creatures,
        zSanct.x,
        zSanct.y,
        zSanct.radius,
        (c) => c.genome.photophore >= 0.42 && c.genome.trophic < 0.65
      );
      const migratorGoal = 7;
      const holdGoal = 45;
      const arrivedNow = migratorCount >= migratorGoal;
      const held = advanceSustain(rt, 'dsl-arrive', arrivedNow, holdGoal, advanceTimers);
      const arriveOk = held >= holdGoal;
      const arriveBase = clamp(migratorCount / migratorGoal, 0, 1);
      const arriveProg = arrivedNow ? 0.65 + (held / holdGoal) * 0.35 : arriveBase * 0.65;

      const echoes = world.totalReefEchoes;
      const echoGoal = 6;
      const echoOk = echoes >= echoGoal;
      const echoProg = clamp(echoes / echoGoal, 0, 1);

      const alive = world.creatures.length;
      const aliveGoal = 12;
      const aliveOk = alive >= aliveGoal;

      return {
        objectives: [
          {
            id: 'dsl-echoes',
            label: `Register ≥ ${echoGoal} acoustic ridge echoes (press E)`,
            progress: echoProg,
            progressLabel: `${echoes} / ${echoGoal}`,
            satisfied: echoOk,
          },
          {
            id: 'dsl-sanctuary',
            label: `Guide ≥ ${migratorGoal} migrators to Photic Sanctuary (hold 1.5s)`,
            progress: arriveOk ? 1 : arriveProg,
            progressLabel: arriveOk
              ? `${migratorCount} locked`
              : arrivedNow
                ? `${migratorCount} · ${(held / 30).toFixed(1)}s`
                : `${migratorCount} / ${migratorGoal}`,
            satisfied: arriveOk,
          },
          {
            id: 'dsl-survive',
            label: `Keep ≥ ${aliveGoal} organisms alive`,
            progress: clamp(alive / aliveGoal, 0, 1),
            progressLabel: `${alive} alive`,
            satisfied: aliveOk,
          },
        ],
        zones: [
          {
            ...zSanct,
            readout: `${migratorCount}/${migratorGoal} migrators`,
            progress: arriveOk ? 1 : arriveProg,
          },
          {
            ...zEcho,
            readout: `${echoes}/${echoGoal} echoes`,
            progress: echoProg,
          },
        ],
        allComplete: echoOk && arriveOk && aliveOk,
        earlyFailReason: alive < aliveGoal ? 'The twilight scattering layer collapsed.' : undefined,
      };
    },
  },
];

// ---- Deterministic Daily Procedural Field Trials ----

const DAILY_ID_RE = /^daily-(\d{4})-(\d{2})-(\d{2})$/;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function formatLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeDateKey(dateKey?: string): { key: string; dayIndex: number } {
  if (dateKey) {
    const m = DATE_KEY_RE.exec(dateKey);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const da = Number(m[3]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        const utcMs = Date.UTC(y, mo - 1, da);
        const check = new Date(utcMs);
        if (
          check.getUTCFullYear() === y &&
          check.getUTCMonth() === mo - 1 &&
          check.getUTCDate() === da
        ) {
          return { key: dateKey, dayIndex: Math.floor(utcMs / 86_400_000) };
        }
      }
    }
  }
  const today = formatLocalDateKey();
  const m = DATE_KEY_RE.exec(today)!;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return { key: today, dayIndex: Math.floor(utcMs / 86_400_000) };
}

function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 1;
}

export function isDailyPuzzleId(id: string): boolean {
  return DAILY_ID_RE.test(id);
}

/**
 * Synthesize a deterministic bespoke Daily Procedural Field Trial for `dateKey` (`YYYY-MM-DD`).
 * Rotates cleanly across 4 calibrated archetypes (Current Channel, Abyssal Thermal,
 * Halocline Overturn, Echo Basin) so consecutive dates cover every discipline.
 */
export function getDailyPuzzle(dateKey?: string): PuzzleDefinition {
  const { key, dayIndex } = normalizeDateKey(dateKey);
  const id = `daily-${key}`;
  const seed = fnv1a32(`pelagos-daily-v1:${key}`);
  const rng = new PRNG(seed);
  const templateIdx = ((dayIndex % 4) + 4) % 4;

  if (templateIdx === 0) {
    // Archetype 0: Procedural Current Channel
    const wallX = Math.round(rng.range(720, 820));
    const gapY = Math.round(rng.range(300, 600));
    const gapHalf = 145;
    const zx = Math.round(rng.range(1150, 1250));
    const zy = Math.round(clamp(gapY + rng.range(-55, 55), 250, 650));
    const goal = 8;
    const holdGoal = 45;
    return {
      id,
      title: 'Current Channel',
      subtitle: 'Channel a steady directional current through today’s basalt strait to shepherd grazers into the eastern sanctuary.',
      hint: 'Place 1–2 rightward Jets (6) aligned with the open canyon gap to sweep the western school cleanly into the target ring.',
      seed,
      recommendedMode: 'darkfield',
      allowedTools: ['observe', 'jet', 'stir'],
      toolLimits: { jet: 2, stir: -1 },
      allowSonar: false,
      allowFastJump: false,
      timeLimitTicks: 900,
      parTicks: 450,
      parActions: 2,
      config: {
        sunlight: 0.95,
        diurnalCycle: false,
        viscosity: 0.0022,
        vorticity: 1.35,
        mutationRate: 0.08,
        ventIntensity: 0,
        ambientTemp: 0.26,
        ambientSalinity: 0.5,
        haloclineStrength: 0,
        nutrientRegen: 0.5,
        carryingCapacity: 110,
        westSunlightMultiplier: 0.85,
        eastSunlightMultiplier: 1.15,
        currentProfile: 'none',
        dynamicReefs: false,
      },
      zones: [
        {
          id: 'daily-sanctuary',
          label: 'Eastern Sanctuary',
          kind: 'sanctuary',
          x: zx,
          y: zy,
          radius: 215,
        },
      ],
      setup: (w) => {
        if (gapY - gapHalf > 30) {
          w.drawRockLine(wallX, 16, wallX, gapY - gapHalf, 26);
        }
        if (gapY + gapHalf < WORLD_HEIGHT - 30) {
          w.drawRockLine(wallX, gapY + gapHalf, wallX, WORLD_HEIGHT - 16, 26);
        }
        w.setUniformNutrients(0.18);
        w.seedNutrientBloom(zx, zy, 1.5, 200);
        w.spawnArchetype('grazer', Math.max(260, wallX - 410), gapY, 18, 130);
      },
      evaluate: (world, rt, puzzle, advanceTimers) => {
        const z = puzzle.zones[0];
        const inside = countCreaturesInZone(world.creatures, z.x, z.y, z.radius);
        const held = advanceSustain(rt, 'daily-sanctuary', inside >= goal, holdGoal, advanceTimers);
        const countFrac = clamp(inside / goal, 0, 1);
        const combined = inside >= goal ? 0.65 + (held / holdGoal) * 0.35 : countFrac * 0.65;
        const done = held >= holdGoal;
        return {
          objectives: [
            {
              id: 'daily-guide',
              label: `Guide ${goal}+ organisms into Eastern Sanctuary (hold 1.5s)`,
              progress: done ? 1 : combined,
              progressLabel: done
                ? `${inside}/${goal} locked`
                : inside >= goal
                  ? `${inside}/${goal} · ${(held / 30).toFixed(1)}s`
                  : `${inside} / ${goal}`,
              satisfied: done,
            },
          ],
          zones: [{ ...z, readout: `${inside}/${goal}`, progress: done ? 1 : combined }],
          allComplete: done,
          earlyFailReason: world.creatures.length < goal ? 'Too few living organisms remain.' : undefined,
        };
      },
    };
  }

  if (templateIdx === 1) {
    // Archetype 1: Procedural Abyssal Thermal
    const zx = Math.round(rng.range(640, 960));
    const zy = Math.round(rng.range(430, 500));
    const aliveGoal = 12;
    const holdGoal = 60;
    const targetTemp = 0.36;
    return {
      id,
      title: 'Abyssal Thermal',
      subtitle: 'Ignite hydrothermal vents below today’s abyssal trench before the deep thermophile school freezes.',
      hint: 'Place 2 Vents (5) along the floor directly beneath the thermal ring. Switch to Thermal mode to inspect plume lift.',
      seed,
      recommendedMode: 'thermal',
      allowedTools: ['observe', 'vent', 'jet'],
      toolLimits: { vent: 3, jet: 2 },
      allowSonar: false,
      allowFastJump: false,
      timeLimitTicks: 840,
      parTicks: 390,
      parActions: 2,
      config: {
        sunlight: 0,
        diurnalCycle: false,
        viscosity: 0.0024,
        vorticity: 1.5,
        mutationRate: 0.08,
        ventIntensity: 1.45,
        ambientTemp: 0.08,
        ambientSalinity: 0.5,
        haloclineStrength: 0,
        nutrientRegen: 0.02,
        carryingCapacity: 100,
        westSunlightMultiplier: 0,
        eastSunlightMultiplier: 0,
        currentProfile: 'none',
        dynamicReefs: false,
      },
      zones: [
        {
          id: 'daily-trench',
          label: 'Abyssal Trench ≥ 20°C',
          kind: 'thermal',
          x: zx,
          y: zy,
          radius: 215,
        },
      ],
      setup: (w) => {
        const ledgeOffset = Math.round(rng.range(310, 390));
        w.drawRockLine(
          clamp(zx - ledgeOffset - 160, 80, WORLD_WIDTH - 200),
          WORLD_HEIGHT - 125,
          clamp(zx - ledgeOffset, 180, WORLD_WIDTH - 120),
          WORLD_HEIGHT - 62,
          24
        );
        w.drawRockLine(
          clamp(zx + ledgeOffset, 120, WORLD_WIDTH - 180),
          WORLD_HEIGHT - 62,
          clamp(zx + ledgeOffset + 160, 200, WORLD_WIDTH - 80),
          WORLD_HEIGHT - 125,
          24
        );
        w.setUniformNutrients(0.14);
        w.spawnColdThermophiles(zx, zy, 18, 128);
      },
      evaluate: (world, rt, puzzle, advanceTimers) => {
        const z = puzzle.zones[0];
        const meanT = measureZoneMeanField(world.fluid, world.fluid.temp, z.x, z.y, z.radius);
        const curC = Math.round(4 + meanT * 44);
        const alive = world.creatures.length;
        const warmOk = meanT >= targetTemp;
        const held = advanceSustain(rt, 'daily-warm', warmOk && alive >= aliveGoal, holdGoal, advanceTimers);
        const doneWarm = held >= holdGoal;
        const tempFrac = clamp((meanT - 0.08) / (targetTemp - 0.08), 0, 1);
        const prog = warmOk ? 0.65 + (held / holdGoal) * 0.35 : tempFrac * 0.65;
        return {
          objectives: [
            {
              id: 'daily-warm',
              label: 'Warm Abyssal Trench average to ≥ 20°C (hold 2.0s)',
              progress: doneWarm ? 1 : prog,
              progressLabel: doneWarm
                ? `${curC}°C locked`
                : warmOk
                  ? `${curC}°C · ${(held / 30).toFixed(1)}s`
                  : `${curC}°C / 20°C`,
              satisfied: doneWarm,
            },
            {
              id: 'daily-thermo-alive',
              label: `Keep ≥ ${aliveGoal} thermophiles alive`,
              progress: clamp(alive / aliveGoal, 0, 1),
              progressLabel: `${alive} alive`,
              satisfied: alive >= aliveGoal,
            },
          ],
          zones: [{ ...z, readout: `${curC}°C`, progress: doneWarm ? 1 : prog }],
          allComplete: doneWarm && alive >= aliveGoal,
          earlyFailReason: alive < aliveGoal ? `Only ${alive} thermophiles survived the abyssal freeze.` : undefined,
        };
      },
    };
  }

  if (templateIdx === 2) {
    // Archetype 2: Procedural Halocline Overturn
    const zx = Math.round(rng.range(650, 950));
    const zy = 250;
    const haloY = Number(rng.range(0.53, 0.59).toFixed(2));
    const holdGoal = 45;
    const targetContrast = 0.28;
    const targetN = 0.26;
    const aliveGoal = 10;
    return {
      id,
      title: 'Halocline Overturn',
      subtitle: 'Break today’s deep brine stratification and upwell trapped floor nutrients into the sunlit upper sanctuary.',
      hint: 'Place 2 Vents (5) on the deep floor and aim 1–2 upward Jets (6) beneath the Upper Sanctuary to overturn the halocline.',
      seed,
      recommendedMode: 'halocline',
      allowedTools: ['observe', 'vent', 'jet', 'stir'],
      toolLimits: { vent: 2, jet: 2, stir: -1 },
      allowSonar: false,
      allowFastJump: false,
      timeLimitTicks: 960,
      parTicks: 480,
      parActions: 4,
      config: {
        sunlight: 0.68,
        diurnalCycle: false,
        viscosity: 0.002,
        vorticity: 1.4,
        mutationRate: 0.08,
        ventIntensity: 1.65,
        ambientTemp: 0.24,
        ambientSalinity: 0.5,
        haloclineStrength: 0.24,
        nutrientRegen: 0.0,
        carryingCapacity: 110,
        westSunlightMultiplier: 1.0,
        eastSunlightMultiplier: 1.0,
        currentProfile: 'none',
        dynamicReefs: false,
      },
      zones: [
        {
          id: 'daily-upwell',
          label: 'Upper Sanctuary Nutrients ≥ 26%',
          kind: 'nutrient',
          x: zx,
          y: zy,
          radius: 215,
        },
      ],
      setup: (w) => {
        w.setSalinityStratification(0.24, 0.88, haloY);
        w.setVerticalRegionNutrients(0, 520, 0.04);
        w.setVerticalRegionNutrients(520, WORLD_HEIGHT, 1.85);
        w.seedNutrientBloom(zx, 725, 2.2, 240);
        w.seedNutrientBloom(clamp(zx - 280, 260, WORLD_WIDTH - 260), 735, 1.75, 180);
        w.seedNutrientBloom(clamp(zx + 280, 260, WORLD_WIDTH - 260), 735, 1.75, 180);
        w.spawnArchetype('grazer', zx, 230, 18, 210);
      },
      evaluate: (world, rt, puzzle, advanceTimers) => {
        const z = puzzle.zones[0];
        const contrast = Math.max(0, world.fluid.haloclineContrast);
        const contrastPsu = Math.round(contrast * 60);
        const mixedNow = contrast <= targetContrast;
        const mixHeld = advanceSustain(rt, 'daily-mix', mixedNow, holdGoal, advanceTimers);
        const mixOk = mixHeld >= holdGoal;
        const mixProg = mixedNow
          ? 0.65 + (mixHeld / holdGoal) * 0.35
          : clamp((0.62 - contrast) / (0.62 - targetContrast), 0, 1) * 0.65;

        const meanN = measureZoneMeanField(world.fluid, world.fluid.nutrients, z.x, z.y, z.radius);
        const pct = Math.round(meanN * 100);
        const richNow = meanN >= targetN;
        const nutHeld = advanceSustain(rt, 'daily-nut', richNow, holdGoal, advanceTimers);
        const nutOk = nutHeld >= holdGoal;
        const nutProg = richNow
          ? 0.65 + (nutHeld / holdGoal) * 0.35
          : clamp((meanN - 0.04) / (targetN - 0.04), 0, 1) * 0.65;

        const alive = world.creatures.length;
        const aliveOk = alive >= aliveGoal;
        return {
          objectives: [
            {
              id: 'daily-overturn',
              label: 'Overturn halocline contrast to ≤ 17 PSU (hold 1.5s)',
              progress: mixOk ? 1 : mixProg,
              progressLabel: mixOk
                ? `${contrastPsu} PSU locked`
                : mixedNow
                  ? `${contrastPsu} PSU · ${(mixHeld / 30).toFixed(1)}s`
                  : `Δ${contrastPsu} / ≤17 PSU`,
              satisfied: mixOk,
            },
            {
              id: 'daily-upwell',
              label: 'Lift Upper Sanctuary nutrients to ≥ 26% (hold 1.5s)',
              progress: nutOk ? 1 : nutProg,
              progressLabel: nutOk
                ? `${pct}% locked`
                : richNow
                  ? `${pct}% · ${(nutHeld / 30).toFixed(1)}s`
                  : `${pct}% / 26%`,
              satisfied: nutOk,
            },
            {
              id: 'daily-halo-alive',
              label: `Keep ≥ ${aliveGoal} organisms alive`,
              progress: clamp(alive / aliveGoal, 0, 1),
              progressLabel: `${alive} alive`,
              satisfied: aliveOk,
            },
          ],
          zones: [{ ...z, readout: `${pct}% · Δ${contrastPsu} PSU`, progress: nutOk ? 1 : nutProg }],
          allComplete: mixOk && nutOk && aliveOk,
          earlyFailReason: alive < aliveGoal ? 'Surface colony collapsed above the brine layer.' : undefined,
        };
      },
    };
  }

  // Archetype 3: Procedural Echo Basin
  const zx = Math.round(rng.range(680, 920));
  const zy = Math.round(rng.range(410, 490));
  const solidGoal = 22;
  const echoGoal = 8;
  return {
    id,
    title: 'Echo Basin',
    subtitle: 'Sculpt basalt acoustic reflector walls around today’s open basin and emit sonar waves to register 8 reef echoes.',
    hint: 'Choose Reef (4) → Build reef to curve basalt reflectors flanking the basin, then press E inside the ring to bounce sonar echoes.',
    seed,
    recommendedMode: 'darkfield',
    allowedTools: ['observe', 'rock', 'jet'],
    toolLimits: { rock: -1, jet: 1 },
    allowSonar: true,
    allowFastJump: false,
    timeLimitTicks: 840,
    parTicks: 330,
    parActions: 5,
    config: {
      sunlight: 0.78,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.35,
      mutationRate: 0.08,
      ventIntensity: 0,
      ambientTemp: 0.25,
      ambientSalinity: 0.5,
      haloclineStrength: 0,
      nutrientRegen: 0.9,
      carryingCapacity: 110,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
      dynamicReefs: false,
    },
    zones: [
      {
        id: 'daily-acoustic',
        label: 'Resonance Basin (Build Walls + E)',
        kind: 'acoustic',
        x: zx,
        y: zy,
        radius: 260,
      },
    ],
    setup: (w) => {
      w.seedNutrientBloom(zx, zy, 1.4, 240);
      w.spawnArchetype('medusa', zx, zy, 8, 175);
      w.spawnArchetype('pteropod', zx, zy, 8, 185);
    },
    evaluate: (world, _rt, puzzle, _advanceTimers) => {
      const z = puzzle.zones[0];
      const solid = countSolidCells(world.fluid);
      const echoes = world.totalReefEchoes;
      const alive = world.creatures.length;
      const wallOk = solid >= solidGoal;
      const echoOk = echoes >= echoGoal;
      const prog = clamp(solid / solidGoal, 0, 1) * 0.35 + clamp(echoes / echoGoal, 0, 1) * 0.65;
      return {
        objectives: [
          {
            id: 'daily-reflectors',
            label: 'Sculpt basalt acoustic reflector walls',
            progress: clamp(solid / solidGoal, 0, 1),
            progressLabel: wallOk ? 'Built' : `${Math.round(clamp(solid / solidGoal, 0, 1) * 100)}%`,
            satisfied: wallOk,
          },
          {
            id: 'daily-echoes',
            label: `Register ≥ ${echoGoal} physical basalt reef echoes (press E)`,
            progress: clamp(echoes / echoGoal, 0, 1),
            progressLabel: `${echoes} / ${echoGoal}`,
            satisfied: echoOk,
          },
        ],
        zones: [{ ...z, readout: `${echoes}/${echoGoal} echoes`, progress: prog }],
        allComplete: wallOk && echoOk && alive >= 10,
        earlyFailReason: alive < 10 ? 'Too many organisms were lost during reef sculpting.' : undefined,
      };
    },
  };
}

export function getPuzzleById(id: string): PuzzleDefinition {
  if (isDailyPuzzleId(id)) {
    return getDailyPuzzle(id.slice(6));
  }
  return PUZZLES.find((p) => p.id === id) ?? PUZZLES[0];
}

export function getPuzzleIndex(id: string): number {
  const idx = PUZZLES.findIndex((p) => p.id === id);
  return idx >= 0 ? idx : 0;
}

export function createPuzzleRuntime(puzzle: PuzzleDefinition, runId = 1): PuzzleRuntime {
  const charges: Partial<Record<ToolId, number>> = {};
  for (const t of puzzle.allowedTools) {
    const lim = puzzle.toolLimits[t];
    charges[t] = lim === undefined ? -1 : lim;
  }
  return {
    puzzleId: puzzle.id,
    runId,
    status: 'playing',
    failReason: null,
    actionsUsed: 0,
    starsEarned: 0,
    wonTick: null,
    toolCharges: charges,
    sustainTicks: {},
    completedObjIds: new Set(),
  };
}

/** Check if a wet-lab tool is currently permitted and has charges left in an active puzzle. */
export function canUsePuzzleTool(
  puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  tool: ToolId
): { ok: boolean; reason?: string } {
  if (!puzzle.allowedTools.includes(tool)) {
    return { ok: false, reason: `${tool} is locked in this trial` };
  }
  const rem = rt.toolCharges[tool];
  if (rem !== undefined && rem === 0) {
    return { ok: false, reason: `No ${tool} charges left — press R to retry` };
  }
  return { ok: true };
}

/** Spend 1 charge (if finite) and increment action counter when a puzzle intervention executes. */
export function consumePuzzleTool(
  _puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  tool: ToolId,
  countAction = true
): void {
  if (rt.status !== 'playing') return;
  if (countAction && tool !== 'observe') {
    rt.actionsUsed++;
  }
  const rem = rt.toolCharges[tool];
  if (rem !== undefined && rem > 0) {
    rt.toolCharges[tool] = rem - 1;
  }
}

/** Refund 1 charge and action when a player removes a previously placed jet or vent during a trial. */
export function refundPuzzleTool(
  puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  tool: ToolId
): void {
  if (rt.status !== 'playing') return;
  const maxLim = puzzle.toolLimits[tool];
  if (maxLim !== undefined && maxLim > 0) {
    const cur = rt.toolCharges[tool] ?? 0;
    if (cur < maxLim) {
      rt.toolCharges[tool] = cur + 1;
      rt.actionsUsed = Math.max(0, rt.actionsUsed - 1);
    }
  }
}

export function computePuzzleStars(
  puzzle: PuzzleDefinition,
  tick: number,
  actionsUsed: number
): number {
  let stars = 1;
  if (tick <= puzzle.parTicks) stars++;
  if (actionsUsed <= puzzle.parActions) stars++;
  return stars;
}

export interface PuzzleStepOutcome<TPacket extends PuzzleStatePacket | null = PuzzleStatePacket> {
  packet: TPacket;
  newlyCompletedObjective: boolean;
  justWon: boolean;
  justFailed: boolean;
}

/**
 * Evaluate live puzzle state and optionally advance sustain timers / transitions and build the UI packet.
 * Pass `advanceTimers = false` for pure UI/readout refreshes outside `world.step()`.
 */
export function evaluatePuzzleStep(
  world: PuzzleWorldRef,
  puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  advanceTimers?: boolean,
  buildPacket?: true
): PuzzleStepOutcome<PuzzleStatePacket>;
export function evaluatePuzzleStep(
  world: PuzzleWorldRef,
  puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  advanceTimers: boolean,
  buildPacket: boolean
): PuzzleStepOutcome<PuzzleStatePacket | null>;
export function evaluatePuzzleStep(
  world: PuzzleWorldRef,
  puzzle: PuzzleDefinition,
  rt: PuzzleRuntime,
  advanceTimers = true,
  buildPacket = true
): PuzzleStepOutcome<PuzzleStatePacket | null> {
  const shouldAdvanceTimers = advanceTimers && rt.status === 'playing';
  const evalRes = puzzle.evaluate(world, rt, puzzle, shouldAdvanceTimers);
  let newlyCompletedObjective = false;
  let justWon = false;
  let justFailed = false;

  if (shouldAdvanceTimers) {
    for (let i = 0; i < evalRes.objectives.length; i++) {
      const obj = evalRes.objectives[i];
      if (obj.satisfied && !rt.completedObjIds.has(obj.id)) {
        rt.completedObjIds.add(obj.id);
        newlyCompletedObjective = true;
      }
    }

    if (evalRes.allComplete) {
      rt.status = 'won';
      rt.wonTick = world.tick;
      rt.starsEarned = computePuzzleStars(puzzle, world.tick, rt.actionsUsed);
      justWon = true;
    } else if (evalRes.earlyFailReason) {
      rt.status = 'failed';
      rt.failReason = evalRes.earlyFailReason;
      justFailed = true;
    } else if (world.tick >= puzzle.timeLimitTicks) {
      rt.status = 'failed';
      rt.failReason = 'Time limit reached before all trial objectives locked in.';
      justFailed = true;
    }
  }

  const shouldBuildPacket = buildPacket || justWon || justFailed;
  const daily = isDailyPuzzleId(puzzle.id);
  const packet: PuzzleStatePacket | null = shouldBuildPacket
    ? {
        puzzleId: puzzle.id,
        runId: rt.runId,
        index: daily ? 0 : getPuzzleIndex(puzzle.id),
        totalPuzzles: PUZZLES.length,
        title: puzzle.title,
        subtitle: puzzle.subtitle,
        hint: puzzle.hint,
        status: rt.status,
        failReason: rt.failReason,
        tick: rt.wonTick ?? world.tick,
        timeLimitTicks: puzzle.timeLimitTicks,
        parTicks: puzzle.parTicks,
        parActions: puzzle.parActions,
        actionsUsed: rt.actionsUsed,
        starsEarned: rt.starsEarned,
        allowedTools: puzzle.allowedTools.slice(),
        allowSonar: puzzle.allowSonar,
        allowFastJump: puzzle.allowFastJump,
        toolCharges: { ...rt.toolCharges },
        objectives: evalRes.objectives,
        zones: evalRes.zones,
        recommendedMode: puzzle.recommendedMode,
        ...(daily ? { isDaily: true, dateKey: puzzle.id.slice(6) } : {}),
      }
    : null;

  return { packet, newlyCompletedObjective, justWon, justFailed };
}
