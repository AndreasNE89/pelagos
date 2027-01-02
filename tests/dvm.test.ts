import { describe, expect, it } from 'vitest';
import {
  computeDslSnapshot,
  computeDvmProfile,
  computeDvmTargetDepth,
  getPredatorSightMultiplier,
} from '../src/sim/dvm';
import { createArchetypeGenome } from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';
import { PelagosWorld } from '../src/sim/world';
import { getScenarioById } from '../src/sim/scenarios';
import { WORLD_HEIGHT } from '../src/sim/types';

describe('Phototactic Diel Vertical Migration & Deep Scattering Layer', () => {
  it('classifies genomes into migrator, epipelagic, hunter, and benthic roles without changing PLG1 schema', () => {
    const rng = new PRNG(20270102);
    const medusa = createArchetypeGenome('medusa', rng);
    medusa.photophore = 0.85;
    medusa.preferredTemp = 0.28;
    const thermo = createArchetypeGenome('thermophile', rng);
    thermo.preferredTemp = 0.72;
    const predator = createArchetypeGenome('predator', rng);
    predator.trophic = 0.82;
    const shallowGrazer = createArchetypeGenome('grazer', rng);
    shallowGrazer.photophore = 0.22;
    shallowGrazer.trophic = 0.14;
    shallowGrazer.preferredTemp = 0.26;

    expect(computeDvmProfile(medusa).role).toBe('migrator');
    expect(computeDvmProfile(thermo).role).toBe('benthic');
    expect(computeDvmProfile(thermo).strength).toBe(0);
    expect(computeDvmProfile(predator).role).toBe('hunter');
    expect(computeDvmProfile(shallowGrazer).role).toBe('epipelagic');

    // Migrators descend in bright Day and ascend in dark Night
    const dayTarget = computeDvmTargetDepth(computeDvmProfile(medusa), 1.0);
    const nightTarget = computeDvmTargetDepth(computeDvmProfile(medusa), 0.24);
    expect(dayTarget.targetNormY).toBeGreaterThan(0.65);
    expect(nightTarget.targetNormY).toBeLessThan(0.28);
    expect(dayTarget.targetNormY).toBeGreaterThan(nightTarget.targetNormY + 0.4);
  });

  it('attenuates visual predator sight range in dark deep water during bright daylight', () => {
    expect(getPredatorSightMultiplier(WORLD_HEIGHT * 0.25, 1.0, true)).toBe(1.0);
    expect(getPredatorSightMultiplier(WORLD_HEIGHT * 0.82, 1.0, false)).toBe(1.0);

    const deepDay = getPredatorSightMultiplier(WORLD_HEIGHT * 0.84, 1.0, true);
    expect(deepDay).toBeLessThan(0.86);
    expect(deepDay).toBeGreaterThanOrEqual(0.75);
  });

  it('computes accurate scattering-layer mean depth, envelope, and twilight chorus state', () => {
    const world = new PelagosWorld(20270102);
    world.loadScenario(getScenarioById('twilight-trench'));
    const daySnap = computeDslSnapshot(world.creatures, 1.0, 'Day');
    const duskSnap = computeDslSnapshot(world.creatures, 0.52, 'Dusk');

    expect(daySnap.migratorCount).toBeGreaterThanOrEqual(20);
    expect(daySnap.bandMaxY).toBeGreaterThan(daySnap.bandMinY);
    expect(daySnap.chorusActive).toBe(false);
    expect(duskSnap.chorusActive).toBe(true);
  });

  it('drives Twilight Trench migrators deeper during Day than Night across a live diurnal cycle', () => {
    const world = new PelagosWorld(20270102);
    world.loadScenario(getScenarioById('twilight-trench'));

    // Advance into bright Day (~150 ticks -> still bright) and record depth
    world.stepMany(120);
    const dayDepth = world.getDslSnapshot().meanDepthNorm;

    // Advance to Night (~600 ticks = half of diurnalPeriod 1200) and record ascent depth
    world.stepMany(510);
    const nightDepth = world.getDslSnapshot().meanDepthNorm;

    expect(world.getDiurnalPhaseLabel()).toBe('Night');
    expect(nightDepth).toBeLessThan(dayDepth);
    expect(world.telemetry.length).toBeGreaterThan(5);
    expect(world.telemetry[world.telemetry.length - 1].dslDepth).toBeDefined();
  }, 15000);
});
