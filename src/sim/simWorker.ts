import { PelagosWorld } from './world';
import { getScenarioById } from './scenarios';
import { executeWorldCommand } from './commandRunner';
import {
  ExportWavPayload,
  FrameBuffers,
  WorkerInMessage,
  WorkerOutMessage,
  collectBufferTransferables,
  createFrameBuffers,
  packWorldFrame,
} from './framePacker';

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

const execHooks = {
  onResetJump: () => {
    jumpingRemaining = 0;
  },
  onStartJump: (ticks: number) => {
    jumpingRemaining = ticks;
  },
  onExportSnapshot: (requestId: number, snapshot: import('./types').WorldSnapshotV1) => {
    workerSelf.postMessage({
      type: 'exportSnapshot',
      requestId,
      snapshot,
    });
  },
  onExportWav: (requestId: number, payload: ExportWavPayload) => {
    workerSelf.postMessage({
      type: 'exportWav',
      requestId,
      payload,
    });
  },
};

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
        const res = executeWorldCommand(world, msg.commands[i], execHooks);
        if (res.toast) toastMessage = res.toast;
        if (res.autoSelectId !== undefined) autoSelectCreatureId = res.autoSelectId;
        if (res.forceObs) forceObs = true;
      }

      let stepsRan = 0;
      const t0 = performance.now();
      if (jumpingRemaining > 0) {
        const wasPlaying = world.puzzleRuntime?.status === 'playing';
        const chunk = Math.min(28, jumpingRemaining);
        const startTick = world.tick;
        world.stepMany(chunk);
        const actualSteps = world.tick - startTick;
        const endedTrial =
          wasPlaying && world.puzzleRuntime !== null && world.puzzleRuntime.status !== 'playing';
        jumpingRemaining = endedTrial ? 0 : Math.max(0, jumpingRemaining - chunk);
        stepsRan = actualSteps;
        if (!world.activePuzzle) {
          world.drainEvents();
        }
        if (jumpingRemaining <= 0) {
          forceObs = true;
          if (!endedTrial) {
            toastMessage = `Advanced to generation ${world.maxGeneration}`;
          }
        }
      } else if (msg.steps > 0) {
        const wasPlaying = world.puzzleRuntime?.status === 'playing';
        let ran = 0;
        for (let s = 0; s < msg.steps; s++) {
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
