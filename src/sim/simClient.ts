import { PelagosWorld } from './world';
import { getScenarioById } from './scenarios';
import { createArchetypeGenome } from './genome';
import {
  CREATURE_STRIDE,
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
  WORLD_HEIGHT,
  WORLD_WIDTH,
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
  private pendingExports = new Map<number, (snap: WorldSnapshotV1) => void>();
  private lastJumpingRemaining = 0;

  private smoothedFps = 60;
  private smoothedSimMs = 0.7;
  private callbacks: SimClientCallbacks;

  constructor(initialScenarioId: string, callbacks: SimClientCallbacks) {
    this.callbacks = callbacks;

    // Seed an immediate first-paint synchronous frame so frame 0 renders with zero blank flash!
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

    // Attempt dedicated Web Worker offload; fall back cleanly to synchronous world on error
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

    if (msg.type === 'frame') {
      const prevBuffers = this.latestFrame.buffers;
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

      // Ping-pong previous frame's typed ArrayBuffers back to Worker zero-copy!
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

  /** Advance simulation (Worker async with backpressure, or synchronous main-thread fallback). */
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

    // Main-thread synchronous fallback
    if (!needTick || !this.fallbackWorld || !this.fallbackBuffers) return;
    const world = this.fallbackWorld;
    const commands = hasCommands ? this.commandQueue.splice(0, this.commandQueue.length) : [];
    let toastMessage: string | undefined;
    let autoSelectCreatureId: number | undefined;
    let forceObs = this.forceObservatoryNext;
    this.forceObservatoryNext = false;

    for (let i = 0; i < commands.length; i++) {
      const res = this.applyFallbackCommand(world, commands[i]);
      if (res.toast) toastMessage = res.toast;
      if (res.autoSelectId !== undefined) autoSelectCreatureId = res.autoSelectId;
      if (res.forceObs) forceObs = true;
    }

    let stepsRan = 0;
    const t0 = performance.now();
    if (this.lastJumpingRemaining > 0) {
      const chunk = Math.min(20, this.lastJumpingRemaining);
      world.stepMany(chunk);
      this.lastJumpingRemaining -= chunk;
      stepsRan = chunk;
      world.drainEvents();
      if (this.lastJumpingRemaining <= 0) {
        forceObs = true;
        toastMessage = `Advanced to generation ${world.maxGeneration}`;
        this.callbacks.onJumpComplete();
      }
    } else if (steps > 0) {
      for (let s = 0; s < steps; s++) {
        world.step();
      }
      stepsRan = steps;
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

  private applyFallbackCommand(
    world: PelagosWorld,
    cmd: SimCommand
  ): { toast?: string; autoSelectId?: number; forceObs?: boolean } {
    switch (cmd.type) {
      case 'loadScenario': {
        const scen = getScenarioById(cmd.scenarioId);
        this.lastJumpingRemaining = 0;
        world.loadScenario(scen);
        return { toast: `${scen.name} initialized`, forceObs: true };
      }
      case 'setConfig':
        Object.assign(world.config, cmd.patch);
        return {};
      case 'stir':
        world.fluid.addVelocityImpulse(cmd.x, cmd.y, cmd.vx, cmd.vy, cmd.radius);
        return {};
      case 'feed':
        world.fluid.addNutrient(cmd.x, cmd.y, cmd.amount, cmd.radius);
        if (cmd.detritusCount > 0) {
          world.spawnDetritusCluster(cmd.x, cmd.y, cmd.detritusCount, cmd.spread, 158, cmd.energy);
        }
        return {};
      case 'rockLine': {
        const dist = Math.hypot(cmd.x1 - cmd.x0, cmd.y1 - cmd.y0);
        const steps = Math.max(1, Math.ceil(dist / 10));
        for (let s = 0; s <= steps; s++) {
          const t = steps === 0 ? 1 : s / steps;
          world.fluid.setSolidDisk(
            cmd.x0 + (cmd.x1 - cmd.x0) * t,
            cmd.y0 + (cmd.y1 - cmd.y0) * t,
            cmd.radius,
            cmd.solid
          );
        }
        return {};
      }
      case 'ventToggle':
        if (world.removeVentNear(cmd.x, cmd.y, 38)) return { toast: 'Removed hydrothermal vent' };
        world.addVent(cmd.x, cmd.y, 1.25, 54);
        return { toast: 'Placed hydrothermal vent' };
      case 'jetAdd':
        world.addJet(cmd.x, cmd.y, cmd.angle, cmd.strength, cmd.radius);
        return { toast: 'Placed directional current jet' };
      case 'jetRemove':
        return world.removeJetNear(cmd.x, cmd.y, cmd.maxDist)
          ? { toast: 'Removed current jet' }
          : {};
      case 'mutagen': {
        const n = world.applyMutagenPulse(cmd.x, cmd.y, cmd.radius);
        return {
          toast: n > 0 ? `Mutated ${n} organism${n === 1 ? '' : 's'}` : 'UV pulse emitted',
          forceObs: n > 0,
        };
      }
      case 'sonarPing':
        world.sonarPing(cmd.x, cmd.y);
        return {};
      case 'spawnArchetype': {
        const g = createArchetypeGenome(cmd.archetype, world.rng);
        const c = world.spawnGenome(g, cmd.x, cmd.y);
        return c ? { autoSelectId: c.id, forceObs: true } : { toast: 'Cannot spawn inside solid reef' };
      }
      case 'spawnGenome': {
        let lastId: number | undefined;
        for (let i = 0; i < cmd.count; i++) {
          const sx = clamp(cmd.count === 1 ? cmd.x : cmd.x + world.rng.range(-78, 78), 36, WORLD_WIDTH - 36);
          const sy = clamp(cmd.count === 1 ? cmd.y : cmd.y + world.rng.range(-58, 58), 36, WORLD_HEIGHT - 36);
          const c = world.spawnGenome(cmd.genome, sx, sy, i === 0 ? cmd.label : undefined);
          if (c) lastId = c.id;
        }
        return lastId !== undefined
          ? {
              autoSelectId: lastId,
              toast: cmd.label
                ? cmd.count > 1
                  ? `Released ${cmd.count} × ${cmd.label}`
                  : `Released ${cmd.label}`
                : undefined,
              forceObs: true,
            }
          : { toast: 'Move camera over open water to release specimen' };
      }
      case 'cloneCreature': {
        const clone = world.cloneCreature(cmd.id);
        return clone ? { toast: `Cloned ${world.taxonomy.getSpeciesName(clone.speciesId)}`, forceObs: true } : {};
      }
      case 'mutateCreature': {
        const target = world.getCreatureById(cmd.id);
        return target && world.mutateCreatureById(cmd.id)
          ? { toast: `Induced mutation in ${world.taxonomy.getSpeciesName(target.speciesId)}`, forceObs: true }
          : {};
      }
      case 'reviveClade': {
        const revived = world.reviveClade(cmd.cladeId, cmd.x, cmd.y);
        return revived
          ? { autoSelectId: revived.id, toast: `Revived ${world.taxonomy.getSpeciesName(cmd.cladeId)}`, forceObs: true }
          : { toast: 'Pan camera over open water to revive fossil' };
      }
      case 'applyReefTemplate': {
        const res = world.applyReefTemplate(cmd.templateId);
        return {
          toast:
            cmd.templateId === 'clear-reefs'
              ? 'Cleared basalt reef barriers'
              : `Stamped ${res.label} reef blueprint`,
          forceObs: true,
        };
      }
      case 'restoreEpoch': {
        const ok = world.restoreEpoch(cmd.index);
        if (ok) {
          this.lastJumpingRemaining = 0;
          return { toast: `Branched timeline at Gen ${world.maxGeneration} (tick ${world.tick})`, forceObs: true };
        }
        return {};
      }
      case 'importSnapshot':
        this.lastJumpingRemaining = 0;
        world.importSnapshot(cmd.snapshot);
        return {
          toast: `Restored biosphere (${world.creatures.length} organisms, Gen ${world.maxGeneration})`,
          forceObs: true,
        };
      case 'startJump':
        this.lastJumpingRemaining = Math.max(0, Math.round(cmd.ticks));
        return {};
      case 'requestExportSnapshot': {
        const resolve = this.pendingExports.get(cmd.requestId);
        if (resolve) {
          this.pendingExports.delete(cmd.requestId);
          resolve(world.exportSnapshot());
        }
        return {};
      }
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

  // ---- High-level wet-lab commands ----

  enqueue(cmd: SimCommand): void {
    this.commandQueue.push(cmd);
  }

  loadScenario(scenarioId: string): void {
    this.enqueue({ type: 'loadScenario', scenarioId });
  }

  updateConfig(patch: Partial<WorldConfig>): void {
    // Immediately update local config cache so UI sliders reflect values smoothly
    Object.assign(this.latestObservatory.config, patch);
    this.enqueue({ type: 'setConfig', patch });
  }

  stir(x: number, y: number, vx: number, vy: number, radius: number): void {
    this.enqueue({ type: 'stir', x, y, vx, vy, radius });
  }

  feed(x: number, y: number, amount: number, radius: number, detritusCount: number, spread: number, energy: number): void {
    this.enqueue({ type: 'feed', x, y, amount, radius, detritusCount, spread, energy });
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
      // Ensure prompt flush even when paused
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
