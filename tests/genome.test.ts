import { describe, expect, it } from 'vitest';
import {
  createArchetypeGenome,
  crossoverGenome,
  decodeDNA,
  encodeDNA,
  geneticDistance,
  getBodyPlanKind,
  mutateGenome,
} from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';

describe('Genome & DNA Codec', () => {
  it('round-trips v2 genomes including bodyPlan, wingSpan, and tentacleCount losslessly', () => {
    const rng = new PRNG(99);
    const original = createArchetypeGenome('medusa', rng);
    const code = encodeDNA(original);

    expect(code.startsWith('PLG1:')).toBe(true);
    const decoded = decodeDNA(code);

    expect(getBodyPlanKind(decoded.bodyPlan)).toBe('medusa');
    expect(decoded.bodyPlan).toBeCloseTo(original.bodyPlan, 2);
    expect(decoded.wingSpan).toBeCloseTo(original.wingSpan, 2);
    expect(decoded.tentacleCount).toBe(original.tentacleCount);
    expect(decoded.segmentCount).toBe(original.segmentCount);
    expect(decoded.trophic).toBeCloseTo(original.trophic, 2);
    expect(decoded.preferredTemp).toBeCloseTo(original.preferredTemp, 2);
    expect(decoded.brain.hiddenCount).toBe(original.brain.hiddenCount);
    expect(geneticDistance(original, decoded)).toBeLessThan(0.005);
  });

  it('generates distinct marine body plans for polychaete, pteropod, and medusa archetypes', () => {
    const rng = new PRNG(1234);
    expect(getBodyPlanKind(createArchetypeGenome('grazer', rng).bodyPlan)).toBe('polychaete');
    expect(getBodyPlanKind(createArchetypeGenome('pteropod', rng).bodyPlan)).toBe('pteropod');
    expect(getBodyPlanKind(createArchetypeGenome('medusa', rng).bodyPlan)).toBe('medusa');
  });

  it('produces larger genetic distance between distinct guilds than between siblings', () => {
    const rng = new PRNG(777);
    const grazer = createArchetypeGenome('grazer', rng);
    const sibling = mutateGenome(grazer, 0.1, rng);
    const predator = createArchetypeGenome('predator', rng);

    const siblingDist = geneticDistance(grazer, sibling);
    const guildDist = geneticDistance(grazer, predator);

    expect(siblingDist).toBeLessThan(0.2);
    expect(guildDist).toBeGreaterThan(0.35);
    expect(guildDist).toBeGreaterThan(siblingDist * 2);
  });

  it('creates valid hybrids via sexual crossover', () => {
    const rng = new PRNG(555);
    const a = createArchetypeGenome('thermophile', rng);
    const b = createArchetypeGenome('grazer', rng);
    const hybrid = crossoverGenome(a, b, rng);

    expect(hybrid.segmentCount).toBeGreaterThanOrEqual(2);
    expect(hybrid.segmentCount).toBeLessThanOrEqual(7);
    expect(hybrid.hue).toBeGreaterThanOrEqual(0);
    expect(hybrid.hue).toBeLessThan(360);
  });
});
