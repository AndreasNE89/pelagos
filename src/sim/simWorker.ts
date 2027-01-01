import { PelagosWorld } from './world';
import { getScenarioById } from './scenarios';
import { createArchetypeGenome } from './genome';
import {
  FrameBuffers,
  SimCommand,
  WorkerInMessage,
  WorkerOutMessage,
  collectBufferTransferables,
  createFrameBuffers,
  packWorldFrame,
} from './framePacker';
import { WORLD_HEIGHT, WORLD_WIDTH } from './types';
import { clamp } from './prng';

interface WorkerGlobalLike {
  postMessage(message: WorkerOutMessage, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<WorkerInMessage>) => void) | null;
}

const workerSelf = self as unknown as WorkerGlobalLike;

const world = new PelagosWorld();
const bufferPool: FrameBuffers[] = [createFrameBuffers(), createFrameBuffers()];

let jumpingRemaining = 0;
let lastObsTick = -9999;
let smoothedMsPerTick = 0.8;

function takeBuffers(): FrameBuffers {
  return bufferPool.pop() ?? createFrameBuffers();
}

function findOpenWaterNear(x: number, y: number): { x: number; y: number } | null {
  const cx = clamp(x, 40, WORLD_WIDTH - 40);
  const cy = clamp(y, 40, WORLD_HEIGHT - 40);
  if (!world.fluid.isSolidWorld(cx, cy)) return { x: cx, y: cy };
  for (let r = 36; r <= 340; r += 36) {
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const tx = clamp(cx + Math.cos(ang) * r, 40, WORLD_WIDTH - 40);
      const ty = clamp(cy + Math.sin(ang) * r, 40, WORLD_HEIGHT - 40);
      if (!world.fluid.isSolidWorld(tx, ty)) return { x: tx, y: ty };
    }
  }
  return null;
}

function applyCommand(
  cmd: SimCommand
): { toast?: string; autoSelectId?: number; forceObs?: boolean } {
  switch (cmd.type) {
    case 'loadScenario': {
      const scen = getScenarioById(cmd.scenarioId);
      jumpingRemaining = 0;
      world.loadScenario(scen);
      return { toast: `${scen.name} initialized`, forceObs: true };
    }
    case 'setConfig': {
      Object.assign(world.config, cmd.patch);
      return {};
    }
    case 'stir': {
      world.fluid.addVelocityImpulse(cmd.x, cmd.y, cmd.vx, cmd.vy, cmd.radius);
      return {};
    }
    case 'feed': {
      world.fluid.addNutrient(cmd.x, cmd.y, cmd.amount, cmd.radius);
      if (cmd.detritusCount > 0) {
        world.spawnDetritusCluster(cmd.x, cmd.y, cmd.detritusCount, cmd.spread, 158, cmd.energy);
      }
      return {};
    }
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
    case 'ventToggle': {
      if (world.removeVentNear(cmd.x, cmd.y, 38)) {
        return { toast: 'Removed hydrothermal vent' };
      }
      world.addVent(cmd.x, cmd.y, 1.25, 54);
      return { toast: 'Placed hydrothermal vent' };
    }
    case 'jetAdd': {
      world.addJet(cmd.x, cmd.y, cmd.angle, cmd.strength, cmd.radius);
      return { toast: 'Placed directional current jet' };
    }
    case 'jetRemove': {
      if (world.removeJetNear(cmd.x, cmd.y, cmd.maxDist)) {
        return { toast: 'Removed current jet' };
      }
      return {};
    }
    case 'mutagen': {
      const n = world.applyMutagenPulse(cmd.x, cmd.y, cmd.radius);
      return {
        toast: n > 0 ? `Mutated ${n} organism${n === 1 ? '' : 's'}` : 'UV pulse emitted',
        forceObs: n > 0,
      };
    }
    case 'sonarPing': {
      world.sonarPing(cmd.x, cmd.y);
      return {};
    }
    case 'spawnArchetype': {
      const g = createArchetypeGenome(cmd.archetype, world.rng);
      const created = world.spawnGenome(g, cmd.x, cmd.y);
      if (created) return { autoSelectId: created.id, forceObs: true };
      return { toast: 'Cannot spawn inside solid reef' };
    }
    case 'spawnGenome': {
      let lastId: number | undefined;
      for (let i = 0; i < cmd.count; i++) {
        const sx = cmd.count === 1 ? cmd.x : cmd.x + world.rng.range(-78, 78);
        const sy = cmd.count === 1 ? cmd.y : cmd.y + world.rng.range(-58, 58);
        const pt = findOpenWaterNear(sx, sy);
        if (!pt) continue;
        const c = world.spawnGenome(cmd.genome, pt.x, pt.y, i === 0 ? cmd.label : undefined);
        if (c) lastId = c.id;
      }
      if (lastId !== undefined) {
        return {
          autoSelectId: lastId,
          toast: cmd.label
            ? cmd.count > 1
              ? `Released ${cmd.count} × ${cmd.label}`
              : `Released ${cmd.label}`
            : undefined,
          forceObs: true,
        };
      }
      return { toast: 'Move camera over open water to release specimen' };
    }
    case 'cloneCreature': {
      const clone = world.cloneCreature(cmd.id);
      if (clone) {
        return { toast: `Cloned ${world.taxonomy.getSpeciesName(clone.speciesId)}`, forceObs: true };
      }
      return {};
    }
    case 'mutateCreature': {
      const target = world.getCreatureById(cmd.id);
      if (target && world.mutateCreatureById(cmd.id)) {
        return { toast: `Induced mutation in ${world.taxonomy.getSpeciesName(target.speciesId)}`, forceObs: true };
      }
      return {};
    }
    case 'reviveClade': {
      const pt = findOpenWaterNear(cmd.x, cmd.y);
      if (!pt) return { toast: 'Pan camera over open water to revive fossil' };
      const revived = world.reviveClade(cmd.cladeId, pt.x, pt.y);
      if (revived) {
        return {
          autoSelectId: revived.id,
          toast: `Revived ${world.taxonomy.getSpeciesName(cmd.cladeId)}`,
          forceObs: true,
        };
      }
      return {};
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
        jumpingRemaining = 0;
        return {
          toast: `Branched timeline at Gen ${world.maxGeneration} (tick ${world.tick})`,
          forceObs: true,
        };
      }
      return {};
    }
    case 'importSnapshot': {
      jumpingRemaining = 0;
      world.importSnapshot(cmd.snapshot);
      return {
        toast: `Restored biosphere (${world.creatures.length} organisms, Gen ${world.maxGeneration})`,
        forceObs: true,
      };
    }
    case 'startJump': {
      jumpingRemaining = Math.max(0, Math.round(cmd.ticks));
      return {};
    }
    case 'requestExportSnapshot': {
      const snapshot = world.exportSnapshot();
      workerSelf.postMessage({
        type: 'exportSnapshot',
        requestId: cmd.requestId,
        snapshot,
      });
      return {};
    }
  }
}

workerSelf.onmessage = (ev: MessageEvent<WorkerInMessage>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'recycle') {
      if (bufferPool.length < 3) {
        bufferPool.push(msg.buffers);
      }
      return;
    }

    if (msg.type === 'init') {
      const scen = getScenarioById(msg.scenarioId);
      world.loadScenario(scen);
      lastObsTick = world.tick;
      const buffers = takeBuffers();
      const frame = packWorldFrame(world, buffers, {
        selectedCreatureId: null,
        showTrails: false,
        includeObservatory: true,
        simMsPerTick: 0.6,
        jumpingRemaining: 0,
      });
      workerSelf.postMessage({ type: 'frame', frame }, collectBufferTransferables(buffers));
      return;
    }

    if (msg.type === 'tick') {
      let toastMessage: string | undefined;
      let autoSelectCreatureId: number | undefined;
      let forceObs = msg.forceObservatory;

      for (let i = 0; i < msg.commands.length; i++) {
        const res = applyCommand(msg.commands[i]);
        if (res.toast) toastMessage = res.toast;
        if (res.autoSelectId !== undefined) autoSelectCreatureId = res.autoSelectId;
        if (res.forceObs) forceObs = true;
      }

      let stepsRan = 0;
      const t0 = performance.now();
      if (jumpingRemaining > 0) {
        // Chunked off-thread fast-forward: smoothly animates at 60 FPS without blocking UI!
        const chunk = Math.min(28, jumpingRemaining);
        world.stepMany(chunk);
        jumpingRemaining -= chunk;
        stepsRan = chunk;
        world.drainEvents();
        if (jumpingRemaining <= 0) {
          forceObs = true;
          toastMessage = `Advanced to generation ${world.maxGeneration}`;
        }
      } else if (msg.steps > 0) {
        for (let s = 0; s < msg.steps; s++) {
          world.step();
        }
        stepsRan = msg.steps;
      }
      const elapsed = performance.now() - t0;
      if (stepsRan > 0) {
        const perTick = elapsed / stepsRan;
        smoothedMsPerTick = smoothedMsPerTick * 0.85 + perTick * 0.15;
      }

      const includeObs =
        forceObs || (msg.observatoryOpen && Math.abs(world.tick - lastObsTick) >= 20);
      if (includeObs) {
        lastObsTick = world.tick;
      }

      const buffers = takeBuffers();
      const frame = packWorldFrame(world, buffers, {
        selectedCreatureId: msg.selectedCreatureId,
        showTrails: msg.showTrails,
        includeObservatory: includeObs,
        simMsPerTick: smoothedMsPerTick,
        jumpingRemaining,
        toastMessage,
        autoSelectCreatureId,
      });

      workerSelf.postMessage({ type: 'frame', frame }, collectBufferTransferables(buffers));
    }
  } catch (err) {
    workerSelf.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
