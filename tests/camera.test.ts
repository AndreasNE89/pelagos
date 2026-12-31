import { describe, expect, it } from 'vitest';
import { Camera } from '../src/render/camera';
import { WORLD_HEIGHT, WORLD_WIDTH } from '../src/sim/types';

describe('Microscope Camera Geometry', () => {
  it('round-trips screen and world coordinates accurately across pan and zoom', () => {
    const cam = new Camera();
    cam.resize(1440, 900);
    cam.focusOn(610, 410, 2.4);
    for (let i = 0; i < 40; i++) cam.update(1 / 30);

    const worldPt = cam.screenToWorld(320, 240);
    const screenPt = cam.worldToScreen(worldPt.x, worldPt.y);

    expect(screenPt.x).toBeCloseTo(320, 4);
    expect(screenPt.y).toBeCloseTo(240, 4);
  });

  it('anchors zoomAtScreen on the cursor or pinch midpoint', () => {
    const cam = new Camera();
    cam.resize(1280, 720);
    cam.focusOn(800, 450, 1.6);
    for (let i = 0; i < 60; i++) cam.update(1 / 30);

    const anchorScreenX = 420;
    const anchorScreenY = 260;
    const beforeWorld = cam.screenToWorld(anchorScreenX, anchorScreenY);

    cam.zoomAtScreen(1.5, anchorScreenX, anchorScreenY);
    for (let i = 0; i < 60; i++) cam.update(1 / 30);

    const afterWorld = cam.screenToWorld(anchorScreenX, anchorScreenY);
    expect(afterWorld.x).toBeCloseTo(beforeWorld.x, 0);
    expect(afterWorld.y).toBeCloseTo(beforeWorld.y, 0);
  });

  it('reports consistent visible half-extents and world UV bounds', () => {
    const cam = new Camera();
    cam.resize(1600, 900);
    cam.focusOn(800, 450, 2.0);
    for (let i = 0; i < 60; i++) cam.update(1 / 30);

    const { halfW, halfH } = cam.getVisibleHalfExtents();
    expect(halfW).toBeCloseTo(WORLD_WIDTH * 0.25, 0);
    expect(halfH).toBeCloseTo(WORLD_HEIGHT * 0.25, 0);

    const [u0, v0, u1, v1] = cam.getVisibleWorldUV();
    expect(u1 - u0).toBeCloseTo(0.5, 2);
    expect(v1 - v0).toBeCloseTo(0.5, 2);
  });
});
