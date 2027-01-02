import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import { PUZZLES } from '../src/sim/puzzles';

function stepUntilDone(world: PelagosWorld, maxTicks: number): void {
  for (let i = 0; i < maxTicks; i++) {
    world.step();
    if (world.puzzleRuntime && world.puzzleRuntime.status !== 'playing') {
      break;
    }
  }
}

describe('Pelagos Field Trials Passive No-Auto-Win Proofs', () => {
  it.each(PUZZLES.map((p) => [p.id, p] as const))(
    'Trial %s does not auto-win without player intervention across full timeLimitTicks',
    (_id, puzzle) => {
      const world = new PelagosWorld();
      world.loadPuzzle(puzzle);
      stepUntilDone(world, puzzle.timeLimitTicks);
      expect(
        world.puzzleRuntime?.status,
        `Trial "${puzzle.id}" should fail (never auto-win) without player input across ${puzzle.timeLimitTicks} ticks`
      ).toBe('failed');
    },
    30000
  );
});
