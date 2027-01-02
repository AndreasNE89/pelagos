import { describe, expect, it } from 'vitest';
import { EcologyDetector } from '../src/sim/ecology';
import { TaxonomyRegistry } from '../src/sim/taxonomy';
import { createArchetypeGenome } from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';
import { TelemetryPoint } from '../src/sim/types';

function makePoint(overrides: Partial<TelemetryPoint>): TelemetryPoint {
  return {
    tick: 300,
    totalPop: 80,
    phototrophs: 40,
    omnivores: 25,
    predators: 15,
    speciesCount: 5,
    shannonDiversity: 1.4,
    meanSpeed: 40,
    meanSize: 1.0,
    meanArmor: 0.25,
    meanBrainSize: 7.2,
    meanTempPref: 0.3,
    meanNutrients: 0.48,
    reefCoveragePct: 0,
    meanSalinity: 0.5,
    haloclineContrast: 0,
    ...overrides,
  };
}

describe('EcologyDetector & Fossil Record Taxonomy', () => {
  it('detects adaptive radiation bursts and enforces cooldowns', () => {
    const rng = new PRNG(42);
    const tax = new TaxonomyRegistry();
    const rootA = tax.registerFounder(createArchetypeGenome('grazer', rng), 0, 1, null);
    tax.registerFounder(createArchetypeGenome('pteropod', rng), 0, 1, null);
    tax.registerFounder(createArchetypeGenome('medusa', rng), 180, 3, rootA.id);
    tax.registerFounder(createArchetypeGenome('filter', rng), 210, 4, rootA.id);
    tax.registerFounder(createArchetypeGenome('thermophile', rng), 250, 5, rootA.id);

    const detector = new EcologyDetector();
    const pts = [makePoint({ tick: 150, speciesCount: 3 }), makePoint({ tick: 300, speciesCount: 5 })];
    const first = detector.evaluate(300, 5, pts, tax, []);
    expect(first).not.toBeNull();
    expect(first!.kind).toBe('radiation');

    // Immediate re-evaluation stays silent during cooldown
    const second = detector.evaluate(330, 5, pts, tax, []);
    expect(second).toBeNull();
  });

  it('detects pelagic blooms and trophic cascades from telemetry windows', () => {
    const tax = new TaxonomyRegistry();
    const bloomDetector = new EcologyDetector();
    const bloomSeries: TelemetryPoint[] = [];
    for (let i = 0; i < 10; i++) {
      bloomSeries.push(makePoint({ tick: 120 + i * 30, phototrophs: 24 + i * 3, meanNutrients: 0.52 }));
    }
    const bloom = bloomDetector.evaluate(390, 4, bloomSeries, tax, []);
    expect(bloom?.kind).toBe('bloom');

    const cascadeDetector = new EcologyDetector();
    const cascadeSeries: TelemetryPoint[] = [];
    for (let i = 0; i < 10; i++) {
      cascadeSeries.push(
        makePoint({
          tick: 120 + i * 30,
          predators: 10 + i,
          phototrophs: 50 - i * 2,
        })
      );
    }
    const cascade = cascadeDetector.evaluate(390, 4, cascadeSeries, tax, []);
    expect(cascade?.kind).toBe('cascade');
  });

  it('detects ecological bottlenecks on rapid population crashes', () => {
    const tax = new TaxonomyRegistry();
    const detector = new EcologyDetector();
    const pts = [
      makePoint({ tick: 180, totalPop: 90 }),
      makePoint({ tick: 300, totalPop: 44 }),
    ];
    const event = detector.evaluate(300, 4, pts, tax, []);
    expect(event?.kind).toBe('extinction-wave');
  });

  it('tracks clade dominance once per ascending clade', () => {
    const rng = new PRNG(99);
    const tax = new TaxonomyRegistry();
    const dominant = tax.registerFounder(createArchetypeGenome('grazer', rng), 0, 1, null);
    for (let i = 0; i < 34; i++) tax.recordBirthInExisting(dominant.id, 3);
    const minor = tax.registerFounder(createArchetypeGenome('predator', rng), 0, 1, null);
    for (let i = 0; i < 14; i++) tax.recordBirthInExisting(minor.id, 2);

    const detector = new EcologyDetector();
    const pts = [makePoint({ tick: 360, totalPop: 50 }), makePoint({ tick: 420, totalPop: 50 })];
    const first = detector.evaluate(420, 3, pts, tax, []);
    expect(first?.kind).toBe('dominance');
    expect(first?.speciesId).toBe(dominant.id);
    expect(dominant.peakGeneration).toBe(3);

    // Same dominant clade is not re-announced even after cooldown
    const later = detector.evaluate(1500, 8, pts, tax, []);
    expect(later).toBeNull();
  });

  it('preserves notable extinct clades in getFossilClades() sorted by peak population', () => {
    const rng = new PRNG(7);
    const tax = new TaxonomyRegistry();

    const minor = tax.registerFounder(createArchetypeGenome('grazer', rng), 10, 1, null);
    tax.recordDeath(minor.id, 40, 1); // peak = 1 (ephemeral, excluded from fossils)

    const fossilA = tax.registerFounder(createArchetypeGenome('medusa', rng), 20, 1, null);
    for (let i = 0; i < 5; i++) tax.recordBirthInExisting(fossilA.id, 2);
    for (let i = 0; i < 6; i++) tax.recordDeath(fossilA.id, 120, 2); // peak = 6

    const fossilB = tax.registerFounder(createArchetypeGenome('pteropod', rng), 30, 1, null);
    for (let i = 0; i < 10; i++) tax.recordBirthInExisting(fossilB.id, 4);
    for (let i = 0; i < 11; i++) tax.recordDeath(fossilB.id, 180, 4); // peak = 11

    const fossils = tax.getFossilClades();
    expect(fossils.map((f) => f.id)).toEqual([fossilB.id, fossilA.id]);
    expect(fossils[0].peakPopulation).toBe(11);
    expect(fossils[0].extinctTick).toBe(180);
  });

  it('detects emergent cross-species cleaning station mutualism waves', () => {
    const tax = new TaxonomyRegistry();
    const detector = new EcologyDetector();
    const pts = [makePoint({ tick: 180 }), makePoint({ tick: 210 })];

    const stubCreatures = Array.from({ length: 12 }, (_, idx) => ({
      symbiontPartnerId: idx < 4 ? (idx % 2 === 0 ? idx + 2 : idx) : null,
      symbiontRole: idx < 4 ? (idx % 2 === 0 ? 'cleaner' : 'host') : 'none',
      symbiosisGlow: idx < 4 ? 0.85 : 0,
      courtshipTargetId: null,
      draftingFactor: 0,
      genome: { hue: 155 },
    })) as unknown as Parameters<EcologyDetector['evaluate']>[4];

    const bulletin = detector.evaluate(210, 3, pts, tax, stubCreatures);
    expect(bulletin).not.toBeNull();
    expect(bulletin!.kind).toBe('symbiosis');
    expect(bulletin!.title).toContain('Cleaning station');
  });

  it('detects living biogeomorphology accretion and bio-erosion milestones with cooldowns', () => {
    const tax = new TaxonomyRegistry();
    const detector = new EcologyDetector();
    const pts = [
      makePoint({ tick: 180, reefCoveragePct: 4.2 }),
      makePoint({ tick: 240, reefCoveragePct: 5.8 }),
    ];

    const accrete = detector.evaluate(240, 3, pts, tax, [], 14, 0);
    expect(accrete).not.toBeNull();
    expect(accrete!.kind).toBe('geomorph');
    expect(accrete!.title).toContain('Living coral accretion');
    expect(accrete!.detail).toContain('5.8%');

    // Suppressed during 780-tick geomorph cooldown
    expect(detector.evaluate(360, 4, pts, tax, [], 30, 20)).toBeNull();

    // After cooldown expires, bio-erosion milestone fires when erosion delta >= 12
    const erodePts = [
      makePoint({ tick: 1000, reefCoveragePct: 5.5 }),
      makePoint({ tick: 1060, reefCoveragePct: 4.9 }),
    ];
    const erode = detector.evaluate(1060, 6, erodePts, tax, [], 16, 15);
    expect(erode).not.toBeNull();
    expect(erode!.kind).toBe('geomorph');
    expect(erode!.title).toContain('Reef bio-erosion');
  });

  it('detects Deep Scattering Layer dusk ascent and dawn descent with cooldowns', () => {
    const tax = new TaxonomyRegistry();
    const detector = new EcologyDetector();
    const pts = [makePoint({ tick: 180 }), makePoint({ tick: 240 })];

    const ascent = detector.evaluate(240, 3, pts, tax, [], 0, 0, 0.31, 18);
    expect(ascent).not.toBeNull();
    expect(ascent!.kind).toBe('dsl');
    expect(ascent!.title).toContain('Dusk scattering ascent');

    // Suppressed during 720-tick cooldown
    expect(detector.evaluate(500, 3, pts, tax, [], 0, 0, 0.72, 18)).toBeNull();

    const descent = detector.evaluate(1000, 4, pts, tax, [], 0, 0, 0.69, 18);
    expect(descent).not.toBeNull();
    expect(descent!.kind).toBe('dsl');
    expect(descent!.title).toContain('Dawn scattering descent');
  });
});
