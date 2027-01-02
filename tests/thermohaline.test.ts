import { describe, expect, it } from 'vitest';
import { FluidField, computeOsmoticNiche } from '../src/sim/fluid';
import { PelagosWorld } from '../src/sim/world';
import { SCENARIOS, getScenarioById } from '../src/sim/scenarios';
import { createArchetypeGenome, decodeDNA, encodeDNA } from '../src/sim/genome';
import { packObservatoryPacket } from '../src/sim/framePacker';
import { PRNG } from '../src/sim/prng';
import { WORLD_HEIGHT, WORLD_WIDTH, WorldSnapshotV1 } from '../src/sim/types';

function salinityWeightedY(fluid: FluidField, threshold: number, above: boolean): number {
  let sumW = 0;
  let sumWY = 0;
  for (let j = 1; j < fluid.rows - 1; j++) {
    const wy = (j + 0.5) * fluid.cellH;
    const rowOff = j * fluid.cols;
    for (let i = 1; i < fluid.cols - 1; i++) {
      const s = fluid.salinity[rowOff + i];
      const w = above ? Math.max(0, s - threshold) : Math.max(0, threshold - s);
      if (w > 0.01) {
        sumW += w;
        sumWY += w * wy;
      }
    }
  }
  return sumW > 0 ? sumWY / sumW : WORLD_HEIGHT * 0.5;
}

describe('Thermohaline Salinity Stratification & Osmoregulation', () => {
  it('applies haline buoyancy so dense brine sinks (+y) and brackish water rises (-y)', () => {
    // 1. Dense hypersaline brine pocket placed mid-tank sinks downward (+y)
    const brineFluid = new FluidField();
    brineFluid.reset(0.26, 0.5);
    brineFluid.addSalinity(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5, 0.42, 85);
    const brineY0 = salinityWeightedY(brineFluid, 0.54, true);

    for (let step = 0; step < 75; step++) {
      brineFluid.step(1 / 30, 0.002, 0.8, 0.26, 'none', 0, 0, 0, step / 30, 0.5, 0);
    }
    const brineY1 = salinityWeightedY(brineFluid, 0.54, true);
    expect(brineY1).toBeGreaterThan(brineY0 + 12);

    // 2. Fresh brackish pocket placed mid-tank rises upward (-y)
    const freshFluid = new FluidField();
    freshFluid.reset(0.26, 0.5);
    freshFluid.addSalinity(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5, -0.36, 85);
    const freshY0 = salinityWeightedY(freshFluid, 0.46, false);

    for (let step = 0; step < 75; step++) {
      freshFluid.step(1 / 30, 0.002, 0.8, 0.26, 'none', 0, 0, 0, step / 30, 0.5, 0);
    }
    const freshY1 = salinityWeightedY(freshFluid, 0.46, false);
    expect(freshY1).toBeLessThan(freshY0 - 10);
  });

  it('overturns a sharp halocline via deep hydrothermal vents and lifts deep nutrients', () => {
    const world = new PelagosWorld(20270801);
    world.config.ambientTemp = 0.22;
    world.config.ambientSalinity = 0.5;
    world.config.haloclineStrength = 0;
    world.config.ventIntensity = 1.65;
    world.config.currentProfile = 'none';
    world.config.dynamicReefs = false;
    world.fluid.reset(0.22, 0.5);
    world.fluid.setSalinityStratification(0.22, 0.88, 0.56);
    world.creatures = [];
    world.vents = [];
    world.jets = [];

    const initialContrast = world.fluid.haloclineContrast;
    expect(initialContrast).toBeGreaterThan(0.55);

    // Place 2 deep hydrothermal vents on the floor to thermally punch through the halocline
    world.addVent(600, WORLD_HEIGHT - 80, 1.4, 58);
    world.addVent(1000, WORLD_HEIGHT - 80, 1.4, 58);

    world.stepMany(210);

    expect(world.fluid.haloclineContrast).toBeLessThan(initialContrast - 0.14);
  });

  it('derives deterministic, PLG1-lossless heritable osmotic niches across all four labels', () => {
    const rng = new PRNG(777);

    // Brackish specialist: thin membrane, low armor, cool temp, high iridescence (narrow tolerance)
    const brackishG = createArchetypeGenome('grazer', rng);
    brackishG.membraneAlpha = 0.18;
    brackishG.spineArmor = 0.02;
    brackishG.preferredTemp = 0.12;
    brackishG.iridescence = 0.92;
    const bNiche = computeOsmoticNiche(brackishG);
    expect(bNiche.label).toBe('Brackish');
    expect(bNiche.optimalSalinity).toBeLessThan(0.38);

    // Halophile specialist: thick membrane (within PLG1 [0.35..0.85]), heavy armor, warm temp, high iridescence
    const haloG = createArchetypeGenome('thermophile', rng);
    haloG.membraneAlpha = 0.84;
    haloG.spineArmor = 0.85;
    haloG.preferredTemp = 0.72;
    haloG.iridescence = 0.9;
    const hNiche = computeOsmoticNiche(haloG);
    expect(hNiche.label).toBe('Halophile');
    expect(hNiche.optimalSalinity).toBeGreaterThan(0.62);

    // Marine specialist: mid traits, high iridescence
    const marineG = createArchetypeGenome('pteropod', rng);
    marineG.membraneAlpha = 0.55;
    marineG.spineArmor = 0.25;
    marineG.preferredTemp = 0.32;
    marineG.iridescence = 0.9;
    const mNiche = computeOsmoticNiche(marineG);
    expect(mNiche.label).toBe('Marine');

    // Euryhaline generalist: low iridescence -> wide tolerance >= 0.32
    const euryG = createArchetypeGenome('medusa', rng);
    euryG.iridescence = 0.05;
    const eNiche = computeOsmoticNiche(euryG);
    expect(eNiche.label).toBe('Euryhaline');
    expect(eNiche.tolerance).toBeGreaterThanOrEqual(0.32);

    // PLG1 DNA codec round-trip preserves osmotic niche identically (zero codec breaking change)
    const dna = encodeDNA(haloG);
    expect(dna.startsWith('PLG1:')).toBe(true);
    const decoded = decodeDNA(dna);
    expect(computeOsmoticNiche(decoded)).toEqual(hNiche);
  });

  it('runs Scenario 11 (Brine Abyss) stably with maintained stratification, telemetry, and oceanStats', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(12);
    const brineAbyss = getScenarioById('brine-abyss');
    expect(brineAbyss.id).toBe('brine-abyss');
    expect(brineAbyss.name).toBe('Brine Abyss');

    const world = new PelagosWorld();
    world.loadScenario(brineAbyss);
    expect(world.fluid.haloclineContrast).toBeGreaterThan(0.35);

    world.stepMany(300);

    expect(world.creatures.length).toBeGreaterThan(15);
    expect(world.fluid.haloclineContrast).toBeGreaterThan(0.15);

    const lastPt = world.telemetry[world.telemetry.length - 1];
    expect(lastPt.meanSalinity).toBeGreaterThan(0.2);
    expect(lastPt.meanSalinity).toBeLessThan(0.95);
    expect(lastPt.haloclineContrast).toBeGreaterThan(0.12);

    const obs = packObservatoryPacket(world);
    expect(obs.oceanStats.meanSalinityPsu).toBeGreaterThan(15);
    expect(obs.oceanStats.haloclineDeltaPsu).toBeGreaterThan(6);
  }, 15000);

  it('round-trips salinityB64 through WorldSnapshotV1 and stays backward-compatible with legacy snapshots', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('brine-abyss'));
    world.stepMany(60);

    const contrastBefore = world.fluid.haloclineContrast;
    const meanBefore = world.fluid.meanSalinity;
    const snap = world.exportSnapshot();
    expect(typeof snap.salinityB64).toBe('string');

    const restored = new PelagosWorld();
    restored.importSnapshot(snap);
    expect(restored.fluid.haloclineContrast).toBeCloseTo(contrastBefore, 2);
    expect(restored.fluid.meanSalinity).toBeCloseTo(meanBefore, 2);
    expect(restored.config.haloclineStrength).toBe(0.72);

    // Legacy snapshot omitting salinityB64, ambientSalinity, and haloclineStrength loads cleanly
    const legacyConfig = { ...snap.config } as Partial<WorldSnapshotV1['config']>;
    delete legacyConfig.ambientSalinity;
    delete legacyConfig.haloclineStrength;
    const legacySnap: WorldSnapshotV1 = {
      ...snap,
      config: legacyConfig as WorldSnapshotV1['config'],
    };
    delete legacySnap.salinityB64;

    const fromLegacy = new PelagosWorld();
    fromLegacy.importSnapshot(legacySnap);
    expect(fromLegacy.config.ambientSalinity).toBe(0.5);
    expect(fromLegacy.config.haloclineStrength).toBe(0);
    expect(fromLegacy.fluid.meanSalinity).toBeCloseTo(0.5, 4);
    expect(fromLegacy.fluid.haloclineContrast).toBeCloseTo(0, 4);
  });
});
