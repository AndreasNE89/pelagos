import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import { PUZZLES, computePuzzleStars, getPuzzleById } from '../src/sim/puzzles';
import { executeWorldCommand } from '../src/sim/commandRunner';

const noopHooks = {
  onResetJump: () => {},
  onStartJump: () => {},
  onExportSnapshot: () => {},
};

function stepUntilDone(world: PelagosWorld, maxTicks: number): void {
  for (let i = 0; i < maxTicks; i++) {
    world.step();
    if (world.puzzleRuntime && world.puzzleRuntime.status !== 'playing') {
      break;
    }
  }
}

describe('Pelagos Field Trials Puzzle Campaign', () => {
  it('enforces locked tools, finite charges, charge refunds on removal, and par star scoring', () => {
    const world = new PelagosWorld();
    const trial1 = getPuzzleById('current-shepherd');
    world.loadPuzzle(trial1);

    // Locked tool (vent) is blocked
    const locked = executeWorldCommand(world, { type: 'ventToggle', x: 800, y: 450 }, noopHooks);
    expect(locked.toast).toContain('locked');
    expect(world.vents.length).toBe(0);

    // Trial 1 grants 2 Jet charges
    expect(world.puzzlePacket?.toolCharges.jet).toBe(2);
    executeWorldCommand(world, { type: 'jetAdd', x: 500, y: 450, angle: 0, strength: 1.4, radius: 56 }, noopHooks);
    expect(world.jets.length).toBe(1);
    expect(world.puzzlePacket?.toolCharges.jet).toBe(1);
    expect(world.puzzlePacket?.actionsUsed).toBe(1);

    executeWorldCommand(world, { type: 'jetAdd', x: 740, y: 450, angle: 0, strength: 1.4, radius: 56 }, noopHooks);
    expect(world.jets.length).toBe(2);
    expect(world.puzzlePacket?.toolCharges.jet).toBe(0);

    // Third jet is refused when out of charges
    const depleted = executeWorldCommand(world, { type: 'jetAdd', x: 900, y: 450, angle: 0, strength: 1.4, radius: 56 }, noopHooks);
    expect(depleted.toast).toContain('No jet charges');
    expect(world.jets.length).toBe(2);

    // Removing a placed jet refunds +1 charge cleanly
    executeWorldCommand(world, { type: 'jetRemove', x: 740, y: 450, maxDist: 40 }, noopHooks);
    expect(world.jets.length).toBe(1);
    expect(world.puzzlePacket?.toolCharges.jet).toBe(1);

    // Par star scoring
    expect(computePuzzleStars(trial1, trial1.parTicks - 20, trial1.parActions)).toBe(3);
    expect(computePuzzleStars(trial1, trial1.parTicks + 40, trial1.parActions)).toBe(2);
    expect(computePuzzleStars(trial1, trial1.parTicks + 40, trial1.parActions + 3)).toBe(1);

    // Retrying with a new runId resets state cleanly and tags the packet with the new runId
    executeWorldCommand(world, { type: 'loadPuzzle', puzzleId: 'current-shepherd', runId: 7 }, noopHooks);
    expect(world.puzzlePacket?.runId).toBe(7);
    expect(world.puzzlePacket?.status).toBe('playing');
    expect(world.puzzlePacket?.actionsUsed).toBe(0);
    expect(world.puzzlePacket?.toolCharges.jet).toBe(2);
  });

  it('guarantees none of the 8 trials auto-win without player intervention', () => {
    for (const puzzle of PUZZLES) {
      const world = new PelagosWorld();
      world.loadPuzzle(puzzle);
      // Sample up to min(puzzle.timeLimitTicks, 900) ticks of passive inaction
      stepUntilDone(world, Math.min(puzzle.timeLimitTicks, 950));
      expect(world.puzzleRuntime?.status, `Trial "${puzzle.id}" should not auto-win without player input`).not.toBe('won');
    }
  }, 45000);

  it('Trial 1 (Current Shepherd) is cleanly solvable with 1-2 directional jets', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('current-shepherd'));

    executeWorldCommand(world, { type: 'jetAdd', x: 460, y: 450, angle: 0, strength: 1.75, radius: 64 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 780, y: 450, angle: 0, strength: 1.75, radius: 64 }, noopHooks);
    stepUntilDone(world, 900);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('Trial 2 (Breach the Barrier) is cleanly solvable by carving the basalt wall and guiding grazers east', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('breach-barrier'));

    // Carve a wide central breach through x = 760
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 760, y0: 360, x1: 760, y1: 540, radius: 42, solid: false }, noopHooks);
    // Drop chemotaxis trail + gentle rightward stir
    executeWorldCommand(
      world,
      { type: 'feed', x: 760, y: 450, amount: 1.2, radius: 72, detritusCount: 8, spread: 40, energy: 12, consumeCharge: true },
      noopHooks
    );
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'stir' }, noopHooks);
    for (let s = 0; s < 8; s++) {
      executeWorldCommand(world, { type: 'stir', x: 520 + s * 55, y: 450, vx: 260, vy: 0, radius: 76 }, noopHooks);
    }
    stepUntilDone(world, 1050);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(1);
  });

  it('Trial 3 (Abyssal Hearth) is cleanly solvable with 2 hydrothermal vents beneath the trench', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('abyssal-hearth'));

    executeWorldCommand(world, { type: 'ventToggle', x: 730, y: 585 }, noopHooks);
    executeWorldCommand(world, { type: 'ventToggle', x: 870, y: 585 }, noopHooks);
    stepUntilDone(world, 840);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBe(3);
  });

  it('Trial 4 (Predator Lockdown) is cleanly solvable by sealing the central bulkhead gate', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('predator-lockdown'));

    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 660, y0: 270, x1: 660, y1: 630, radius: 30, solid: true }, noopHooks);
    stepUntilDone(world, 780);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBe(3);
  });

  it('Trial 5 (Nutrient Siphon) is cleanly solvable by carving a siphon nozzle and aiming jets east', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('nutrient-siphon'));

    // Carve an opening right through the dam at x = 720
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 720, y0: 380, x1: 720, y1: 520, radius: 44, solid: false }, noopHooks);
    // Aim 2 rightward relay jets pumping the emerald western plume directly into the East Lagoon
    executeWorldCommand(world, { type: 'jetAdd', x: 520, y: 450, angle: 0, strength: 1.85, radius: 68 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 790, y: 450, angle: 0, strength: 1.85, radius: 68 }, noopHooks);
    stepUntilDone(world, 960);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('Trial 6 (Cleaning Station) is cleanly solvable by spawning agile cleaners near wounded predators', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('cleaning-station'));

    // Spawn 6 cleaner polychaetes directly near the wounded hosts inside the atoll lagoon
    for (let i = 0; i < 6; i++) {
      const host = world.creatures[i % Math.max(1, world.creatures.length)];
      executeWorldCommand(
        world,
        { type: 'spawnArchetype', archetype: 'grazer', x: host.x + 22, y: host.y + 10 },
        noopHooks
      );
    }
    stepUntilDone(world, 900);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('Trial 7 (Echoes in the Canyon) is cleanly solvable by building basalt reflectors and firing sonar pings', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('echoes-canyon'));

    // Sculpt two curved reflector walls flanking the basin
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 620, y0: 290, x1: 620, y1: 610, radius: 28, solid: true }, noopHooks);
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 980, y0: 290, x1: 980, y1: 610, radius: 28, solid: true }, noopHooks);

    // Emit 2 active sonar pings spaced 45 ticks apart
    executeWorldCommand(world, { type: 'sonarPing', x: 800, y: 450 }, noopHooks);
    stepUntilDone(world, 45);
    if (world.puzzleRuntime?.status === 'playing') {
      executeWorldCommand(world, { type: 'sonarPing', x: 800, y: 450 }, noopHooks);
      stepUntilDone(world, 120);
    }

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBe(3);
  });

  it('Trial 8 (Darwins Crucible) is cleanly solvable via UV mutagenesis, hydrothermal vent, and niche radiation', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('darwins-crucible'));

    // Place a warm hydrothermal vent and trigger 4 UV Mutagen bursts on distinct clusters
    executeWorldCommand(world, { type: 'ventToggle', x: 1080, y: 740 }, noopHooks);
    executeWorldCommand(world, { type: 'mutagen', x: 640, y: 420, radius: 165 }, noopHooks);
    executeWorldCommand(world, { type: 'mutagen', x: 960, y: 480, radius: 165 }, noopHooks);
    executeWorldCommand(
      world,
      { type: 'feed', x: 800, y: 450, amount: 1.5, radius: 120, detritusCount: 10, spread: 80, energy: 14, consumeCharge: true },
      noopHooks
    );

    stepUntilDone(world, 300);
    if (world.puzzleRuntime?.status === 'playing') {
      executeWorldCommand(world, { type: 'mutagen', x: 760, y: 380, radius: 175 }, noopHooks);
      executeWorldCommand(world, { type: 'mutagen', x: 920, y: 520, radius: 175 }, noopHooks);
    }
    stepUntilDone(world, 2100);

    expect(world.puzzlePacket?.status).toBe('won');
  }, 20000);
});
