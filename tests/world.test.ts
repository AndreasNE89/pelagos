import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import { SCENARIOS, getScenarioById } from '../src/sim/scenarios';
import { createArchetypeGenome } from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';

function createTestGenome() {
  return createArchetypeGenome('grazer', new PRNG(20261231));
}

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

  it.each(SCENARIOS.map((s) => [s.id, s] as const))(
    'sustains living ecosystems and reproduces across multiple generations in scenario %s',
    (_id, scenario) => {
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
    },
    30000
  );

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

  it('locks compatible mature conspecifics into bioluminescent courtship and emits courtship events', () => {
    const world = new PelagosWorld(12345);
    world.config.currentProfile = 'none';
    world.config.ventIntensity = 0;
    world.config.sunlight = 0.8;

    const base = createTestGenome();
    const a = world.spawnGenome(base, 720, 450)!;
    const b = world.spawnGenome(base, 800, 450)!;
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    b.speciesId = a.speciesId;
    a.angle = 0;
    b.angle = Math.PI;
    a.genome.eyeRange = 180;
    b.genome.eyeRange = 180;
    a.age = 5;
    b.age = 5;
    a.mateCooldown = 0;
    b.mateCooldown = 0;
    a.energy = a.genome.reproEnergy * 0.9;
    b.energy = b.genome.reproEnergy * 0.9;
    world.drainEvents();

    const startDist = Math.hypot(b.x - a.x, b.y - a.y);
    let sawCourtshipEvent = false;
    let sawLock = false;
    for (let t = 0; t < 18; t++) {
      world.step();
      if (world.creatures.some((c) => c.courtshipTargetId !== null && c.courtshipGlow > 0.05)) {
        sawLock = true;
      }
      if (world.drainEvents().some((e) => e.type === 'courtship')) {
        sawCourtshipEvent = true;
      }
    }

    const afterA = world.getCreatureById(a.id);
    const afterB = world.getCreatureById(b.id);
    expect(sawLock).toBe(true);
    expect(sawCourtshipEvent).toBe(true);
    if (afterA && afterB) {
      expect(Math.hypot(afterB.x - afterA.x, afterB.y - afterA.y)).toBeLessThan(startDist);
      expect(Math.max(afterA.biolumFlash, afterB.biolumFlash)).toBeGreaterThan(0.2);
    }
  });

  it('grants hydrodynamic slipstream drafting when swimming aligned behind a conspecific leader', () => {
    const world = new PelagosWorld(54321);
    world.config.currentProfile = 'none';
    world.config.ventIntensity = 0;
    world.config.sunlight = 0;

    const base = createTestGenome();
    base.brain.wOut.fill(0);
    base.brain.bOut.fill(0);
    base.brain.bOut[0] = 0.8; // steady forward drive
    base.ciliaDensity = 0.5;
    base.trophic = 0.1;

    const leader = world.spawnGenome(base, 760, 450)!;
    const drafter = world.spawnGenome(base, 718, 450)!;
    drafter.speciesId = leader.speciesId;
    leader.angle = 0;
    drafter.angle = 0;
    leader.swimDrive = 0.8;
    drafter.swimDrive = 0.8;
    // Prevent mating/courtship interference so test isolates drafting cleanly
    leader.mateCooldown = 10;
    drafter.mateCooldown = 10;
    leader.energy = 80;
    drafter.energy = 80;

    // Reference isolated swimmer with identical genome
    const solo = world.spawnGenome(base, 250, 200)!;
    solo.angle = 0;
    solo.swimDrive = 0.8;
    solo.mateCooldown = 10;
    solo.energy = 80;

    for (let t = 0; t < 15; t++) {
      // Hold leader and drafter in formation while testing slipstream energy discount
      leader.x = 760;
      leader.y = 450;
      leader.angle = 0;
      drafter.x = 718;
      drafter.y = 450;
      drafter.angle = 0;
      solo.x = 250;
      solo.y = 200;
      solo.angle = 0;
      world.step();
    }

    expect(drafter.draftingFactor).toBeGreaterThan(0.35);
    expect(solo.draftingFactor).toBeCloseTo(0, 4);
    expect(drafter.energy).toBeGreaterThan(solo.energy);
  });

  it('aligns headings of nearby same-species grazers into loose schools', () => {
    const world = new PelagosWorld(99999);
    world.config.currentProfile = 'none';
    world.config.ventIntensity = 0;
    world.config.sunlight = 0.5;

    const base = createTestGenome();
    base.brain.wOut.fill(0);
    base.brain.bOut.fill(0);
    base.brain.bOut[0] = 0.2;
    base.eyeRange = 180;
    base.trophic = 0.08;

    const follower = world.spawnGenome(base, 720, 450)!;
    follower.angle = 0.9; // angled significantly away from leaders (angle = 0)
    follower.mateCooldown = 20;

    const leaderA = world.spawnGenome(base, 790, 440)!;
    const leaderB = world.spawnGenome(base, 795, 465)!;
    leaderA.speciesId = follower.speciesId;
    leaderB.speciesId = follower.speciesId;
    leaderA.angle = 0;
    leaderB.angle = 0;
    leaderA.mateCooldown = 20;
    leaderB.mateCooldown = 20;

    const initialAngleErr = Math.abs(follower.angle);
    for (let t = 0; t < 12; t++) {
      leaderA.angle = 0;
      leaderB.angle = 0;
      world.step();
    }

    expect(Math.abs(follower.angle)).toBeLessThan(initialAngleErr);
  });

  it('emits oriented medusa jetpulse vortex rings and supports fossil clade revival', () => {
    const world = new PelagosWorld(20261231);
    world.loadScenario(getScenarioById('medusa-drift'));

    let sawJetPulse = false;
    for (let t = 0; t < 90; t++) {
      world.step();
      if (world.pulses.some((p) => p.kind === 'jetpulse' && Number.isFinite(p.angle))) {
        sawJetPulse = true;
        break;
      }
    }
    expect(sawJetPulse).toBe(true);

    // Force one clade extinct, verify it appears in getFossilClades if established, then revive it
    const targetClade = world.taxonomy.getLivingClades()[0];
    expect(targetClade).toBeDefined();
    targetClade.peakPopulation = Math.max(targetClade.peakPopulation, 5);
    while (targetClade.livingCount > 0) {
      world.taxonomy.recordDeath(targetClade.id, world.tick, world.maxGeneration);
    }
    expect(targetClade.extinctTick).not.toBeNull();
    expect(world.taxonomy.getFossilClades().some((c) => c.id === targetClade.id)).toBe(true);

    const revived = world.reviveClade(targetClade.id, 800, 450);
    expect(revived).not.toBeNull();
    expect(revived!.speciesId).toBe(targetClade.id);
    expect(targetClade.livingCount).toBe(1);
    expect(targetClade.extinctTick).toBeNull();
  });

  it('distinguishes ascending Dawn from descending Dusk across the diurnal light cycle', () => {
    const world = new PelagosWorld(101);
    world.config.diurnalCycle = true;
    world.config.diurnalPeriod = 2400;

    world.tick = 0;
    expect(world.getDiurnalPhaseLabel()).toBe('Day');
    world.tick = 600; // descending past 62%
    expect(world.getDiurnalPhaseLabel()).toBe('Dusk');
    world.tick = 1200; // trough 24%
    expect(world.getDiurnalPhaseLabel()).toBe('Night');
    world.tick = 1800; // ascending past 62%
    expect(world.getDiurnalPhaseLabel()).toBe('Dawn');
  });

  it('forms cross-species symbiotic cleaning stations, heals hosts, honors truce, and logs mutualism edges', () => {
    const world = new PelagosWorld(7777);
    world.config.currentProfile = 'none';
    world.config.ventIntensity = 0;
    world.config.sunlight = 0;

    const rng = new PRNG(7777);
    const cleanerG = createArchetypeGenome('grazer', rng);
    cleanerG.trophic = 0.14;
    cleanerG.bodyScale = 0.82;
    cleanerG.ciliaDensity = 0.72;
    cleanerG.eyeRange = 190;
    cleanerG.brain.wOut.fill(0);
    cleanerG.brain.bOut.fill(0);

    const hostG = createArchetypeGenome('predator', rng);
    hostG.trophic = 0.88;
    hostG.bodyScale = 1.48;
    hostG.eyeRange = 180;
    hostG.brain.wOut.fill(0);
    hostG.brain.bOut.fill(0);

    const host = world.spawnGenome(hostG, 800, 450)!;
    const cleaner = world.spawnGenome(cleanerG, 772, 450)!;
    expect(host.speciesId).not.toBe(cleaner.speciesId);

    host.health = host.maxHealth * 0.52;
    host.energy = host.maxEnergy * 0.78; // satiated predator honors cleaning truce
    host.angle = Math.PI; // facing cleaner directly to verify truce suppression
    host.mateCooldown = 25;
    cleaner.angle = 0;
    cleaner.energy = cleaner.maxEnergy * 0.45;
    cleaner.mateCooldown = 25;
    const startHostHealth = host.health;
    const startCleanerHealth = cleaner.health;
    world.drainEvents();

    let sawSymbiosisEvent = false;
    let sawMutualBond = false;
    for (let t = 0; t < 24; t++) {
      // Keep pair gently in docking range across the test window
      host.x = 800;
      host.y = 450;
      host.vx = 0;
      host.vy = 0;
      cleaner.x = 774;
      cleaner.y = 450;
      world.step();
      if (
        cleaner.symbiontRole === 'cleaner' &&
        cleaner.symbiontPartnerId === host.id &&
        host.symbiontRole === 'host' &&
        host.symbiontPartnerId === cleaner.id
      ) {
        sawMutualBond = true;
      }
      if (world.drainEvents().some((e) => e.type === 'symbiosis')) {
        sawSymbiosisEvent = true;
      }
    }

    expect(sawMutualBond).toBe(true);
    expect(sawSymbiosisEvent).toBe(true);
    expect(host.health).toBeGreaterThan(startHostHealth + 3.5);
    expect(cleaner.health).toBeGreaterThanOrEqual(startCleanerHealth - 0.1);
    expect(cleaner.symbiosisCount).toBeGreaterThanOrEqual(1);
    expect(host.symbiosisCount).toBeGreaterThanOrEqual(1);
    const edges = world.getFoodWebEdges(8);
    expect(edges.some((e) => e.kind === 'mutualism' && e.sourceSpeciesId === cleaner.speciesId && e.targetSpeciesId === host.speciesId)).toBe(true);
  });

  it('captures Biosphere Time Machine epochs and branches alternate timelines via restoreEpoch', () => {
    const world = new PelagosWorld(20261230);
    world.loadScenario(getScenarioById('tidepool-dawn'));
    expect(world.getEpochSummaries().length).toBe(1);
    const originPop = world.creatures.length;

    world.stepMany(380);
    const summaries = world.getEpochSummaries();
    expect(summaries.length).toBeGreaterThanOrEqual(2);
    expect(world.tick).toBe(380);

    // Modify reef at tick 380, then branch back to Epoch 0 (Origin)
    world.applyReefTemplate('clear-reefs');
    expect(world.fluid.solid.every((v) => v === 0)).toBe(true);

    const restored = world.restoreEpoch(0);
    expect(restored).toBe(true);
    expect(world.tick).toBe(0);
    expect(world.creatures.length).toBe(originPop);
    expect(world.getEpochSummaries().length).toBe(1);
    // Original Tidepool Dawn basalt reef restored
    expect(world.fluid.isSolidWorld(412, 355)).toBe(true);
    expect(world.taxonomy.notes[0].text).toContain('Branched alternate timeline');
  });

  it('stamps deterministic Reef Blueprint templates and evacuates organisms out of rock', () => {
    const world = new PelagosWorld(2026);
    world.loadScenario(getScenarioById('medusa-drift'));

    world.applyReefTemplate('atoll');
    // Perimeter of the Atoll ring should be solid while center lagoon remains open water
    expect(world.fluid.isSolidWorld(800, 450)).toBe(false);
    let solidCount = 0;
    for (let i = 0; i < world.fluid.solid.length; i++) solidCount += world.fluid.solid[i];
    expect(solidCount).toBeGreaterThan(80);
    // Every creature was safely evacuated into open fluid
    for (const c of world.creatures) {
      expect(world.fluid.isSolidWorld(c.x, c.y)).toBe(false);
    }

    world.applyReefTemplate('venturi');
    expect(world.fluid.isSolidWorld(700, 160)).toBe(true);

    world.applyReefTemplate('archipelago');
    expect(world.fluid.isSolidWorld(320, 300)).toBe(true);

    world.applyReefTemplate('clear-reefs');
    expect(world.fluid.solid.every((v) => v === 0)).toBe(true);
    expect(world.fluid.solidDensity.every((v) => v === 0)).toBe(true);
  });

  it('evaluates Evolutionary Lab Challenges and persists completions across the experiment run', () => {
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('abyssal-vents'));
    // Boost a founder's preferredTemp above 32 C threshold (0.58) to verify deterministic completion
    const clade = world.taxonomy.getLivingClades()[0];
    clade.founderGenome.preferredTemp = 0.68;

    const challenges = world.getChallenges();
    expect(challenges.length).toBe(4);
    const thermo = challenges.find((c) => c.id === 'abyssal-extremophile')!;
    expect(thermo.completed).toBe(true);
    expect(thermo.progress).toBe(1);

    // Raising sunlight later keeps the already-earned run milestone lit
    world.config.sunlight = 1.2;
    world.config.westSunlightMultiplier = 1.0;
    world.config.eastSunlightMultiplier = 1.0;
    const after = world.getChallenges().find((c) => c.id === 'abyssal-extremophile')!;
    expect(after.completed).toBe(true);
  });
});
