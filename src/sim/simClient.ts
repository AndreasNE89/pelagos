import { PelagosWorld } from './world';
import { getScenarioById } from './scenarios';
import { executeWorldCommand } from './commandRunner';
import {
  CREATURE_STRIDE,
  ExportWavPayload,
  FrameBuffers,
  ObservatoryPacket,
  RenderFramePacket,
  SimCommand,
  WorkerOutMessage,
  collectBufferTransferables,
  createFrameBuffers,
  packObservatoryPacket,
  packWorldFrame,
} from './framePacker';
import {
  ArchetypeId,
  Genome,
  ReefTemplateId,
  SimEvent,
  SimPerfStats,
  WorldConfig,
  WorldSnapshotV1,
} from './types';
import { clamp } from './prng';

export interface SimClientCallbacks {
  onToast: (msg: string) => void;
  onAutoSelectCreature: (id: number) => void;
  onJumpComplete: () => void;
}

/**
 * Strip stale puzzle state and puzzle audio events from an in-flight Worker frame
 * that predates the latest `loadPuzzle`, `loadScenario`, or `importSnapshot` call.
 * Returns `true` when stale puzzle data was dropped.
 */
export function sanitizeStalePuzzleFrame(
  frame: RenderFramePacket,
  expectedPuzzleRunId: number
): boolean {
  const isStale =
    frame.puzzle !== null &&
    (expectedPuzzleRunId === 0 || frame.puzzle.runId !== expectedPuzzleRunId);
  if (!isStale) return false;
  frame.puzzle = null;
  if (frame.events.length > 0) {
    frame.events = frame.events.filter(
      (ev) => ev.type !== 'puzzle-win' && ev.type !== 'puzzle-fail' && ev.type !== 'objective'
    );
  }
  return true;
}

/**
 * Main-thread simulation client driving PelagosWorld in a dedicated Web Worker
 * with zero-copy ping-pong Transferable buffers — and automatic transparent
 * fallback to synchronous in-thread stepping if Workers are unavailable.
 */
export class SimClient {
  private worker: Worker | null = null;
  private fallbackWorld: PelagosWorld | null = null;
  private fallbackBuffers: FrameBuffers | null = null;
  private mode: 'worker' | 'main' = 'main';

  private latestFrame: RenderFramePacket;
  private latestObservatory: ObservatoryPacket;
  private pendingEvents: SimEvent[] = [];
  private commandQueue: SimCommand[] = [];

  private workerBusy = false;
  private forceObservatoryNext = false;
  private nextRequestId = 1;
  private expectedPuzzleRunId = 0;
  private pendingExports = new Map<number, (snap: WorldSnapshotV1) => void>();
  private pendingWavExports = new Map<number, (payload: ExportWavPayload) => void>();
  private lastJumpingRemaining = 0;

  private smoothedFps = 60;
  private smoothedSimMs = 0.7;
  private callbacks: SimClientCallbacks;

  constructor(initialScenarioId: string, callbacks: SimClientCallbacks) {
    this.callbacks = callbacks;

    const bootstrapWorld = new PelagosWorld();
    bootstrapWorld.loadScenario(getScenarioById(initialScenarioId));
    const initBufs = createFrameBuffers();
    this.latestFrame = packWorldFrame(bootstrapWorld, initBufs, {
      selectedCreatureId: null,
      showTrails: false,
      includeObservatory: true,
      simMsPerTick: 0.6,
      jumpingRemaining: 0,
    });
    this.latestObservatory = this.latestFrame.observatory ?? packObservatoryPacket(bootstrapWorld);

    if (typeof Worker !== 'undefined') {
      try {
        const w = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (ev: MessageEvent<WorkerOutMessage>) => this.handleWorkerMessage(ev.data);
        w.onerror = () => {
          this.fallbackToMainThread(bootstrapWorld);
        };
        this.worker = w;
        this.mode = 'worker';
        this.workerBusy = true;
        w.postMessage({ type: 'init', scenarioId: initialScenarioId });
      } catch {
        this.fallbackToMainThread(bootstrapWorld);
      }
    } else {
      this.fallbackToMainThread(bootstrapWorld);
    }
  }

  private fallbackToMainThread(existingWorld?: PelagosWorld): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.mode = 'main';
    this.workerBusy = false;
    if (!this.fallbackWorld) {
      this.fallbackWorld = existingWorld ?? new PelagosWorld();
      if (!existingWorld) {
        this.fallbackWorld.loadScenario(getScenarioById(this.latestFrame.scenarioId));
      }
    }
    if (!this.fallbackBuffers) {
      this.fallbackBuffers = createFrameBuffers();
    }
  }

  private handleWorkerMessage(msg: WorkerOutMessage): void {
    if (msg.type === 'error') {
      this.fallbackToMainThread();
      this.callbacks.onToast(`Simulation switched to main thread (${msg.message})`);
      return;
    }

    if (msg.type === 'exportSnapshot') {
      const resolve = this.pendingExports.get(msg.requestId);
      if (resolve) {
        this.pendingExports.delete(msg.requestId);
        resolve(msg.snapshot);
      }
      return;
    }

    if (msg.type === 'exportWav') {
      const resolve = this.pendingWavExports.get(msg.requestId);
      if (resolve) {
        this.pendingWavExports.delete(msg.requestId);
        resolve(msg.payload);
      }
      return;
    }

    if (msg.type === 'frame') {
      const prevBuffers = this.latestFrame.buffers;
      // Drop stale puzzle status & audio events from in-flight frames that predate a newer loadPuzzle/loadScenario/importSnapshot call
      sanitizeStalePuzzleFrame(msg.frame, this.expectedPuzzleRunId);
      this.latestFrame = msg.frame;
      this.workerBusy = false;
      this.smoothedSimMs = msg.frame.simMsPerTick;

      if (msg.frame.observatory) {
        this.latestObservatory = msg.frame.observatory;
      }
      if (msg.frame.events.length > 0) {
        for (let i = 0; i < msg.frame.events.length; i++) {
          this.pendingEvents.push(msg.frame.events[i]);
        }
      }
      if (msg.frame.autoSelectCreatureId !== undefined) {
        this.callbacks.onAutoSelectCreature(msg.frame.autoSelectCreatureId);
      }
      if (msg.frame.toastMessage) {
        this.callbacks.onToast(msg.frame.toastMessage);
      }
      if (this.lastJumpingRemaining > 0 && msg.frame.jumpingRemaining === 0) {
        this.callbacks.onJumpComplete();
      }
      this.lastJumpingRemaining = msg.frame.jumpingRemaining;

      if (this.worker && prevBuffers !== msg.frame.buffers) {
        this.worker.postMessage(
          { type: 'recycle', buffers: prevBuffers },
          collectBufferTransferables(prevBuffers)
        );
      }
    }
  }

  getFrame(): RenderFramePacket {
    return this.latestFrame;
  }

  getObservatory(): ObservatoryPacket {
    return this.latestObservatory;
  }

  getPerfStats(): SimPerfStats {
    return {
      fps: Math.round(this.smoothedFps),
      simMsPerTick: this.smoothedSimMs,
      mode: this.mode,
      pendingFrames: this.workerBusy ? 1 : 0,
    };
  }

  isJumping(): boolean {
    return this.latestFrame.jumpingRemaining > 0 || this.lastJumpingRemaining > 0;
  }

  recordFrameDelta(rawDt: number): void {
    const instFps = rawDt > 0.0005 ? 1 / rawDt : 60;
    this.smoothedFps = this.smoothedFps * 0.9 + clamp(instFps, 1, 240) * 0.1;
  }

  drainEvents(): SimEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const out = this.pendingEvents.slice();
    this.pendingEvents.length = 0;
    return out;
  }

  requestObservatoryRefresh(): void {
    this.forceObservatoryNext = true;
  }

  pump(
    steps: number,
    selectedCreatureId: number | null,
    showTrails: boolean,
    observatoryOpen: boolean
  ): void {
    const hasCommands = this.commandQueue.length > 0;
    const isJumping = this.latestFrame.jumpingRemaining > 0 || this.lastJumpingRemaining > 0;
    const needTick = steps > 0 || hasCommands || isJumping || this.forceObservatoryNext;

    if (this.mode === 'worker' && this.worker) {
      if (this.workerBusy || !needTick) return;
      const commands = hasCommands ? this.commandQueue.splice(0, this.commandQueue.length) : [];
      const forceObs = this.forceObservatoryNext;
      this.forceObservatoryNext = false;
      this.workerBusy = true;
      this.worker.postMessage({
        type: 'tick',
        steps,
        selectedCreatureId,
        showTrails,
        observatoryOpen,
        forceObservatory: forceObs,
        commands,
      });
      return;
    }

    if (!needTick || !this.fallbackWorld || !this.fallbackBuffers) return;
    const world = this.fallbackWorld;
    const commands = hasCommands ? this.commandQueue.splice(0, this.commandQueue.length) : [];
    let toastMessage: string | undefined;
    let autoSelectCreatureId: number | undefined;
    let forceObs = this.forceObservatoryNext;
    this.forceObservatoryNext = false;

    const hooks = {
      onResetJump: () => {
        this.lastJumpingRemaining = 0;
      },
      onStartJump: (ticks: number) => {
        this.lastJumpingRemaining = ticks;
      },
      onExportSnapshot: (requestId: number, snapshot: WorldSnapshotV1) => {
        const resolve = this.pendingExports.get(requestId);
        if (resolve) {
          this.pendingExports.delete(requestId);
          resolve(snapshot);
        }
      },
      onExportWav: (requestId: number, payload: ExportWavPayload) => {
        const resolve = this.pendingWavExports.get(requestId);
        if (resolve) {
          this.pendingWavExports.delete(requestId);
          resolve(payload);
        }
      },
    };

    for (let i = 0; i < commands.length; i++) {
      const res = executeWorldCommand(world, commands[i], hooks);
      if (res.toast) toastMessage = res.toast;
      if (res.autoSelectId !== undefined) autoSelectCreatureId = res.autoSelectId;
      if (res.forceObs) forceObs = true;
    }

    let stepsRan = 0;
    const t0 = performance.now();
    if (this.lastJumpingRemaining > 0) {
      const wasPlaying = world.puzzleRuntime?.status === 'playing';
      const chunk = Math.min(20, this.lastJumpingRemaining);
      const startTick = world.tick;
      world.stepMany(chunk);
      const actualSteps = world.tick - startTick;
      const endedTrial =
        wasPlaying && world.puzzleRuntime !== null && world.puzzleRuntime.status !== 'playing';
      this.lastJumpingRemaining = endedTrial ? 0 : Math.max(0, this.lastJumpingRemaining - chunk);
      stepsRan = actualSteps;
      if (!world.activePuzzle) {
        world.drainEvents();
      }
      if (this.lastJumpingRemaining <= 0) {
        forceObs = true;
        if (!endedTrial) {
          toastMessage = `Advanced to generation ${world.maxGeneration}`;
        }
        this.callbacks.onJumpComplete();
      }
    } else if (steps > 0) {
      const wasPlaying = world.puzzleRuntime?.status === 'playing';
      let ran = 0;
      for (let s = 0; s < steps; s++) {
        world.step();
        ran++;
        if (wasPlaying && world.puzzleRuntime && world.puzzleRuntime.status !== 'playing') {
          break;
        }
      }
      stepsRan = ran;
    }
    const elapsed = performance.now() - t0;
    if (stepsRan > 0) {
      this.smoothedSimMs = this.smoothedSimMs * 0.85 + (elapsed / stepsRan) * 0.15;
    }

    const includeObs =
      forceObs || (observatoryOpen && Math.abs(world.tick - this.latestObservatory.tick) >= 20);
    this.latestFrame = packWorldFrame(world, this.fallbackBuffers, {
      selectedCreatureId,
      showTrails,
      includeObservatory: includeObs,
      simMsPerTick: this.smoothedSimMs,
      jumpingRemaining: this.lastJumpingRemaining,
      toastMessage,
      autoSelectCreatureId,
    });
    if (this.latestFrame.observatory) {
      this.latestObservatory = this.latestFrame.observatory;
    }
    if (this.latestFrame.events.length > 0) {
      for (let i = 0; i < this.latestFrame.events.length; i++) {
        this.pendingEvents.push(this.latestFrame.events[i]);
      }
    }
    if (autoSelectCreatureId !== undefined) {
      this.callbacks.onAutoSelectCreature(autoSelectCreatureId);
    }
    if (toastMessage) {
      this.callbacks.onToast(toastMessage);
    }
  }

  // ---- Zero-latency spatial queries against the latest packed render buffer ----

  findCreatureAt(wx: number, wy: number, maxRadius = 32): { id: number; x: number; y: number } | null {
    const f = this.latestFrame;
    const buf = f.buffers.creatures;
    let bestId = -1;
    let bestX = 0;
    let bestY = 0;
    let bestD = maxRadius;

    for (let i = 0; i < f.creatureCount; i++) {
      const o = i * CREATURE_STRIDE;
      const cx = buf[o + 2];
      const cy = buf[o + 3];
      const scale = buf[o + 22];
      const d = Math.hypot(cx - wx, cy - wy) - 10 * scale;
      if (d < bestD) {
        bestD = d;
        bestId = buf[o];
        bestX = cx;
        bestY = cy;
      }
    }
    return bestId >= 0 ? { id: bestId, x: bestX, y: bestY } : null;
  }

  findCreaturePositionById(id: number): { x: number; y: number } | null {
    const f = this.latestFrame;
    const buf = f.buffers.creatures;
    for (let i = 0; i < f.creatureCount; i++) {
      const o = i * CREATURE_STRIDE;
      if (buf[o] === id) {
        return { x: buf[o + 2], y: buf[o + 3] };
      }
    }
    return null;
  }

  findSpeciesMember(speciesId: number): { id: number; x: number; y: number } | null {
    const f = this.latestFrame;
    const buf = f.buffers.creatures;
    for (let i = 0; i < f.creatureCount; i++) {
      const o = i * CREATURE_STRIDE;
      if (buf[o + 1] === speciesId) {
        return { id: buf[o], x: buf[o + 2], y: buf[o + 3] };
      }
    }
    return null;
  }

  cycleCreatureId(currentId: number | null, dir: 1 | -1): { id: number; x: number; y: number } | null {
    const f = this.latestFrame;
    if (f.creatureCount === 0) return null;
    const buf = f.buffers.creatures;
    let curIdx = -1;
    if (currentId !== null) {
      for (let i = 0; i < f.creatureCount; i++) {
        if (buf[i * CREATURE_STRIDE] === currentId) {
          curIdx = i;
          break;
        }
      }
    }
    const nextIdx =
      curIdx < 0
        ? dir > 0
          ? 0
          : f.creatureCount - 1
        : (curIdx + dir + f.creatureCount) % f.creatureCount;
    const o = nextIdx * CREATURE_STRIDE;
    return { id: buf[o], x: buf[o + 2], y: buf[o + 3] };
  }

  // ---- High-level wet-lab & puzzle commands ----

  enqueue(cmd: SimCommand): void {
    this.commandQueue.push(cmd);
  }

  loadScenario(scenarioId: string): void {
    this.expectedPuzzleRunId = 0;
    this.latestFrame = { ...this.latestFrame, puzzle: null };
    this.enqueue({ type: 'loadScenario', scenarioId });
  }

  loadPuzzle(puzzleId: string): number {
    this.expectedPuzzleRunId++;
    const runId = this.expectedPuzzleRunId;
    this.latestFrame = { ...this.latestFrame, puzzle: null };
    this.enqueue({ type: 'loadPuzzle', puzzleId, runId });
    return runId;
  }

  notifyPuzzleStroke(tool: 'rock' | 'stir'): void {
    this.enqueue({ type: 'puzzleStrokeStart', tool });
  }

  updateConfig(patch: Partial<WorldConfig>): void {
    if (this.expectedPuzzleRunId === 0) {
      Object.assign(this.latestObservatory.config, patch);
    }
    this.enqueue({ type: 'setConfig', patch });
  }

  stir(x: number, y: number, vx: number, vy: number, radius: number): void {
    this.enqueue({ type: 'stir', x, y, vx, vy, radius });
  }

  feed(
    x: number,
    y: number,
    amount: number,
    radius: number,
    detritusCount: number,
    spread: number,
    energy: number,
    consumeCharge = false
  ): void {
    this.enqueue({ type: 'feed', x, y, amount, radius, detritusCount, spread, energy, consumeCharge });
  }

  endFeedStroke(): void {
    this.enqueue({ type: 'feedStrokeEnd' });
  }

  drawRockLine(x0: number, y0: number, x1: number, y1: number, radius: number, solid: boolean): void {
    this.enqueue({ type: 'rockLine', x0, y0, x1, y1, radius, solid });
  }

  toggleVent(x: number, y: number): void {
    this.enqueue({ type: 'ventToggle', x, y });
  }

  addJet(x: number, y: number, angle: number, strength: number, radius: number): void {
    this.enqueue({ type: 'jetAdd', x, y, angle, strength, radius });
  }

  removeJetNear(x: number, y: number, maxDist = 34): boolean {
    const jets = this.latestFrame.jets;
    let found = false;
    for (let i = 0; i < jets.length; i++) {
      if (Math.hypot(jets[i].x - x, jets[i].y - y) < maxDist) {
        found = true;
        break;
      }
    }
    if (found) {
      this.enqueue({ type: 'jetRemove', x, y, maxDist });
    }
    return found;
  }

  mutagen(x: number, y: number, radius = 125): void {
    this.enqueue({ type: 'mutagen', x, y, radius });
  }

  sonarPing(x: number, y: number): void {
    this.enqueue({ type: 'sonarPing', x, y });
  }

  spawnArchetype(archetype: ArchetypeId, x: number, y: number): void {
    this.enqueue({ type: 'spawnArchetype', archetype, x, y });
  }

  spawnGenome(genome: Genome, x: number, y: number, count = 1, label?: string): void {
    this.enqueue({ type: 'spawnGenome', genome, x, y, count, label });
  }

  cloneCreature(id: number): void {
    this.enqueue({ type: 'cloneCreature', id });
  }

  mutateCreature(id: number): void {
    this.enqueue({ type: 'mutateCreature', id });
  }

  reviveClade(cladeId: number, x: number, y: number): void {
    this.enqueue({ type: 'reviveClade', cladeId, x, y });
  }

  applyReefTemplate(templateId: ReefTemplateId): void {
    this.enqueue({ type: 'applyReefTemplate', templateId });
  }

  restoreEpoch(index: number): void {
    this.enqueue({ type: 'restoreEpoch', index });
  }

  importSnapshot(snapshot: WorldSnapshotV1): void {
    this.expectedPuzzleRunId = 0;
    this.enqueue({ type: 'importSnapshot', snapshot });
  }

  startJump(ticks: number): void {
    this.lastJumpingRemaining = ticks;
    this.enqueue({ type: 'startJump', ticks });
  }

  exportSnapshotAsync(): Promise<WorldSnapshotV1> {
    const requestId = this.nextRequestId++;
    return new Promise<WorldSnapshotV1>((resolve) => {
      this.pendingExports.set(requestId, resolve);
      this.enqueue({ type: 'requestExportSnapshot', requestId });
      this.forceObservatoryNext = true;
    });
  }

  exportWavPayloadAsync(durationSec = 8): Promise<ExportWavPayload> {
    const requestId = this.nextRequestId++;
    return new Promise<ExportWavPayload>((resolve) => {
      this.pendingWavExports.set(requestId, resolve);
      this.enqueue({ type: 'requestExportWav', requestId, durationSec });
      this.forceObservatoryNext = true;
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
