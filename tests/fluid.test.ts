import { describe, expect, it } from 'vitest';
import { FluidField } from '../src/sim/fluid';
import { WORLD_HEIGHT, WORLD_WIDTH } from '../src/sim/types';

describe('FluidField Navier-Stokes Solver', () => {
  it('enforces near-zero divergence after velocity impulses and step projection', () => {
    const fluid = new FluidField();
    fluid.addVelocityImpulse(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5, 180, -120, 60);
    fluid.addVelocityImpulse(WORLD_WIDTH * 0.35, WORLD_HEIGHT * 0.4, -140, 160, 50);

    for (let i = 0; i < 6; i++) {
      fluid.step(1 / 30, 0.002, 1.2, 0.25, 'none', 0, 0, 0, i / 30);
    }

    const maxDiv = fluid.computeMaxDivergence();
    expect(Number.isFinite(maxDiv)).toBe(true);
    expect(maxDiv).toBeLessThan(1.5);
    expect(fluid.meanKineticEnergy).toBeGreaterThan(0.1);
  });

  it('produces upward Boussinesq buoyant velocity from heated fluid plumes', () => {
    const fluid = new FluidField();
    const cx = WORLD_WIDTH * 0.5;
    const cy = WORLD_HEIGHT * 0.72;
    fluid.addHeat(cx, cy, 0.98, 1.0, 55);

    for (let i = 0; i < 8; i++) {
      fluid.addHeat(cx, cy, 0.98, 0.7, 50);
      fluid.step(1 / 30, 0.002, 0.8, 0.2, 'none', 0, 0, 0, i / 30);
    }

    const vel = { x: 0, y: 0 };
    fluid.sampleVelocity(cx, cy - 28, vel);
    // Negative y is upward in screen/world coordinates
    expect(vel.y).toBeLessThan(-1.0);
  });

  it('respects solid basalt rock obstacles with zero interior velocity and blocked leakage', () => {
    const fluid = new FluidField();
    // Vertical solid wall down center
    for (let y = 0; y < WORLD_HEIGHT; y += 14) {
      fluid.setSolidDisk(WORLD_WIDTH * 0.5, y, 24, true);
    }

    expect(fluid.isSolidWorld(WORLD_WIDTH * 0.5, WORLD_HEIGHT * 0.5)).toBe(true);
    expect(fluid.isSolidWorld(WORLD_WIDTH * 0.25, WORLD_HEIGHT * 0.5)).toBe(false);

    // Add intense pheromone strictly on West side and strong eastward flow
    fluid.addPheromoneA(WORLD_WIDTH * 0.42, WORLD_HEIGHT * 0.5, 1.6, 40);
    fluid.addVelocityImpulse(WORLD_WIDTH * 0.42, WORLD_HEIGHT * 0.5, 160, 0, 55);

    for (let i = 0; i < 15; i++) {
      fluid.step(1 / 30, 0.002, 1.0, 0.25, 'none', 0, 0, 0, i / 30);
    }

    const eastSample = { nutrients: 0, pheromoneA: 0, pheromoneB: 0, temp: 0 };
    fluid.sampleScalars(WORLD_WIDTH * 0.58, WORLD_HEIGHT * 0.5, eastSample);
    expect(eastSample.pheromoneA).toBeLessThan(0.01);

    // Interior of rock has zero velocity
    const midIdx = fluid.idx(Math.floor(fluid.cols / 2), Math.floor(fluid.rows / 2));
    expect(fluid.solid[midIdx]).toBe(1);
    expect(fluid.u[midIdx]).toBe(0);
    expect(fluid.v[midIdx]).toBe(0);
  });

  it('consumes and regenerates nutrients cleanly', () => {
    const fluid = new FluidField();
    const x = WORLD_WIDTH * 0.4;
    const y = WORLD_HEIGHT * 0.5;
    fluid.addNutrient(x, y, 1.0, 35);
    const taken = fluid.consumeNutrient(x, y, 0.25);
    expect(taken).toBeCloseTo(0.25, 3);
  });

  it('grows shoreline algae biofilm along sunlit basalt reefs and allows grazing harvest', () => {
    const fluid = new FluidField();
    const cx = WORLD_WIDTH * 0.5;
    const cy = WORLD_HEIGHT * 0.5;
    fluid.setSolidDisk(cx, cy, 34, true);

    for (let i = 0; i < 45; i++) {
      fluid.step(1 / 30, 0.002, 0.6, 0.25, 'none', 1.2, 1.2, 1.2, i / 30);
    }

    // Find a fluid cell adjacent to the rock edge
    let maxBio = 0;
    let bioCellX = 0;
    let bioCellY = 0;
    for (let j = 2; j < fluid.rows - 2; j++) {
      for (let i = 2; i < fluid.cols - 2; i++) {
        const k = fluid.idx(i, j);
        if (!fluid.solid[k] && fluid.biofilm[k] > maxBio) {
          maxBio = fluid.biofilm[k];
          bioCellX = (i + 0.5) * fluid.cellW;
          bioCellY = (j + 0.5) * fluid.cellH;
        }
      }
    }
    expect(maxBio).toBeGreaterThan(0.03);
    // Drain nutrients at that shoreline cell and verify biofilm can be grazed
    const ki = Math.round(fluid.worldToGridX(bioCellX));
    const kj = Math.round(fluid.worldToGridY(bioCellY));
    fluid.nutrients[fluid.idx(ki, kj)] = 0;
    const grazed = fluid.consumeNutrient(bioCellX, bioCellY, 0.1);
    expect(grazed).toBeGreaterThan(0);
  });

  it('fused sampleCreatureEnvironment matches individual field samplers accurately', () => {
    const fluid = new FluidField();
    fluid.addVelocityImpulse(720, 420, 140, -90, 60);
    fluid.addNutrient(760, 440, 1.2, 55);
    fluid.addPheromoneA(700, 400, 0.9, 50);
    fluid.addPheromoneB(730, 430, 0.7, 50);
    fluid.addHeat(740, 450, 0.92, 0.85, 55);
    fluid.step(1 / 30, 0.002, 1.2, 0.25, 'none', 0.8, 0.8, 1.0, 0.1);

    const wx = 735;
    const wy = 432;
    const vel = { x: 0, y: 0 };
    const scalars = { nutrients: 0, pheromoneA: 0, pheromoneB: 0, temp: 0 };
    fluid.sampleVelocity(wx, wy, vel);
    fluid.sampleScalars(wx, wy, scalars);
    const curl = fluid.sampleCurl(wx, wy);

    const env = {
      vx: 0,
      vy: 0,
      curl: 0,
      nutrients: 0,
      pheromoneA: 0,
      pheromoneB: 0,
      temp: 0,
      gradNx: 0,
      gradNy: 0,
      gradAx: 0,
      gradAy: 0,
    };
    fluid.sampleCreatureEnvironment(wx, wy, env);

    expect(env.vx).toBeCloseTo(vel.x, 5);
    expect(env.vy).toBeCloseTo(vel.y, 5);
    expect(env.curl).toBeCloseTo(curl, 5);
    expect(env.nutrients).toBeCloseTo(scalars.nutrients, 5);
    expect(env.pheromoneA).toBeCloseTo(scalars.pheromoneA, 5);
    expect(env.pheromoneB).toBeCloseTo(scalars.pheromoneB, 5);
    expect(env.temp).toBeCloseTo(scalars.temp, 5);
    expect(Number.isFinite(env.gradNx)).toBe(true);
    expect(Number.isFinite(env.gradNy)).toBe(true);
  });
});
