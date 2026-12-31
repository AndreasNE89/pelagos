import { describe, expect, it } from 'vitest';
import { computeSpatialAudio, computeVentProximity } from '../src/audio/hydrophone';
import { HydrothermalVent } from '../src/sim/types';

describe('Spatial Camera-Relative Hydrophone Acoustics', () => {
  it('centers stereo pan directly on the camera focus regardless of world coordinates', () => {
    const viewport = {
      camX: 280,
      camY: 220,
      visHalfW: 200,
      visHalfH: 120,
      zoom: 2.5,
    };

    const center = computeSpatialAudio(280, 220, viewport);
    const leftEdge = computeSpatialAudio(80, 220, viewport);
    const rightEdge = computeSpatialAudio(480, 220, viewport);

    expect(center.pan).toBeCloseTo(0, 5);
    expect(leftEdge.pan).toBeCloseTo(-0.85, 2);
    expect(rightEdge.pan).toBeCloseTo(0.85, 2);
    expect(center.gain).toBeGreaterThan(1.0); // zoom proximity focus boost
  });

  it('attenuates distant off-screen events while honoring minGainFloor for global milestones', () => {
    const viewport = {
      camX: 300,
      camY: 300,
      visHalfW: 180,
      visHalfH: 110,
      zoom: 3.0,
    };

    const near = computeSpatialAudio(310, 305, viewport);
    const far = computeSpatialAudio(1450, 820, viewport);
    const farMilestone = computeSpatialAudio(1450, 820, viewport, 0.35);

    expect(far.gain).toBeLessThan(near.gain * 0.2);
    expect(farMilestone.gain).toBeGreaterThanOrEqual(0.35);
  });

  it('scales hydrothermal vent rumble smoothly with lens proximity and intensity', () => {
    const vents: HydrothermalVent[] = [
      { id: 1, x: 520, y: 800, strength: 1.4, radius: 55, temperature: 0.96 },
    ];
    const nearViewport = { camX: 525, camY: 790, visHalfW: 220, visHalfH: 140, zoom: 2.6 };
    const farViewport = { camX: 1450, camY: 120, visHalfW: 220, visHalfH: 140, zoom: 2.6 };

    const nearProx = computeVentProximity(vents, 1.2, nearViewport);
    const farProx = computeVentProximity(vents, 1.2, farViewport);
    const mutedProx = computeVentProximity(vents, 0, nearViewport);

    expect(nearProx).toBeGreaterThan(0.5);
    expect(farProx).toBeLessThan(nearProx * 0.15);
    expect(mutedProx).toBe(0);
  });
});
