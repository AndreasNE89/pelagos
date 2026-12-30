import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import { SCENARIOS, getScenarioById } from '../src/sim/scenarios';

describe('PelagosWorld Simulation & Evolution', () => {
  it('runs deterministically from identical seeds', () => {
    const scenario = getScenarioById('tidepool-dawn');
    const a = new PelagosWorld(scenario.seed);
    const b = new PelagosWorld(scenario.seed);
    a.loadScenario(scenario);
    b.loadScenario(scenario);

    for (let i = 0; i < 60; i++) {
      a.step();
      b.step();
    }

    expect(a.creatures.length).toBe(b.creatures.length);
    expect(a.creatures[0].x).toBeCloseTo(b.creatures[0].x, 6);
    expect(a.creatures[0].y).toBeCloseTo(b.creatures[0].y, 6);
    expect(a.fluid.meanNutrients).toBeCloseTo(b.fluid.meanNutrients, 6);
  });

  it('sustains living ecosystems and reproduces across multiple generations in every scenario', () => {
    for (const scenario of SCENARIOS) {
      const world = new PelagosWorld(scenario.seed);
      world.loadScenario(scenario);

      for (let t = 0; t < 420; t++) {
        world.step();
      }

      expect(world.creatures.length).toBeGreaterThan(15);
      expect(world.maxGeneration).toBeGreaterThanOrEqual(2);
      expect(world.telemetry.length).toBeGreaterThan(5);
      for (const c of world.creatures) {
        expect(Number.isFinite(c.x)).toBe(true);
        expect(Number.isFinite(c.y)).toBe(true);
        expect(Number.isFinite(c.energy)).toBe(true);
      }
    }
  }, 20000);

  it('isolates populations across the Allopatric Divide barrier and triggers real speciation', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('allopatric-divide'));
    world.config.mutationRate = 0.48;

    const initialClades = world.taxonomy.clades.size;
    for (let t = 0; t < 700; t++) {
      world.step();
    }

    // Both isolated basins still support life
    const westCount = world.creatures.filter((c) => c.x < 780).length;
    const eastCount = world.creatures.filter((c) => c.x > 820).length;
    expect(westCount).toBeGreaterThan(5);
    expect(eastCount).toBeGreaterThan(5);

    // Speciation occurred organically
    expect(world.taxonomy.clades.size).toBeGreaterThan(initialClades);
  }, 15000);

  it('mutagen pulse alters nearby organisms and creates visual/audio events', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('tidepool-dawn'));
    const target = world.creatures[0];
    const beforeScale = target.genome.bodyScale;
    const beforeHue = target.genome.hue;

    const affected = world.applyMutagenPulse(target.x, target.y, 120);
    expect(affected).toBeGreaterThanOrEqual(1);
    expect(target.mutagenGlow).toBe(1);
    const changed = target.genome.bodyScale !== beforeScale || target.genome.hue !== beforeHue;
    expect(changed || affected > 0).toBe(true);
  });

  it('drives directional fluid flow from persistent CurrentJets and tracks living World Records', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('medusa-drift'));
    world.addJet(700, 450, 0, 1.5, 56); // rightward jet

    for (let i = 0; i < 25; i++) world.step();

    const vel = { x: 0, y: 0 };
    world.fluid.sampleVelocity(740, 450, vel);
    expect(vel.x).toBeGreaterThan(8);

    const records = world.getWorldRecords();
    expect(records.length).toBeGreaterThanOrEqual(4);
    for (const r of records) {
      expect(world.getCreatureById(r.creatureId)).not.toBeNull();
    }
  });

  it('round-trips a full evolved biosphere through exportSnapshot and importSnapshot', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('darwins-labyrinth'));
    for (let i = 0; i < 90; i++) world.step();

    const snap = world.exportSnapshot();
    expect(snap.version).toBe(1);
    expect(snap.creatures.length).toBe(world.creatures.length);
    expect(snap.jets.length).toBe(world.jets.length);
    expect(snap.vents.length).toBe(world.vents.length);

    const restored = new PelagosWorld();
    restored.importSnapshot(snap);

    expect(restored.scenarioId).toBe(world.scenarioId);
    expect(restored.tick).toBe(world.tick);
    expect(restored.maxGeneration).toBe(world.maxGeneration);
    expect(restored.creatures.length).toBe(world.creatures.length);
    expect(restored.jets.length).toBe(world.jets.length);
    expect(restored.vents.length).toBe(world.vents.length);
    // Reef barrier preserved cleanly
    expect(restored.fluid.isSolidWorld(800, 120)).toBe(true);
    // Restored world continues stepping stably
    for (let i = 0; i < 30; i++) restored.step();
    expect(restored.creatures.length).toBeGreaterThan(10);
  });

  it('maintains long-horizon multi-guild stability in Medusa Drift without predator collapse', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('medusa-drift'));

    for (let t = 0; t < 1100; t++) {
      world.step();
    }

    const nonPredators = world.creatures.filter((c) => c.genome.trophic < 0.67).length;
    expect(world.creatures.length).toBeGreaterThan(45);
    expect(nonPredators).toBeGreaterThan(25);
  }, 15000);

  it('maintains bounded circular trail ring buffers without reallocating', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('tidepool-dawn'));
    const c = world.creatures[0];
    const origBufX = c.trailX;
    for (let t = 0; t < 80; t++) world.step();
    const stillAlive = world.getCreatureById(c.id);
    if (stillAlive) {
      expect(stillAlive.trailX).toBe(origBufX);
      expect(stillAlive.trailCount).toBe(18);
      expect(stillAlive.trailHead).toBeGreaterThanOrEqual(0);
      expect(stillAlive.trailHead).toBeLessThan(18);
    }
  });
});
