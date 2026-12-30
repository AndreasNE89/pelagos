import { describe, expect, it } from 'vitest';
import { createStarterBrain, crossoverBrain, mutateBrain, stepBrain } from '../src/sim/brain';
import { PRNG } from '../src/sim/prng';
import { BRAIN_INPUTS, BRAIN_OUTPUTS, MAX_HIDDEN, MIN_HIDDEN } from '../src/sim/types';

describe('CTRNN Brain Engine', () => {
  it('steers a starter grazer toward a right-side nutrient gradient', () => {
    const rng = new PRNG(42);
    const brain = createStarterBrain('grazer', rng);
    const state = new Float32Array(brain.hiddenCount);
    const inputs = new Float32Array(BRAIN_INPUTS);
    const outputs = new Float32Array(BRAIN_OUTPUTS);

    // Positive nutrient gradient on the right side (input 5)
    inputs[5] = 0.95;
    inputs[10] = -0.3;
    for (let i = 0; i < 20; i++) {
      stepBrain(brain, state, inputs, outputs, 1 / 30);
    }
    const rightTurn = outputs[1];

    // Flip nutrient gradient to the left side
    state.fill(0);
    inputs[5] = -0.95;
    for (let i = 0; i < 20; i++) {
      stepBrain(brain, state, inputs, outputs, 1 / 30);
    }
    const leftTurn = outputs[1];

    expect(rightTurn).toBeGreaterThan(leftTurn + 0.35);
  });

  it('maintains bounded activations and valid topology across heavy structural mutation and crossover', () => {
    const rng = new PRNG(1337);
    let a = createStarterBrain('predator', rng);
    let b = createStarterBrain('filter', rng);

    for (let gen = 0; gen < 60; gen++) {
      a = mutateBrain(a, 0.9, rng);
      b = mutateBrain(b, 0.9, rng);
      const child = crossoverBrain(a, b, rng);
      expect(child.hiddenCount).toBeGreaterThanOrEqual(MIN_HIDDEN);
      expect(child.hiddenCount).toBeLessThanOrEqual(MAX_HIDDEN);
      expect(child.wIn.length).toBe(child.hiddenCount * BRAIN_INPUTS);
      expect(child.wRec.length).toBe(child.hiddenCount * child.hiddenCount);
      expect(child.wOut.length).toBe(BRAIN_OUTPUTS * child.hiddenCount);

      const st = new Float32Array(child.hiddenCount);
      const inp = new Float32Array(BRAIN_INPUTS).fill(1);
      const out = new Float32Array(BRAIN_OUTPUTS);
      stepBrain(child, st, inp, out, 1 / 30);
      for (const v of out) {
        expect(Number.isFinite(v)).toBe(true);
        expect(Math.abs(v)).toBeLessThanOrEqual(1);
      }
      a = child;
    }
  });
});
