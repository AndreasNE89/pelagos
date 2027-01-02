import { describe, expect, it } from 'vitest';
import {
  ACOUSTIC_STRIDE,
  AcousticEchoEmission,
  AcousticSenseOut,
  acousticCodeToKind,
  acousticKindToCode,
  clearAcousticSense,
  createAcousticPool,
  deriveCallSignature,
  formatCallLabel,
  senseAcousticWaves,
  stepAcousticWave,
} from '../src/sim/acoustics';
import { createArchetypeGenome } from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';
import { FluidField } from '../src/sim/fluid';
import { PelagosWorld } from '../src/sim/world';
import { getScenarioById } from '../src/sim/scenarios';
import { createFrameBuffers, packWorldFrame } from '../src/sim/framePacker';

describe('Bioacoustics & Echolocation System', () => {
  it('derives distinct morphology-grounded call signatures and frequencies across archetypes', () => {
    const rng = new PRNG(42);
    const predator = createArchetypeGenome('predator', rng);
    const medusa = createArchetypeGenome('medusa', rng);
    const grazer = createArchetypeGenome('grazer', rng);

    const predCall = deriveCallSignature(predator, false);
    const medCall = deriveCallSignature(medusa, false);
    const grazeCall = deriveCallSignature(grazer, false);
    const alarmCall = deriveCallSignature(grazer, true);

    expect(predCall.kind).toBe('click');
    expect(predCall.arcHalf).toBeLessThan(1.2);
    expect(medCall.kind).toBe('song');
    expect(medCall.freqHz).toBeLessThan(predCall.freqHz);
    expect(grazeCall.kind).toBe('chirp');
    expect(alarmCall.kind).toBe('alarm');

    expect(formatCallLabel(predator)).toMatch(/^Click · \d+ Hz$/);
    expect(formatCallLabel(medusa)).toMatch(/^Song · \d+ Hz$/);

    // Lossless kind<->float code mapping used by zero-copy Worker buffers
    for (const k of ['click', 'chirp', 'song', 'alarm', 'echo'] as const) {
      expect(acousticCodeToKind(acousticKindToCode(k))).toBe(k);
    }
  });

  it('physically reflects primary wavefronts off basalt reefs into calcite echo arcs once per sector', () => {
    const fluid = new FluidField();
    fluid.reset(0.26);
    fluid.setSolidDisk(460, 450, 56, true);

    const pool = createAcousticPool(4);
    const w = pool[0];
    w.active = true;
    w.x = 340;
    w.y = 450;
    w.radius = 20;
    w.maxRadius = 260;
    w.speed = 320;
    w.angle = 0;
    w.arcHalf = Math.PI;
    w.kind = 'click';
    w.sourceId = 7;
    w.sourceSpeciesId = 1;
    w.hue = 186;
    w.freqHz = 980;
    w.alpha = 0.9;
    w.reflectedMask = 0;

    const echoes: AcousticEchoEmission[] = [];
    for (let step = 0; step < 30; step++) {
      stepAcousticWave(w, 1 / 30, fluid, (e) => echoes.push(e));
    }

    expect(echoes.length).toBeGreaterThanOrEqual(1);
    // Outward normal from rock center (460, 450) toward emitter (340, 450) points left (|angle| > PI/2)
    expect(Math.abs(echoes[0].angle)).toBeGreaterThan(Math.PI * 0.5);
    expect(echoes[0].sourceId).toBe(7);
    expect(echoes[0].maxRadius).toBeGreaterThan(40);
  });

  it('couples sonar clicks, alarm eavesdropping, conspecific choruses, and reef echoes into sensory cues', () => {
    const world = new PelagosWorld(101);
    world.loadScenario(getScenarioById('tidepool-dawn'));
    const grazer = world.creatures.find((c) => c.genome.trophic < 0.35)!;
    grazer.x = 500;
    grazer.y = 400;
    grazer.angle = 0; // facing right (+x)

    const out: AcousticSenseOut = {
      preyLeft: 0,
      preyRight: 0,
      threatLeft: 0,
      threatRight: 0,
      chorus: 0,
      echoAvoidX: 0,
      echoAvoidY: 0,
      heardEcho: false,
      heardChorus: false,
      heardThreatPing: false,
    };

    // Predator click arriving from grazer's left side (-y relative to +x heading)
    const waves = createAcousticPool(4);
    waves[0] = {
      active: true,
      x: 500,
      y: 320,
      radius: 80,
      maxRadius: 240,
      speed: 280,
      angle: Math.PI * 0.5,
      arcHalf: 0.9,
      kind: 'click',
      sourceId: 999,
      sourceSpeciesId: 999,
      sourceTrophic: 0.85,
      hue: 12,
      freqHz: 1100,
      alpha: 0.8,
      reflectedMask: 0,
    };
    senseAcousticWaves(grazer, waves, out);
    expect(out.heardThreatPing).toBe(true);
    expect(out.threatLeft).toBeGreaterThan(0.2);

    // Conspecific chirp triggers bioluminescent chorus resonance
    clearAcousticSense(out);
    waves[0].kind = 'chirp';
    waves[0].sourceSpeciesId = grazer.speciesId;
    waves[0].sourceTrophic = grazer.genome.trophic;
    senseAcousticWaves(grazer, waves, out);
    expect(out.heardChorus).toBe(true);
    expect(out.chorus).toBeGreaterThan(0.2);

    // Own reflected reef echo steers organism away from rock wall
    clearAcousticSense(out);
    waves[0].kind = 'echo';
    waves[0].sourceId = grazer.id;
    waves[0].x = 580;
    waves[0].y = 400;
    waves[0].radius = 80;
    waves[0].angle = Math.PI;
    senseAcousticWaves(grazer, waves, out);
    expect(out.heardEcho).toBe(true);
    expect(out.echoAvoidX).toBeLessThan(0); // pushed left, away from rock at x=580
  });

  it('propagates world sonarPing echoes off Darwin Labyrinth reefs and packs acoustic buffers cleanly', () => {
    const world = new PelagosWorld(20270101);
    world.loadScenario(getScenarioById('darwins-labyrinth'));
    // Center corridor is flanked closely by basalt canyon walls
    expect(world.sonarPing(800, 450)).toBe(true);

    let sawEchoEvent = false;
    for (let i = 0; i < 45; i++) {
      world.step();
      for (const ev of world.drainEvents()) {
        if (ev.type === 'acoustic' && ev.acousticKind === 'echo') {
          sawEchoEvent = true;
        }
      }
    }

    const stats = world.getAcousticTelemetry();
    expect(stats.callsPerMin).toBeGreaterThan(0);
    expect(stats.echoesPerMin).toBeGreaterThan(0);
    expect(sawEchoEvent).toBe(true);

    const frame = packWorldFrame(world, createFrameBuffers(), {
      selectedCreatureId: null,
      showTrails: false,
      includeObservatory: true,
      simMsPerTick: 0.5,
      jumpingRemaining: 0,
    });
    expect(frame.observatory?.acoustics.callsPerMin).toBe(stats.callsPerMin);
    expect(frame.acousticCount).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < frame.acousticCount * ACOUSTIC_STRIDE; i++) {
      expect(Number.isFinite(frame.buffers.acoustics[i])).toBe(true);
    }
    if (frame.acousticCount > 0) {
      expect(frame.buffers.acoustics[8]).toBeGreaterThan(80);
    }
  });
});
