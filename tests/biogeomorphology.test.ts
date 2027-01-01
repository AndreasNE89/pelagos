import { describe, expect, it } from 'vitest';
import { FluidField } from '../src/sim/fluid';
import { PelagosWorld } from '../src/sim/world';
import { SCENARIOS, getScenarioById } from '../src/sim/scenarios';
import { createArchetypeGenome } from '../src/sim/genome';
import { packObservatoryPacket } from '../src/sim/framePacker';
import { WORLD_HEIGHT, WORLD_WIDTH, WorldSnapshotV1 } from '../src/sim/types';

function countSolid(fluid: FluidField): number {
  let n = 0;
  for (let i = 0; i < fluid.size; i++) {
    if (fluid.solid[i]) n++;
  }
  return n;
}

describe('Living Biogeomorphology (Coral Accretion & Bio-Erosion)', () => {
  it('accretes new solid coral cells from sunlit high-biofilm reef margins while honoring the 36% tank cap', () => {
    const fluid = new FluidField();
    fluid.setSolidDisk(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5, 42, true);
    const initialSolid = countSolid(fluid);
    const initialPct = fluid.computeReefCoveragePct();

    // Prime biofilm & dissolved nutrients around the sunlit central outcrop
    fluid.biofilm.fill(0.75);
    fluid.nutrients.fill(1.1);

    for (let step = 0; step < 30; step++) {
      fluid.stepBiogeomorphology(1 / 3, 2.5, 1.2, 1.2);
    }

    expect(fluid.accretedCells).toBeGreaterThan(0);
    expect(countSolid(fluid)).toBe(initialSolid + fluid.accretedCells);
    expect(fluid.reefCoveragePct).toBeGreaterThan(initialPct);

    // Cap enforcement: fill ~35.9% of interior cells and drive aggressive accretion
    const capped = new FluidField();
    const maxAllowed = Math.floor(0.36 * capped.size);
    let filled = 0;
    for (let j = 2; j < capped.rows - 2 && filled < maxAllowed - 5; j++) {
      for (let i = 2; i < capped.cols - 2 && filled < maxAllowed - 5; i++) {
        const k = j * capped.cols + i;
        capped.solid[k] = 1;
        capped.solidDensity[k] = 1;
        filled++;
      }
    }
    capped.biofilm.fill(0.95);
    capped.nutrients.fill(1.5);

    for (let step = 0; step < 40; step++) {
      capped.stepBiogeomorphology(0.5, 6.0, 1.4, 1.4);
    }

    expect(countSolid(capped)).toBeLessThanOrEqual(maxAllowed);
    expect(capped.reefCoveragePct).toBeLessThanOrEqual(36.01);
  });

  it('bio-erodes interior reef edges via armored grazers, releases nutrients, and protects outer borders', () => {
    const fluid = new FluidField();
    fluid.setSolidDisk(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5, 36, true);
    fluid.nutrients.fill(0.05);

    // Find a solid margin cell bordering open water
    let marginI = -1;
    let marginJ = -1;
    for (let j = 3; j < fluid.rows - 3 && marginI < 0; j++) {
      for (let i = 3; i < fluid.cols - 3; i++) {
        const k = j * fluid.cols + i;
        if (
          fluid.solid[k] &&
          (!fluid.solid[k - 1] || !fluid.solid[k + 1] || !fluid.solid[k - fluid.cols] || !fluid.solid[k + fluid.cols])
        ) {
          marginI = i;
          marginJ = j;
          break;
        }
      }
    }
    expect(marginI).toBeGreaterThan(2);

    const wx = (marginI + 0.5) * fluid.cellW;
    const wy = (marginJ + 0.5) * fluid.cellH;
    const kTarget = marginJ * fluid.cols + marginI;
    const nutBefore = fluid.nutrients.reduce((a, b) => a + b, 0);

    let brokeCell = false;
    let totalReleased = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const res = fluid.bioErodeAt(wx, wy, 0.4, 1.5);
      totalReleased += res.nutrientReleased;
      if (res.eroded) {
        brokeCell = true;
        break;
      }
    }

    expect(brokeCell).toBe(true);
    expect(fluid.solid[kTarget]).toBe(0);
    expect(fluid.erodedCells).toBeGreaterThanOrEqual(1);
    expect(totalReleased).toBeGreaterThan(0);
    const nutAfter = fluid.nutrients.reduce((a, b) => a + b, 0);
    expect(nutAfter).toBeGreaterThan(nutBefore);

    // Outer border protection: solid cells on i <= 1 or j <= 1 must NEVER be carved
    const borderFluid = new FluidField();
    const borderK = 1 * borderFluid.cols + 1;
    borderFluid.solid[borderK] = 1;
    borderFluid.solidDensity[borderK] = 1;
    const borderRes = borderFluid.bioErodeAt(1.5 * borderFluid.cellW, 1.5 * borderFluid.cellH, 4.0, 4.0);
    expect(borderRes.eroded).toBe(false);
    expect(borderRes.nutrientReleased).toBe(0);
    expect(borderFluid.solid[borderK]).toBe(1);
    expect(borderFluid.erodedCells).toBe(0);

    // End-to-end armored grazer bio-erosion inside PelagosWorld
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('living-atoll'));
    world.config.dynamicReefs = true;
    world.config.reefGrowthRate = 4.0;
    world.creatures = [];
    const g = createArchetypeGenome('grazer', world.rng);
    g.spineArmor = 0.72;
    g.trophic = 0.24;
    // Place armored grazer right at the margin of the (520, 310) coral pillar
    const grazer = world.spawnGenome(g, 554, 310);
    expect(grazer).not.toBeNull();
    grazer!.angle = Math.PI; // swim toward pillar at x=520
    const beforeEroded = world.totalReefEroded;
    const beforeNut = world.fluid.nutrients.reduce((a, b) => a + b, 0);
    for (let t = 0; t < 45; t++) {
      // Keep nudging toward the reef flank to guarantee contact
      if (grazer!.x > 558) grazer!.x = 555;
      grazer!.angle = Math.PI;
      world.step();
    }
    expect(
      world.totalReefEroded > beforeEroded ||
        world.fluid.nutrients.reduce((a, b) => a + b, 0) !== beforeNut
    ).toBe(true);
  });

  it('round-trips accreted reef geometry through WorldSnapshotV1 and stays backward-compatible with legacy configs', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('living-atoll'));
    world.config.dynamicReefs = true;
    world.config.reefGrowthRate = 4.5;
    world.fluid.biofilm.fill(0.8);
    world.fluid.nutrients.fill(1.2);
    for (let i = 0; i < 90; i++) {
      world.step();
    }
    expect(world.totalReefAccreted).toBeGreaterThan(0);

    const solidBefore = countSolid(world.fluid);
    const pctBefore = world.fluid.computeReefCoveragePct();
    const snap = world.exportSnapshot();

    const restored = new PelagosWorld();
    restored.importSnapshot(snap);
    expect(countSolid(restored.fluid)).toBe(solidBefore);
    expect(restored.fluid.computeReefCoveragePct()).toBeCloseTo(pctBefore, 6);
    expect(restored.config.dynamicReefs).toBe(true);
    expect(restored.config.reefGrowthRate).toBe(4.5);

    // Legacy snapshot omitting dynamicReefs / reefGrowthRate merges defaults cleanly
    const legacyConfig = { ...snap.config } as Partial<WorldSnapshotV1['config']>;
    delete legacyConfig.dynamicReefs;
    delete legacyConfig.reefGrowthRate;
    const legacySnap: WorldSnapshotV1 = {
      ...snap,
      config: legacyConfig as WorldSnapshotV1['config'],
    };
    const fromLegacy = new PelagosWorld();
    fromLegacy.importSnapshot(legacySnap);
    expect(fromLegacy.config.dynamicReefs).toBe(true);
    expect(fromLegacy.config.reefGrowthRate).toBe(1.0);
  });

  it('runs Scenario 10 (Living Atoll) stably with biogeomorphology telemetry and reefStats', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(10);
    const livingAtoll = getScenarioById('living-atoll');
    expect(livingAtoll.id).toBe('living-atoll');
    expect(livingAtoll.name).toBe('Living Atoll');
    expect(livingAtoll.config.dynamicReefs).toBe(true);

    const world = new PelagosWorld();
    world.loadScenario(livingAtoll);
    const initialSolid = countSolid(world.fluid);
    expect(initialSolid).toBeGreaterThan(0);

    world.stepMany(360);

    expect(world.creatures.length).toBeGreaterThan(10);
    expect(world.telemetry.length).toBeGreaterThan(2);
    const lastPt = world.telemetry[world.telemetry.length - 1];
    expect(lastPt.reefCoveragePct).toBeGreaterThan(0);
    expect(lastPt.reefCoveragePct).toBeLessThanOrEqual(36.01);

    const obs = packObservatoryPacket(world);
    expect(obs.reefStats.coveragePct).toBeGreaterThan(0);
    expect(obs.reefStats.accretedTotal).toBe(world.totalReefAccreted);
    expect(obs.reefStats.erodedTotal).toBe(world.totalReefEroded);

    // No living creature left embedded inside a newly solidified reef cell
    for (const c of world.creatures) {
      expect(world.fluid.isSolidWorld(c.x, c.y)).toBe(false);
    }
  }, 15000);
});
