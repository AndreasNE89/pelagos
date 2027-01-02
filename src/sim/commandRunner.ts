import { PelagosWorld } from './world';
import { getScenarioById } from './scenarios';
import { getPuzzleById } from './puzzles';
import { createArchetypeGenome } from './genome';
import { ExportWavPayload, SimCommand } from './framePacker';
import { WORLD_HEIGHT, WORLD_WIDTH, WorldSnapshotV1 } from './types';
import { clamp } from './prng';

export interface CommandExecHooks {
  onResetJump(): void;
  onStartJump(ticks: number): void;
  onExportSnapshot(requestId: number, snapshot: WorldSnapshotV1): void;
  onExportWav(requestId: number, payload: ExportWavPayload): void;
}

export interface CommandExecResult {
  toast?: string;
  autoSelectId?: number;
  forceObs?: boolean;
}

function findOpenWaterNear(world: PelagosWorld, x: number, y: number): { x: number; y: number } | null {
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

/**
 * Shared command dispatcher executed identically inside both the Web Worker and
 * the synchronous main-thread fallback, enforcing Puzzle Trial tool limits & refunds.
 */
export function executeWorldCommand(
  world: PelagosWorld,
  cmd: SimCommand,
  hooks: CommandExecHooks
): CommandExecResult {
  switch (cmd.type) {
    case 'loadScenario': {
      const scen = getScenarioById(cmd.scenarioId);
      hooks.onResetJump();
      world.loadScenario(scen);
      return { toast: `${scen.name} initialized`, forceObs: true };
    }
    case 'loadPuzzle': {
      const puzzle = getPuzzleById(cmd.puzzleId);
      hooks.onResetJump();
      world.loadPuzzle(puzzle, cmd.runId);
      return { toast: `Trial ${puzzle.title}`, forceObs: true };
    }
    case 'puzzleStrokeStart': {
      const check = world.canUseTool(cmd.tool);
      if (!check.ok) return { toast: check.reason };
      world.recordPuzzleToolUse(cmd.tool, true);
      return {};
    }
    case 'setConfig': {
      if (world.activePuzzle) {
        return { toast: 'Environment parameters are locked during field trials' };
      }
      Object.assign(world.config, cmd.patch);
      return {};
    }
    case 'stir': {
      const check = world.canUseTool('stir');
      if (!check.ok) return {};
      world.fluid.addVelocityImpulse(cmd.x, cmd.y, cmd.vx, cmd.vy, cmd.radius);
      return {};
    }
    case 'feed': {
      if (cmd.consumeCharge) {
        const check = world.canUseTool('feed');
        if (!check.ok) {
          world.puzzleFeedStrokeBudget = 0;
          return { toast: check.reason };
        }
        world.recordPuzzleToolUse('feed', true);
        world.puzzleFeedStrokeBudget = world.activePuzzle ? 12 : 0;
      } else if (world.activePuzzle) {
        if (!world.activePuzzle.allowedTools.includes('feed') || world.puzzleFeedStrokeBudget <= 0) {
          return {};
        }
        world.puzzleFeedStrokeBudget--;
      }
      world.fluid.addNutrient(cmd.x, cmd.y, cmd.amount, cmd.radius);
      if (cmd.detritusCount > 0) {
        world.spawnDetritusCluster(cmd.x, cmd.y, cmd.detritusCount, cmd.spread, 158, cmd.energy);
      }
      return {};
    }
    case 'feedStrokeEnd': {
      world.puzzleFeedStrokeBudget = 0;
      return {};
    }
    case 'rockLine': {
      if (world.activePuzzle && !world.activePuzzle.allowedTools.includes('rock')) {
        return {};
      }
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
      world.refreshPuzzlePacket();
      return {};
    }
    case 'ventToggle': {
      if (world.activePuzzle && !world.activePuzzle.allowedTools.includes('vent')) {
        return { toast: 'Vent is locked in this trial' };
      }
      if (world.removeVentNear(cmd.x, cmd.y, 38)) {
        world.refundPuzzleToolUse('vent');
        return { toast: 'Removed hydrothermal vent' };
      }
      const check = world.canUseTool('vent');
      if (!check.ok) return { toast: check.reason };
      world.addVent(cmd.x, cmd.y, 1.25, 54);
      world.recordPuzzleToolUse('vent', true);
      return { toast: 'Placed hydrothermal vent' };
    }
    case 'jetAdd': {
      const check = world.canUseTool('jet');
      if (!check.ok) return { toast: check.reason };
      world.addJet(cmd.x, cmd.y, cmd.angle, cmd.strength, cmd.radius);
      world.recordPuzzleToolUse('jet', true);
      return { toast: 'Placed directional current jet' };
    }
    case 'jetRemove': {
      if (world.activePuzzle && !world.activePuzzle.allowedTools.includes('jet')) {
        return {};
      }
      if (world.removeJetNear(cmd.x, cmd.y, cmd.maxDist)) {
        world.refundPuzzleToolUse('jet');
        return { toast: 'Removed current jet' };
      }
      return {};
    }
    case 'mutagen': {
      const check = world.canUseTool('mutagen');
      if (!check.ok) return { toast: check.reason };
      world.recordPuzzleToolUse('mutagen', true);
      const n = world.applyMutagenPulse(cmd.x, cmd.y, cmd.radius);
      return {
        toast: n > 0 ? `Mutated ${n} organism${n === 1 ? '' : 's'}` : 'UV pulse emitted',
        forceObs: n > 0,
      };
    }
    case 'sonarPing': {
      if (world.activePuzzle && !world.activePuzzle.allowSonar) {
        return { toast: 'Active sonar is locked in this trial' };
      }
      world.sonarPing(cmd.x, cmd.y);
      world.recordPuzzleSonarPing();
      return {};
    }
    case 'spawnArchetype': {
      const check = world.canUseTool('spawn');
      if (!check.ok) return { toast: check.reason };
      const g = createArchetypeGenome(cmd.archetype, world.rng);
      const created = world.spawnGenome(g, cmd.x, cmd.y);
      if (created) {
        world.recordPuzzleToolUse('spawn', true);
        return { autoSelectId: created.id, forceObs: true };
      }
      return { toast: 'Cannot spawn inside solid reef' };
    }
    case 'spawnGenome': {
      if (world.activePuzzle) {
        return { toast: 'Custom specimen release is disabled during field trials' };
      }
      let lastId: number | undefined;
      for (let i = 0; i < cmd.count; i++) {
        const sx = cmd.count === 1 ? cmd.x : cmd.x + world.rng.range(-78, 78);
        const sy = cmd.count === 1 ? cmd.y : cmd.y + world.rng.range(-58, 58);
        const pt = findOpenWaterNear(world, sx, sy);
        if (!pt) continue;
        const c = world.spawnGenome(cmd.genome, pt.x, pt.y, i === 0 ? cmd.label : undefined);
        if (c) {
          lastId = c.id;
        }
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
      if (world.activePuzzle) return { toast: 'Cloning is disabled during field trials' };
      const clone = world.cloneCreature(cmd.id);
      if (clone) {
        return { toast: `Cloned ${world.taxonomy.getSpeciesName(clone.speciesId)}`, forceObs: true };
      }
      return {};
    }
    case 'mutateCreature': {
      if (world.activePuzzle) return { toast: 'Use Mutagen tool during field trials' };
      const target = world.getCreatureById(cmd.id);
      if (target && world.mutateCreatureById(cmd.id)) {
        return { toast: `Induced mutation in ${world.taxonomy.getSpeciesName(target.speciesId)}`, forceObs: true };
      }
      return {};
    }
    case 'reviveClade': {
      if (world.activePuzzle) return { toast: 'Fossil revival is available in Sandbox mode' };
      const pt = findOpenWaterNear(world, cmd.x, cmd.y);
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
      if (world.activePuzzle) return { toast: 'Reef stamps are disabled during field trials' };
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
      if (world.activePuzzle) return { toast: 'Time Machine branching is available in Sandbox mode' };
      const ok = world.restoreEpoch(cmd.index);
      if (ok) {
        hooks.onResetJump();
        return {
          toast: `Branched timeline at Gen ${world.maxGeneration} (tick ${world.tick})`,
          forceObs: true,
        };
      }
      return {};
    }
    case 'importSnapshot': {
      if (world.activePuzzle) {
        return { toast: 'Loading saved tanks is available in Sandbox mode' };
      }
      hooks.onResetJump();
      world.importSnapshot(cmd.snapshot);
      return {
        toast: `Restored biosphere (${world.creatures.length} organisms, Gen ${world.maxGeneration})`,
        forceObs: true,
      };
    }
    case 'startJump': {
      if (world.activePuzzle && !world.activePuzzle.allowFastJump) {
        return { toast: '+500 ticks jump is locked in this trial' };
      }
      hooks.onStartJump(Math.max(0, Math.round(cmd.ticks)));
      return {};
    }
    case 'requestExportSnapshot': {
      hooks.onExportSnapshot(cmd.requestId, world.exportSnapshot());
      return {};
    }
    case 'requestExportWav': {
      hooks.onExportWav(cmd.requestId, world.exportAudioClipPayload(cmd.durationSec));
      return {};
    }
  }
}
