import { describe, expect, it } from 'vitest';
import { PelagosWorld } from '../src/sim/world';
import {
  PUZZLES,
  computePuzzleStars,
  getDailyPuzzle,
  getPuzzleById,
  isDailyPuzzleId,
  measureZoneMeanField,
} from '../src/sim/puzzles';
import { executeWorldCommand } from '../src/sim/commandRunner';
import { createArchetypeGenome } from '../src/sim/genome';
import { createFrameBuffers, packWorldFrame } from '../src/sim/framePacker';
import { SimClient, sanitizeStalePuzzleFrame } from '../src/sim/simClient';
import {
  getDailyDateKey,
  getDailyStreak,
  getSolvedCount,
  getTotalStars,
  loadTrialProgress,
  recordTrialVictory,
} from '../src/ui/puzzleStorage';

const noopHooks = {
  onResetJump: () => {},
  onStartJump: () => {},
  onExportSnapshot: () => {},
  onExportWav: () => {},
};

function stepUntilDone(world: PelagosWorld, maxTicks: number): void {
  for (let i = 0; i < maxTicks; i++) {
    world.step();
    if (world.puzzleRuntime && world.puzzleRuntime.status !== 'playing') {
      break;
    }
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function withMockLocalStorage(fn: (storage: Storage) => void): void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const mock = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  });
  try {
    fn(mock);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', prevDescriptor);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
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

  it('registers all 12 campaign field trials with unique ids', () => {
    expect(PUZZLES.length).toBe(12);
    expect(new Set(PUZZLES.map((p) => p.id)).size).toBe(12);
  });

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

  it('Trial 9 (Calcifying Reef) is cleanly solvable by channeling western plumes and feeding the central outcrops', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('calcifying-reef'));

    // Reef tool is locked in Trial 9
    expect(world.canUseTool('rock').ok).toBe(false);

    // Channel western mineral reservoir onto the sunlit central outcrops + feed beside outcrops
    executeWorldCommand(world, { type: 'jetAdd', x: 430, y: 450, angle: 0, strength: 1.7, radius: 68 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 640, y: 450, angle: 0, strength: 1.5, radius: 64 }, noopHooks);
    executeWorldCommand(
      world,
      { type: 'feed', x: 840, y: 450, amount: 1.5, radius: 130, detritusCount: 6, spread: 60, energy: 12, consumeCharge: true },
      noopHooks
    );
    executeWorldCommand(world, { type: 'feedStrokeEnd' }, noopHooks);
    stepUntilDone(world, 720);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.totalReefAccreted).toBeGreaterThanOrEqual(10);
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('Trial 10 (Pelagic Capstone) is cleanly solvable via hydrothermal vents, basalt reflectors, and active sonar', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('pelagic-capstone'));

    // Place 2 hydrothermal vents beneath the southern abyssal trench (center 800, 590, r=205)
    executeWorldCommand(world, { type: 'ventToggle', x: 740, y: 690 }, noopHooks);
    executeWorldCommand(world, { type: 'ventToggle', x: 860, y: 690 }, noopHooks);

    // Build two basalt reflector walls flanking the basin
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 620, y0: 270, x1: 620, y1: 560, radius: 28, solid: true }, noopHooks);
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    executeWorldCommand(world, { type: 'rockLine', x0: 980, y0: 270, x1: 980, y1: 560, radius: 28, solid: true }, noopHooks);

    // Emit active sonar pings to bounce >= 6 basalt reef echoes while trench warms
    executeWorldCommand(world, { type: 'sonarPing', x: 800, y: 420 }, noopHooks);
    stepUntilDone(world, 50);
    if (world.puzzleRuntime?.status === 'playing' && world.totalReefEchoes < 6) {
      executeWorldCommand(world, { type: 'sonarPing', x: 800, y: 420 }, noopHooks);
    }
    stepUntilDone(world, 700);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.totalReefEchoes).toBeGreaterThanOrEqual(6);
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('Trial 11 (Halocline Crossing) is cleanly solvable with deep vents and upward jets', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('halocline-crossing'));
    expect(world.fluid.haloclineContrast).toBeGreaterThan(0.5);

    // Place 2 deep hydrothermal vents and aim 2 upward jets through the halocline
    executeWorldCommand(world, { type: 'ventToggle', x: 640, y: 780 }, noopHooks);
    executeWorldCommand(world, { type: 'ventToggle', x: 960, y: 780 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 740, y: 640, angle: -Math.PI / 2, strength: 1.8, radius: 68 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 860, y: 640, angle: -Math.PI / 2, strength: 1.8, radius: 68 }, noopHooks);
    stepUntilDone(world, 720);

    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(2);
  });

  it('generates deterministic Daily Procedural Trials rotating across all 4 archetypes', () => {
    const dates = ['2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13'] as const;
    const dailies = dates.map((d) => getDailyPuzzle(d));

    // Determinism: repeating same date yields identical id, seed, title, and zone coordinates
    const again = getDailyPuzzle('2027-03-10');
    expect(again.id).toBe(dailies[0].id);
    expect(again.seed).toBe(dailies[0].seed);
    expect(again.title).toBe(dailies[0].title);
    expect(again.zones).toEqual(dailies[0].zones);

    // ID helper & resolver
    expect(isDailyPuzzleId('daily-2027-03-10')).toBe(true);
    expect(isDailyPuzzleId('current-shepherd')).toBe(false);
    expect(isDailyPuzzleId('daily-bad')).toBe(false);
    expect(getPuzzleById('daily-2027-03-10').seed).toBe(dailies[0].seed);

    // 4 consecutive dates cover all 4 distinct procedural archetypes
    const titles = new Set(dailies.map((p) => p.title));
    expect(titles).toEqual(
      new Set(['Current Channel', 'Abyssal Thermal', 'Halocline Overturn', 'Echo Basin'])
    );

    // Packet carries isDaily & dateKey metadata cleanly
    const w = new PelagosWorld();
    w.loadPuzzle(dailies[0]);
    expect(w.puzzlePacket?.isDaily).toBe(true);
    expect(w.puzzlePacket?.dateKey).toBe('2027-03-10');
  });

  it.each(['2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13'] as const)(
    'Daily Procedural Trial %s does not auto-win passively across full timeLimitTicks',
    (dateKey) => {
      const daily = getDailyPuzzle(dateKey);
      const world = new PelagosWorld();
      world.loadPuzzle(daily);
      stepUntilDone(world, daily.timeLimitTicks);
      expect(
        world.puzzleRuntime?.status,
        `Daily "${daily.id}" (${daily.title}) must fail without player input`
      ).toBe('failed');
    },
    30000
  );

  it('all 4 Daily Procedural Trial archetypes are deterministically solvable', () => {
    const dates = ['2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13'] as const;
    for (const dateKey of dates) {
      const daily = getDailyPuzzle(dateKey);
      const world = new PelagosWorld();
      world.loadPuzzle(daily);
      const z = daily.zones[0];

      if (daily.title === 'Current Channel') {
        executeWorldCommand(world, { type: 'jetAdd', x: z.x - 680, y: z.y, angle: 0, strength: 1.8, radius: 66 }, noopHooks);
        executeWorldCommand(world, { type: 'jetAdd', x: z.x - 360, y: z.y, angle: 0, strength: 1.8, radius: 66 }, noopHooks);
        stepUntilDone(world, daily.timeLimitTicks);
      } else if (daily.title === 'Abyssal Thermal') {
        executeWorldCommand(world, { type: 'ventToggle', x: z.x - 70, y: z.y + 125 }, noopHooks);
        executeWorldCommand(world, { type: 'ventToggle', x: z.x + 70, y: z.y + 125 }, noopHooks);
        stepUntilDone(world, daily.timeLimitTicks);
      } else if (daily.title === 'Halocline Overturn') {
        executeWorldCommand(world, { type: 'ventToggle', x: z.x - 140, y: 780 }, noopHooks);
        executeWorldCommand(world, { type: 'ventToggle', x: z.x + 140, y: 780 }, noopHooks);
        executeWorldCommand(world, { type: 'jetAdd', x: z.x - 60, y: 640, angle: -Math.PI / 2, strength: 1.8, radius: 68 }, noopHooks);
        executeWorldCommand(world, { type: 'jetAdd', x: z.x + 60, y: 640, angle: -Math.PI / 2, strength: 1.8, radius: 68 }, noopHooks);
        stepUntilDone(world, daily.timeLimitTicks);
      } else {
        // Echo Basin
        executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
        executeWorldCommand(world, { type: 'rockLine', x0: z.x - 180, y0: z.y - 160, x1: z.x - 180, y1: z.y + 160, radius: 28, solid: true }, noopHooks);
        executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
        executeWorldCommand(world, { type: 'rockLine', x0: z.x + 180, y0: z.y - 160, x1: z.x + 180, y1: z.y + 160, radius: 28, solid: true }, noopHooks);
        executeWorldCommand(world, { type: 'sonarPing', x: z.x, y: z.y }, noopHooks);
        stepUntilDone(world, 45);
        if (world.puzzleRuntime?.status === 'playing') {
          executeWorldCommand(world, { type: 'sonarPing', x: z.x, y: z.y }, noopHooks);
          stepUntilDone(world, 140);
        }
      }

      expect(world.puzzlePacket?.status, `Daily archetype "${daily.title}" (${dateKey}) should be solvable`).toBe('won');
    }
  }, 25000);

  it('computes Daily Trial streaks accurately across today, yesterday continuation, month rollovers, and malformed keys', () => {
    expect(getDailyDateKey(new Date(2027, 2, 5))).toBe('2027-03-05');
    expect(getDailyStreak({}, '2027-03-05')).toBe(0);

    const rec = { stars: 3, bestTicks: 200, bestActions: 2, solvedAt: 1000 };

    // Solved today only -> 1
    expect(getDailyStreak({ 'daily-2027-03-01': rec }, '2027-03-01')).toBe(1);

    // Consecutive across month boundary (Feb 27, Feb 28, Mar 1) -> 3
    const acrossMonth = {
      'daily-2027-02-27': rec,
      'daily-2027-02-28': rec,
      'daily-2027-03-01': rec,
      'current-shepherd': rec,
    };
    expect(getDailyStreak(acrossMonth, '2027-03-01')).toBe(3);

    // Today not solved yet, yesterday & day before solved -> streak continues (2)
    expect(
      getDailyStreak(
        {
          'daily-2027-02-28': rec,
          'daily-2027-03-01': rec,
        },
        '2027-03-02'
      )
    ).toBe(2);

    // Broken streak (last solve 2 days ago) -> 0
    expect(getDailyStreak({ 'daily-2027-02-28': rec }, '2027-03-02')).toBe(0);

    // Malformed todayKey & invalid calendar dates return 0 safely
    expect(getDailyStreak(acrossMonth, '2027-02-30')).toBe(0);
    expect(getDailyStreak(acrossMonth, 'not-a-date')).toBe(0);
    expect(getDailyStreak(acrossMonth, '__proto__')).toBe(0);
  });

  it('paused Reef wiggle on Trial 4 does not advance sustainTicks or win at tick 0, and paused refreshes do not decay sustain', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('predator-lockdown'));
    expect(world.tick).toBe(0);

    // 400 rockLine pointermove calls while paused at tick 0
    executeWorldCommand(world, { type: 'puzzleStrokeStart', tool: 'rock' }, noopHooks);
    for (let i = 0; i < 400; i++) {
      const x = 660 + (i % 2 === 0 ? -4 : 4);
      executeWorldCommand(
        world,
        { type: 'rockLine', x0: x, y0: 420, x1: x + 2, y1: 424, radius: 18, solid: true },
        noopHooks
      );
    }

    expect(world.tick).toBe(0);
    expect(world.puzzleRuntime?.sustainTicks['safe-nursery'] ?? 0).toBe(0);
    expect(world.puzzleRuntime?.status).toBe('playing');
    expect(world.puzzlePacket?.status).toBe('playing');
    expect(world.puzzleRuntime?.wonTick).toBeNull();
    expect(world.puzzleRuntime?.completedObjIds.size).toBe(0);
    expect(world.pendingEvents.length).toBe(0);

    // Paused rockLine / refreshPuzzlePacket on sustain-decaying trials (e.g. Trial 2) must not decay sustainTicks
    const world2 = new PelagosWorld();
    world2.loadPuzzle(getPuzzleById('breach-barrier'));
    world2.puzzleRuntime!.sustainTicks['lagoon'] = 25;
    for (let i = 0; i < 10; i++) {
      executeWorldCommand(
        world2,
        { type: 'rockLine', x0: 760, y0: 440, x1: 760, y1: 450, radius: 16, solid: false },
        noopHooks
      );
      world2.refreshPuzzlePacket();
    }
    expect(world2.puzzleRuntime?.sustainTicks['lagoon']).toBe(25);
    expect(world2.puzzleRuntime?.status).toBe('playing');
  });

  it('rejects Observatory sandbox commands during active trials and leaves world untouched', () => {
    const sandboxWorld = new PelagosWorld();
    const snapshot = sandboxWorld.exportSnapshot();

    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('current-shepherd'));
    const beforeConfig = { ...world.config };
    const beforeCreatureCount = world.creatures.length;
    const firstCreatureId = world.creatures[0].id;
    const firstCladeId = world.creatures[0].speciesId;

    const cfgRes = executeWorldCommand(
      world,
      { type: 'setConfig', patch: { sunlight: 1.5, mutationRate: 0.65, diurnalCycle: true } },
      noopHooks
    );
    expect(cfgRes.toast).toContain('locked during field trials');
    expect(world.config).toEqual(beforeConfig);

    const customGenome = createArchetypeGenome('predator', world.rng);
    const spawnRes = executeWorldCommand(
      world,
      { type: 'spawnGenome', genome: customGenome, x: 800, y: 450, count: 3, label: 'Apex' },
      noopHooks
    );
    expect(spawnRes.toast).toContain('disabled during field trials');
    expect(world.creatures.length).toBe(beforeCreatureCount);

    const importRes = executeWorldCommand(world, { type: 'importSnapshot', snapshot }, noopHooks);
    expect(importRes.toast).toContain('Sandbox mode');
    expect(world.activePuzzle?.id).toBe('current-shepherd');
    expect(world.creatures.length).toBe(beforeCreatureCount);

    // Additional sandbox-only commands remain blocked in trials
    expect(executeWorldCommand(world, { type: 'cloneCreature', id: firstCreatureId }, noopHooks).toast).toContain(
      'disabled during field trials'
    );
    expect(executeWorldCommand(world, { type: 'mutateCreature', id: firstCreatureId }, noopHooks).toast).toContain(
      'Mutagen'
    );
    expect(
      executeWorldCommand(world, { type: 'reviveClade', cladeId: firstCladeId, x: 800, y: 450 }, noopHooks).toast
    ).toContain('Sandbox mode');
    expect(executeWorldCommand(world, { type: 'restoreEpoch', index: 0 }, noopHooks).toast).toContain(
      'Sandbox mode'
    );
    expect(
      executeWorldCommand(world, { type: 'applyReefTemplate', templateId: 'clear-reefs' }, noopHooks).toast
    ).toContain('disabled during field trials');
    expect(world.creatures.length).toBe(beforeCreatureCount);
  });

  it('enforces feed Worker stroke budget, rejects unauthorized uncharged feed, and resets budget on feedStrokeEnd', () => {
    const world = new PelagosWorld();
    const trial = getPuzzleById('cleaning-station'); // feed limit = 2
    world.loadPuzzle(trial);
    expect(trial.toolLimits.feed).toBe(2);

    const sumNutrients = () => {
      let s = 0;
      for (let i = 0; i < world.fluid.nutrients.length; i++) s += world.fluid.nutrients[i];
      return s;
    };

    // Uncharged feed before any charged stroke is completely rejected
    const n0 = sumNutrients();
    const d0 = world.detritus.length;
    executeWorldCommand(
      world,
      { type: 'feed', x: 800, y: 450, amount: 0.9, radius: 60, detritusCount: 5, spread: 30, energy: 12, consumeCharge: false },
      noopHooks
    );
    expect(sumNutrients()).toBe(n0);
    expect(world.detritus.length).toBe(d0);
    expect(world.puzzlePacket?.toolCharges.feed).toBe(2);
    expect(world.puzzlePacket?.actionsUsed).toBe(0);

    // Charged feed spends 1 charge, increments actionsUsed, and grants a 12-drop move budget
    executeWorldCommand(
      world,
      { type: 'feed', x: 800, y: 450, amount: 0.9, radius: 60, detritusCount: 4, spread: 30, energy: 12, consumeCharge: true },
      noopHooks
    );
    expect(world.puzzlePacket?.toolCharges.feed).toBe(1);
    expect(world.puzzlePacket?.actionsUsed).toBe(1);
    expect(world.puzzleFeedStrokeBudget).toBe(12);
    expect(world.detritus.length).toBe(d0 + 4);

    // 12 uncharged move drops succeed and consume the stroke budget down to 0
    for (let i = 0; i < 12; i++) {
      const prevDet = world.detritus.length;
      executeWorldCommand(
        world,
        { type: 'feed', x: 760 + i * 8, y: 450, amount: 0.3, radius: 48, detritusCount: 1, spread: 18, energy: 10, consumeCharge: false },
        noopHooks
      );
      expect(world.detritus.length).toBe(prevDet + 1);
    }
    expect(world.puzzleFeedStrokeBudget).toBe(0);

    // 13th uncharged move drop is rejected (no nutrients or detritus added)
    const nAfter12 = sumNutrients();
    const dAfter12 = world.detritus.length;
    executeWorldCommand(
      world,
      { type: 'feed', x: 860, y: 450, amount: 0.8, radius: 60, detritusCount: 3, spread: 20, energy: 10, consumeCharge: false },
      noopHooks
    );
    expect(sumNutrients()).toBe(nAfter12);
    expect(world.detritus.length).toBe(dAfter12);

    // Second charged stroke grants budget 12, then feedStrokeEnd immediately zeros budget
    executeWorldCommand(
      world,
      { type: 'feed', x: 800, y: 450, amount: 0.9, radius: 60, detritusCount: 2, spread: 20, energy: 12, consumeCharge: true },
      noopHooks
    );
    expect(world.puzzlePacket?.toolCharges.feed).toBe(0);
    expect(world.puzzlePacket?.actionsUsed).toBe(2);
    expect(world.puzzleFeedStrokeBudget).toBe(12);

    executeWorldCommand(world, { type: 'feedStrokeEnd' }, noopHooks);
    expect(world.puzzleFeedStrokeBudget).toBe(0);

    const nAfterEnd = sumNutrients();
    const dAfterEnd = world.detritus.length;
    executeWorldCommand(
      world,
      { type: 'feed', x: 820, y: 450, amount: 0.8, radius: 60, detritusCount: 3, spread: 20, energy: 10, consumeCharge: false },
      noopHooks
    );
    expect(sumNutrients()).toBe(nAfterEnd);
    expect(world.detritus.length).toBe(dAfterEnd);

    // Third charged stroke fails cleanly with out-of-charges toast
    const depleted = executeWorldCommand(
      world,
      { type: 'feed', x: 820, y: 450, amount: 0.8, radius: 60, detritusCount: 3, spread: 20, energy: 10, consumeCharge: true },
      noopHooks
    );
    expect(depleted.toast).toContain('No feed charges');
    expect(world.puzzleFeedStrokeBudget).toBe(0);
    expect(world.detritus.length).toBe(dAfterEnd);

    // On a trial where feed is locked (Trial 1), both charged and uncharged feed are rejected
    const lockedWorld = new PelagosWorld();
    lockedWorld.loadPuzzle(getPuzzleById('current-shepherd'));
    const lockedDet = lockedWorld.detritus.length;
    const lockedRes = executeWorldCommand(
      lockedWorld,
      { type: 'feed', x: 500, y: 450, amount: 1.0, radius: 60, detritusCount: 4, spread: 20, energy: 12, consumeCharge: true },
      noopHooks
    );
    expect(lockedRes.toast).toContain('locked');
    executeWorldCommand(
      lockedWorld,
      { type: 'feed', x: 500, y: 450, amount: 1.0, radius: 60, detritusCount: 4, spread: 20, energy: 12, consumeCharge: false },
      noopHooks
    );
    expect(lockedWorld.detritus.length).toBe(lockedDet);
  });

  it('keeps advancing ticks normally post-win and post-fail in stepMany and SimClient fallback loops', () => {
    // 1. Direct PelagosWorld post-win stepMany
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('abyssal-hearth'));
    executeWorldCommand(world, { type: 'ventToggle', x: 730, y: 585 }, noopHooks);
    executeWorldCommand(world, { type: 'ventToggle', x: 870, y: 585 }, noopHooks);

    // During active play, stepMany breaks early on the win tick
    world.stepMany(900);
    expect(world.puzzleRuntime?.status).toBe('won');
    expect(world.puzzlePacket?.status).toBe('won');
    const winTick = world.tick;
    expect(winTick).toBeLessThan(900);

    // Post-win ("Keep observing"), stepMany advances the full requested count
    world.stepMany(120);
    expect(world.tick).toBe(winTick + 120);
    expect(world.puzzlePacket?.status).toBe('won');

    // 2. Direct PelagosWorld post-fail stepMany
    const failWorld = new PelagosWorld();
    failWorld.loadPuzzle(getPuzzleById('current-shepherd'));
    failWorld.creatures.length = 0;
    failWorld.step();
    expect(failWorld.puzzleRuntime?.status).toBe('failed');
    const failTick = failWorld.tick;
    failWorld.stepMany(80);
    expect(failWorld.tick).toBe(failTick + 80);
    expect(failWorld.puzzlePacket?.status).toBe('failed');

    // 3. SimClient fallback multi-step pump (2x/4x/8x) post-win on Trial 3
    //    and +500 fast-jump post-win on Trial 8 (allowFastJump: true)
    const client = new SimClient('tidepool', {
      onToast: () => {},
      onAutoSelectCreature: () => {},
      onJumpComplete: () => {},
    });
    try {
      client.loadPuzzle('abyssal-hearth');
      client.toggleVent(730, 585);
      client.toggleVent(870, 585);
      for (let i = 0; i < 120 && client.getFrame().puzzle?.status !== 'won'; i++) {
        client.pump(8, null, false, false);
      }
      expect(client.getFrame().puzzle?.status).toBe('won');

      // Multi-step 8x pump post-win advances all 8 ticks instead of stopping at 1
      const tBeforeSpeed = client.getFrame().tick;
      client.pump(8, null, false, false);
      expect(client.getFrame().tick).toBe(tBeforeSpeed + 8);

      // Trial 8 (allowFastJump: true): startJump breaks cleanly on win, then post-win startJump advances full count
      client.loadPuzzle('darwins-crucible');
      client.toggleVent(1080, 740);
      client.mutagen(640, 420, 165);
      client.mutagen(960, 480, 165);
      client.feed(800, 450, 1.5, 120, 10, 80, 14, true);
      client.endFeedStroke();
      client.startJump(300);
      for (let i = 0; i < 30 && client.isJumping(); i++) {
        client.pump(0, null, false, false);
      }
      if (client.getFrame().puzzle?.status === 'playing') {
        client.mutagen(760, 380, 175);
        client.mutagen(920, 520, 175);
        client.startJump(2100);
        for (let i = 0; i < 140 && client.isJumping(); i++) {
          client.pump(0, null, false, false);
        }
      }
      expect(client.getFrame().puzzle?.status).toBe('won');
      expect(client.isJumping()).toBe(false);

      const tBeforeJump = client.getFrame().tick;
      client.startJump(60);
      for (let i = 0; i < 10 && client.isJumping(); i++) {
        client.pump(0, null, false, false);
      }
      expect(client.getFrame().tick).toBe(tBeforeJump + 60);
      expect(client.getFrame().puzzle?.status).toBe('won');
    } finally {
      client.dispose();
    }
  }, 25000);

  it('refunds both tool charge and actionsUsed when removing player-placed jets or vents, bounded by [0, maxLim]', () => {
    // Jet placement & removal on Trial 1 (limit = 2)
    const jetWorld = new PelagosWorld();
    jetWorld.loadPuzzle(getPuzzleById('current-shepherd'));
    expect(jetWorld.puzzlePacket?.toolCharges.jet).toBe(2);
    expect(jetWorld.puzzlePacket?.actionsUsed).toBe(0);

    executeWorldCommand(jetWorld, { type: 'jetAdd', x: 520, y: 450, angle: 0, strength: 1.4, radius: 56 }, noopHooks);
    expect(jetWorld.puzzlePacket?.toolCharges.jet).toBe(1);
    expect(jetWorld.puzzlePacket?.actionsUsed).toBe(1);

    executeWorldCommand(jetWorld, { type: 'jetRemove', x: 520, y: 450, maxDist: 40 }, noopHooks);
    expect(jetWorld.jets.length).toBe(0);
    expect(jetWorld.puzzlePacket?.toolCharges.jet).toBe(2);
    expect(jetWorld.puzzlePacket?.actionsUsed).toBe(0);

    // Extra refund at maxLim must not exceed maxLim or drive actionsUsed negative
    jetWorld.refundPuzzleToolUse('jet');
    expect(jetWorld.puzzlePacket?.toolCharges.jet).toBe(2);
    expect(jetWorld.puzzlePacket?.actionsUsed).toBe(0);

    // Vent placement & removal on Trial 3 (limit = 3)
    const ventWorld = new PelagosWorld();
    ventWorld.loadPuzzle(getPuzzleById('abyssal-hearth'));
    expect(ventWorld.puzzlePacket?.toolCharges.vent).toBe(3);
    executeWorldCommand(ventWorld, { type: 'ventToggle', x: 730, y: 585 }, noopHooks);
    executeWorldCommand(ventWorld, { type: 'ventToggle', x: 870, y: 585 }, noopHooks);
    expect(ventWorld.puzzlePacket?.toolCharges.vent).toBe(1);
    expect(ventWorld.puzzlePacket?.actionsUsed).toBe(2);

    executeWorldCommand(ventWorld, { type: 'ventToggle', x: 730, y: 585 }, noopHooks);
    expect(ventWorld.vents.length).toBe(1);
    expect(ventWorld.puzzlePacket?.toolCharges.vent).toBe(2);
    expect(ventWorld.puzzlePacket?.actionsUsed).toBe(1);

    executeWorldCommand(ventWorld, { type: 'ventToggle', x: 870, y: 585 }, noopHooks);
    expect(ventWorld.vents.length).toBe(0);
    expect(ventWorld.puzzlePacket?.toolCharges.vent).toBe(3);
    expect(ventWorld.puzzlePacket?.actionsUsed).toBe(0);

    // Refund guard when already at maxLim
    ventWorld.refundPuzzleToolUse('vent');
    expect(ventWorld.puzzlePacket?.toolCharges.vent).toBe(3);
    expect(ventWorld.puzzlePacket?.actionsUsed).toBe(0);
  });

  it('transitions to failed with failReason and puzzle-fail event on both timeout and earlyFailReason', () => {
    // 1. Timeout failure (Trial 7 has no earlyFailReason)
    const timeoutWorld = new PelagosWorld();
    const trial7 = getPuzzleById('echoes-canyon');
    timeoutWorld.loadPuzzle(trial7);
    stepUntilDone(timeoutWorld, trial7.timeLimitTicks);
    expect(timeoutWorld.tick).toBe(trial7.timeLimitTicks);
    expect(timeoutWorld.puzzleRuntime?.status).toBe('failed');
    expect(timeoutWorld.puzzlePacket?.status).toBe('failed');
    expect(timeoutWorld.puzzlePacket?.failReason).toContain('Time limit reached');
    expect(timeoutWorld.pendingEvents.some((ev) => ev.type === 'puzzle-fail')).toBe(true);
    expect(timeoutWorld.taxonomy.notes.some((n) => n.text.includes('Trial failed'))).toBe(true);

    // 2. Early-fail via extinction (Trial 1)
    const earlyWorld1 = new PelagosWorld();
    earlyWorld1.loadPuzzle(getPuzzleById('current-shepherd'));
    earlyWorld1.creatures.length = 0;
    earlyWorld1.step();
    expect(earlyWorld1.tick).toBe(1);
    expect(earlyWorld1.puzzleRuntime?.status).toBe('failed');
    expect(earlyWorld1.puzzlePacket?.status).toBe('failed');
    expect(earlyWorld1.puzzlePacket?.failReason).toBe(
      'Too few living organisms remain to fill the sanctuary.'
    );
    expect(earlyWorld1.pendingEvents.some((ev) => ev.type === 'puzzle-fail')).toBe(true);
    expect(
      earlyWorld1.taxonomy.notes.some((n) =>
        n.text.includes('Too few living organisms remain to fill the sanctuary.')
      )
    ).toBe(true);

    // 3. Early-fail via nursery loss (Trial 4)
    const earlyWorld4 = new PelagosWorld();
    earlyWorld4.loadPuzzle(getPuzzleById('predator-lockdown'));
    earlyWorld4.creatures = earlyWorld4.creatures.filter((c) => c.genome.trophic >= 0.52);
    earlyWorld4.step();
    expect(earlyWorld4.puzzleRuntime?.status).toBe('failed');
    expect(earlyWorld4.puzzlePacket?.failReason).toBe('Predators decimated the nursery grazers.');
    expect(earlyWorld4.pendingEvents.some((ev) => ev.type === 'puzzle-fail')).toBe(true);
  });

  it('sanitizes corrupted localStorage entries in puzzleStorage and merges best records cleanly', () => {
    withMockLocalStorage((storage) => {
      // Invalid JSON
      storage.setItem('pelagos.trials.v1', '{broken json');
      expect(loadTrialProgress()).toEqual({});

      // Arrays & primitives rejected
      storage.setItem('pelagos.trials.v1', '[{"stars":3,"bestTicks":10,"bestActions":1,"solvedAt":1}]');
      expect(loadTrialProgress()).toEqual({});
      storage.setItem('pelagos.trials.v1', 'null');
      expect(loadTrialProgress()).toEqual({});
      storage.setItem('pelagos.trials.v1', '42');
      expect(loadTrialProgress()).toEqual({});

      // Mixed corrupted entries, out-of-range values, and prototype keys
      const rawMixed = `{
        "current-shepherd": {"stars": 5.9, "bestTicks": -15, "bestActions": -2, "solvedAt": 12345},
        "abyssal-hearth": {"stars": 2.7, "bestTicks": 320, "bestActions": 2, "solvedAt": 67890},
        "zero-stars": {"stars": 0, "bestTicks": 100, "bestActions": 1, "solvedAt": 100},
        "neg-stars": {"stars": -2, "bestTicks": 100, "bestActions": 1, "solvedAt": 100},
        "str-stars": {"stars": "3", "bestTicks": 100, "bestActions": 1, "solvedAt": 100},
        "missing-field": {"stars": 3, "bestTicks": 100},
        "arr-entry": [3, 100, 1, 100],
        "null-entry": null,
        "__proto__": {"stars": 3, "bestTicks": 10, "bestActions": 1, "solvedAt": 1},
        "constructor": {"stars": 3, "bestTicks": 10, "bestActions": 1, "solvedAt": 1},
        "prototype": {"stars": 3, "bestTicks": 10, "bestActions": 1, "solvedAt": 1}
      }`;
      storage.setItem('pelagos.trials.v1', rawMixed);

      const loaded = loadTrialProgress();
      expect(Object.keys(loaded).sort()).toEqual(['abyssal-hearth', 'current-shepherd']);
      expect(loaded['current-shepherd']).toEqual({
        stars: 3,
        bestTicks: 0,
        bestActions: 0,
        solvedAt: 12345,
      });
      expect(loaded['abyssal-hearth']).toEqual({
        stars: 2,
        bestTicks: 320,
        bestActions: 2,
        solvedAt: 67890,
      });
      expect(Object.prototype.hasOwnProperty.call(loaded, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(loaded, 'constructor')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(loaded, 'prototype')).toBe(false);

      // Best-of merging in recordTrialVictory + clamping + forbidden key guard
      let progress = recordTrialVictory({}, 'current-shepherd', 2, 420, 3);
      expect(progress['current-shepherd'].stars).toBe(2);
      expect(progress['current-shepherd'].bestTicks).toBe(420);
      expect(progress['current-shepherd'].bestActions).toBe(3);

      // Partial improvement: higher stars & fewer actions, but slower ticks -> keeps faster ticks!
      progress = recordTrialVictory(progress, 'current-shepherd', 3, 510, 1);
      expect(progress['current-shepherd'].stars).toBe(3);
      expect(progress['current-shepherd'].bestTicks).toBe(420);
      expect(progress['current-shepherd'].bestActions).toBe(1);

      // Worse run + out-of-range / NaN args
      progress = recordTrialVictory(progress, 'current-shepherd', 1, 900, 9);
      expect(progress['current-shepherd'].stars).toBe(3);
      expect(progress['current-shepherd'].bestTicks).toBe(420);
      expect(progress['current-shepherd'].bestActions).toBe(1);

      // Forbidden key ignored
      const afterForbidden = recordTrialVictory(progress, '__proto__', 3, 10, 1);
      expect(afterForbidden).toBe(progress);

      // NaN / negative inputs clamped cleanly
      progress = recordTrialVictory(progress, 'echoes-canyon', Number.NaN, -50, Number.NaN);
      expect(progress['echoes-canyon'].stars).toBe(1);
      expect(progress['echoes-canyon'].bestTicks).toBe(0);
      expect(progress['echoes-canyon'].bestActions).toBe(0);

      // Persisted round-trip + count helpers
      const roundTripped = loadTrialProgress();
      const validIds = PUZZLES.map((p) => p.id);
      expect(getSolvedCount(roundTripped, validIds)).toBe(2);
      expect(getTotalStars(roundTripped, validIds)).toBe(4);
      expect(getSolvedCount(roundTripped, ['__proto__', 'constructor', 'toString'])).toBe(0);
      expect(getTotalStars(roundTripped, ['__proto__', 'constructor', 'toString'])).toBe(0);
    });
  });

  it('drops stale runId puzzle state and puzzle audio events in sanitizeStalePuzzleFrame while preserving non-puzzle events', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('current-shepherd'), 2);
    const buffers = createFrameBuffers();
    const makeFrame = () => {
      const f = packWorldFrame(world, buffers, {
        selectedCreatureId: null,
        showTrails: false,
        includeObservatory: false,
        simMsPerTick: 1,
        jumpingRemaining: 0,
      });
      f.events = [
        { type: 'birth', x: 100, y: 100, hue: 120, intensity: 0.5 },
        { type: 'objective', x: 800, y: 450, hue: 168, intensity: 0.75 },
        { type: 'puzzle-win', x: 800, y: 450, hue: 162, intensity: 1 },
        { type: 'puzzle-fail', x: 800, y: 450, hue: 12, intensity: 0.85 },
        { type: 'acoustic', x: 400, y: 300, hue: 190, intensity: 0.8 },
      ];
      return f;
    };

    // Stale relative to Sandbox (expectedPuzzleRunId === 0)
    const sandboxFrame = makeFrame();
    expect(sanitizeStalePuzzleFrame(sandboxFrame, 0)).toBe(true);
    expect(sandboxFrame.puzzle).toBeNull();
    expect(sandboxFrame.events.map((e) => e.type)).toEqual(['birth', 'acoustic']);

    // Stale relative to a newer trial run (expectedPuzzleRunId === 3, frame has runId === 2)
    const staleTrialFrame = makeFrame();
    expect(sanitizeStalePuzzleFrame(staleTrialFrame, 3)).toBe(true);
    expect(staleTrialFrame.puzzle).toBeNull();
    expect(staleTrialFrame.events.map((e) => e.type)).toEqual(['birth', 'acoustic']);

    // Matching current trial run (expectedPuzzleRunId === 2) keeps puzzle & all events intact
    const freshFrame = makeFrame();
    expect(sanitizeStalePuzzleFrame(freshFrame, 2)).toBe(false);
    expect(freshFrame.puzzle?.runId).toBe(2);
    expect(freshFrame.events.map((e) => e.type)).toEqual([
      'birth',
      'objective',
      'puzzle-win',
      'puzzle-fail',
      'acoustic',
    ]);
  });

  it('measureZoneMeanField AABB scan matches full-grid circle integration exactly', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('nutrient-siphon'));
    const fluid = world.fluid;

    const naiveMeasure = (field: Float32Array, zx: number, zy: number, zr: number): number => {
      const r2 = zr * zr;
      let sum = 0;
      let samples = 0;
      for (let j = 0; j < fluid.rows; j++) {
        const wy = (j + 0.5) * fluid.cellH;
        const dy = wy - zy;
        const rowOff = j * fluid.cols;
        for (let i = 0; i < fluid.cols; i++) {
          const wx = (i + 0.5) * fluid.cellW;
          const dx = wx - zx;
          if (dx * dx + dy * dy <= r2 && !fluid.solid[rowOff + i]) {
            sum += field[rowOff + i];
            samples++;
          }
        }
      }
      return samples > 0 ? sum / samples : 0;
    };

    const probes = [
      { x: 460, y: 450, r: 220 },
      { x: 1150, y: 450, r: 210 },
      { x: 0, y: 0, r: 120 },
      { x: 1600, y: 900, r: 150 },
    ];
    for (const p of probes) {
      expect(measureZoneMeanField(fluid, fluid.nutrients, p.x, p.y, p.r)).toBeCloseTo(
        naiveMeasure(fluid.nutrients, p.x, p.y, p.r),
        12
      );
    }
  });

  it('Trial 12 (Scattering Layer) is cleanly solvable with eastward upwelling jets, feeding, and sonar pings', () => {
    const world = new PelagosWorld();
    world.loadPuzzle(getPuzzleById('scattering-layer'));

    // Place upwelling jets guiding the twilight scattering layer around the acoustic ridge into (1260, 215)
    executeWorldCommand(world, { type: 'jetAdd', x: 560, y: 610, angle: -0.55, strength: 1.85, radius: 74 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 780, y: 420, angle: -0.45, strength: 1.9, radius: 76 }, noopHooks);
    executeWorldCommand(world, { type: 'jetAdd', x: 1030, y: 290, angle: -0.22, strength: 1.8, radius: 72 }, noopHooks);
    executeWorldCommand(
      world,
      { type: 'feed', x: 1260, y: 215, amount: 1.8, radius: 130, detritusCount: 10, spread: 70, energy: 14, consumeCharge: true },
      noopHooks
    );
    executeWorldCommand(world, { type: 'sonarPing', x: 760, y: 455 }, noopHooks);
    for (let i = 0; i < 6; i++) {
      stepUntilDone(world, 60);
      if (world.puzzleRuntime?.status === 'playing' && world.totalReefEchoes < 6) {
        executeWorldCommand(world, { type: 'sonarPing', x: 760, y: 455 }, noopHooks);
      }
    }
    stepUntilDone(world, 1200);

    expect(world.totalReefEchoes).toBeGreaterThanOrEqual(6);
    expect(world.puzzlePacket?.status).toBe('won');
    expect(world.puzzlePacket?.starsEarned).toBeGreaterThanOrEqual(1);
  });
});
