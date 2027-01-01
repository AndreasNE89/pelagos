import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import { getScenarioById } from '../src/sim/scenarios';
import {
  CREATURE_STRIDE,
  MAX_RENDER_SEGMENTS,
  SEGMENT_STRIDE,
  TRAIL_STRIDE,
  createFrameBuffers,
  isPackedFluidSolid,
  packWorldFrame,
  samplePackedFluidVelocity,
} from '../src/sim/framePacker';

describe('Zero-Copy Worker Frame Packer', () => {
  it('packs fluid textures, creatures, segments, trails, detritus, and observatory data faithfully', () => {
    const world = new PelagosWorld(20261230);
    world.loadScenario(getScenarioById('tidepool-dawn'));
    // Inject strong rightward current in open water to verify quantized velocity round-trip
    world.fluid.addVelocityImpulse(800, 450, 55, -24, 90);
    for (let i = 0; i < 12; i++) world.step();

    const selected = world.creatures[0];
    const buffers = createFrameBuffers();
    const frame = packWorldFrame(world, buffers, {
      selectedCreatureId: selected.id,
      showTrails: true,
      includeObservatory: true,
      simMsPerTick: 0.55,
      jumpingRemaining: 0,
    });

    expect(frame.creatureCount).toBe(world.creatures.length);
    expect(frame.trailsPacked).toBe(true);
    expect(frame.detritusCount).toBe(world.detritus.length);
    expect(frame.inspectedCreature?.id).toBe(selected.id);
    expect(frame.inspectedSpeciesName).toBe(world.taxonomy.getSpeciesName(selected.speciesId));

    // Verify first packed creature matches world state
    expect(frame.buffers.creatures[0]).toBe(selected.id);
    expect(frame.buffers.creatures[2]).toBeCloseTo(selected.x, 3);
    expect(frame.buffers.creatures[3]).toBeCloseTo(selected.y, 3);
    expect(frame.buffers.creatures[21]).toBe(selected.segments.length);
    expect(frame.buffers.creatures[31]).toBeCloseTo(selected.genome.hue, 3);

    // Verify first segment matches head coordinates
    expect(frame.buffers.segments[0]).toBeCloseTo(selected.segments[0].x, 3);
    expect(frame.buffers.segments[1]).toBeCloseTo(selected.segments[0].y, 3);
    expect(frame.buffers.segments[3]).toBeCloseTo(selected.segments[0].radius, 3);
    // Verify second creature segment stride offset
    if (world.creatures.length > 1) {
      const second = world.creatures[1];
      const seg1Off = MAX_RENDER_SEGMENTS * SEGMENT_STRIDE;
      expect(frame.buffers.segments[seg1Off]).toBeCloseTo(second.segments[0].x, 3);
      expect(frame.buffers.creatures[CREATURE_STRIDE]).toBe(second.id);
    }

    // Verify trails packed cleanly
    expect(frame.buffers.trails[0]).toBe(selected.trailCount);
    expect(frame.buffers.trails.length).toBeGreaterThanOrEqual(TRAIL_STRIDE);

    // Verify packed fluid solid mask & bilinear velocity sampling
    expect(isPackedFluidSolid(frame.buffers.bufB, frame.fluidCols, frame.fluidRows, 412, 355)).toBe(true);
    expect(isPackedFluidSolid(frame.buffers.bufB, frame.fluidCols, frame.fluidRows, 800, 450)).toBe(false);

    const rawVel = { x: 0, y: 0 };
    const packedVel = { x: 0, y: 0 };
    world.fluid.sampleVelocity(800, 450, rawVel);
    samplePackedFluidVelocity(frame.buffers.bufB, frame.fluidCols, frame.fluidRows, 800, 450, packedVel);
    expect(Math.abs(packedVel.x - rawVel.x)).toBeLessThan(2.5);
    expect(Math.abs(packedVel.y - rawVel.y)).toBeLessThan(2.5);

    // Verify observatory packet completeness
    expect(frame.observatory).not.toBeNull();
    expect(frame.observatory!.clades.length).toBeGreaterThan(0);
    expect(frame.observatory!.epochs.length).toBeGreaterThanOrEqual(1);
    expect(frame.observatory!.challenges.length).toBe(4);
    expect(frame.observatory!.fieldNotes.length).toBeGreaterThan(0);
    expect(frame.observatory!.oceanStats.meanSalinityPsu).toBeGreaterThan(0);
  });

  it('packs RG8 bufBio with biofilm in even indices (R) and salinity in odd indices (G)', () => {
    const world = new PelagosWorld(20270824);
    world.loadScenario(getScenarioById('brine-abyss'));

    // Seed an explicit known biofilm + salinity pair at two interior cells
    const cols = world.fluid.cols;
    const rows = world.fluid.rows;
    const topIdx = 6 * cols + 64;
    const botIdx = (rows - 7) * cols + 64;
    world.fluid.biofilm[topIdx] = 0.8;
    world.fluid.salinity[topIdx] = 0.2;
    world.fluid.biofilm[botIdx] = 0.1;
    world.fluid.salinity[botIdx] = 0.9;

    const buffers = createFrameBuffers(cols, rows);
    expect(buffers.bufBio.length).toBe(cols * rows * 2);

    const frame = packWorldFrame(world, buffers, {
      selectedCreatureId: null,
      showTrails: false,
      includeObservatory: true,
      simMsPerTick: 0.5,
      jumpingRemaining: 0,
    });

    // Even index = R (biofilm), Odd index = G (salinity); match Float32Array quantization
    const quantize = (v: number) => (Math.fround(v) * 255 + 0.5) | 0;
    expect(frame.buffers.bufBio[topIdx * 2]).toBe(quantize(0.8));
    expect(frame.buffers.bufBio[topIdx * 2 + 1]).toBe(quantize(0.2));
    expect(frame.buffers.bufBio[botIdx * 2]).toBe(quantize(0.1));
    expect(frame.buffers.bufBio[botIdx * 2 + 1]).toBe(quantize(0.9));

    // Stratified Brine Abyss oceanStats reflects strong bottom-vs-top salinity contrast
    expect(frame.observatory!.oceanStats.haloclineDeltaPsu).toBeGreaterThan(20);
  });
});
