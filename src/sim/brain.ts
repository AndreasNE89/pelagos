import {
  BRAIN_INPUTS,
  BRAIN_OUTPUTS,
  BrainGenome,
  MAX_HIDDEN,
  MIN_HIDDEN,
} from './types';
import { PRNG, clamp } from './prng';

export const SENSOR_LABELS: readonly string[] = [
  'Left eye · food',
  'Right eye · food',
  'Left eye · threat',
  'Right eye · threat',
  'Nutrient level',
  'Nutrient gradient',
  'Attractant gradient',
  'Alarm scent',
  'Fluid shear',
  'Thermal comfort',
  'Energy reserve',
  'Pacemaker pulse',
];

export const MOTOR_LABELS: readonly string[] = [
  'Swim thrust',
  'Spine steering',
  'Burst lunge',
  'Photophore flash',
  'Pheromone gland',
];

/**
 * Step a Continuous-Time Recurrent Neural Network (CTRNN):
 *   tau_i * dy_i/dt = -y_i + sum_j(wIn_ij * I_j) + sum_k(wRec_ik * tanh(y_k)) + b_i
 * Returns normalized motor outputs in [-1, 1] (or [0, 1] where appropriate during decoding).
 */
export function stepBrain(
  brain: BrainGenome,
  state: Float32Array,
  inputs: Float32Array,
  outputs: Float32Array,
  dt: number
): void {
  const h = brain.hiddenCount;
  const wIn = brain.wIn;
  const wRec = brain.wRec;
  const bHidden = brain.bHidden;
  const tau = brain.tau;

  // Snapshot tanh activations for synchronous recurrent update
  const act = scratchAct;
  for (let i = 0; i < h; i++) {
    act[i] = Math.tanh(state[i]);
  }

  for (let i = 0; i < h; i++) {
    let sum = bHidden[i];
    const inOff = i * BRAIN_INPUTS;
    for (let j = 0; j < BRAIN_INPUTS; j++) {
      sum += wIn[inOff + j] * inputs[j];
    }
    const recOff = i * h;
    for (let k = 0; k < h; k++) {
      sum += wRec[recOff + k] * act[k];
    }
    const alpha = clamp(dt / Math.max(0.08, tau[i]), 0.02, 0.85);
    state[i] = clamp(state[i] + (sum - state[i]) * alpha, -6, 6);
  }

  // Recompute output layer from updated hidden activations
  for (let i = 0; i < h; i++) {
    act[i] = Math.tanh(state[i]);
  }

  const wOut = brain.wOut;
  const bOut = brain.bOut;
  for (let o = 0; o < BRAIN_OUTPUTS; o++) {
    let sum = bOut[o];
    const outOff = o * h;
    for (let i = 0; i < h; i++) {
      sum += wOut[outOff + i] * act[i];
    }
    outputs[o] = Math.tanh(sum);
  }
}

const scratchAct = new Float32Array(MAX_HIDDEN);

export function cloneBrain(b: BrainGenome): BrainGenome {
  return {
    hiddenCount: b.hiddenCount,
    wIn: new Float32Array(b.wIn),
    wRec: new Float32Array(b.wRec),
    wOut: new Float32Array(b.wOut),
    bHidden: new Float32Array(b.bHidden),
    bOut: new Float32Array(b.bOut),
    tau: new Float32Array(b.tau),
  };
}

/**
 * Create a biologically primed starter CTRNN for an ecological archetype.
 * Innate reflexes give coherent swimming, chemotaxis, threat-evasion, and hunting from tick 0,
 * while open weights and recurrent loops let natural selection reshape every pathway.
 */
export function createStarterBrain(
  archetype: 'grazer' | 'filter' | 'predator' | 'thermophile',
  rng: PRNG
): BrainGenome {
  const hiddenCount = archetype === 'predator' ? 8 : 7;
  const wIn = new Float32Array(hiddenCount * BRAIN_INPUTS);
  const wRec = new Float32Array(hiddenCount * hiddenCount);
  const wOut = new Float32Array(BRAIN_OUTPUTS * hiddenCount);
  const bHidden = new Float32Array(hiddenCount);
  const bOut = new Float32Array(BRAIN_OUTPUTS);
  const tau = new Float32Array(hiddenCount);

  // Small baseline random wiring across all connections
  for (let i = 0; i < wIn.length; i++) wIn[i] = rng.gaussian(0, 0.22);
  for (let i = 0; i < wRec.length; i++) wRec[i] = rng.gaussian(0, 0.14);
  for (let i = 0; i < wOut.length; i++) wOut[i] = rng.gaussian(0, 0.24);
  for (let i = 0; i < hiddenCount; i++) {
    bHidden[i] = rng.gaussian(0, 0.15);
    tau[i] = rng.range(0.22, 0.95);
  }
  for (let i = 0; i < BRAIN_OUTPUTS; i++) {
    bOut[i] = rng.gaussian(0, 0.1);
  }

  // Hidden unit roles (softly initialized, completely evolvable):
  // H0: Forward swimming pacemaker & exploration drive
  // H1: Turn toward food / nutrient gradient (left-right steering)
  // H2: Threat evasion steering + alarm burst
  // H3: Thermal comfort & current station-keeping
  // H4: Bioluminescence & social pheromone signaling
  // H5: Predation lunge / feeding slow-down modulator

  const setIn = (hIdx: number, inIdx: number, val: number) => {
    wIn[hIdx * BRAIN_INPUTS + inIdx] = val + rng.gaussian(0, 0.12);
  };
  const setOut = (oIdx: number, hIdx: number, val: number) => {
    wOut[oIdx * hiddenCount + hIdx] = val + rng.gaussian(0, 0.12);
  };

  // H0: Cruise rhythm driven by CPG pacemaker (11) & hunger (low energy = move more)
  setIn(0, 11, 0.85);
  setIn(0, 10, -0.55);
  setIn(0, 4, archetype === 'grazer' ? -0.6 : -0.2); // slow down on rich nutrient patches
  bHidden[0] = 0.55;
  setOut(0, 0, 1.25); // -> swim thrust

  // H1: Steering toward nutrient gradient (5) & eye food asymmetry (0 left, 1 right)
  setIn(1, 5, archetype === 'predator' ? 0.25 : 1.55);
  setIn(1, 0, archetype === 'predator' ? -1.75 : -0.75); // food on left -> negative steer (turn left)
  setIn(1, 1, archetype === 'predator' ? 1.75 : 0.75);   // food on right -> positive steer (turn right)
  setIn(1, 6, archetype === 'filter' ? 0.9 : 0.45);       // attractant pheromone taxis
  setOut(1, 1, 1.35); // -> steering

  // H2: Evade threats (left threat -> steer right, right threat -> steer left) + escape burst
  setIn(2, 2, archetype === 'predator' ? 0.45 : 1.65);
  setIn(2, 3, archetype === 'predator' ? -0.45 : -1.65);
  setIn(2, 7, 0.9); // alarm scent
  setOut(1, 2, 1.45); // -> evasive steering
  setOut(2, 2, archetype === 'predator' ? 0.3 : 1.15); // -> burst escape

  // H3: Thermal comfort (9) & fluid shear (8)
  setIn(3, 9, archetype === 'thermophile' ? 1.5 : 0.75);
  setIn(3, 8, 0.55);
  setOut(0, 3, 0.55);
  setOut(1, 3, 0.45);

  // H4: Bioluminescence & social chemistry
  setIn(4, 4, 0.7);
  setIn(4, 7, 0.85);
  setIn(4, 10, 0.6);
  setOut(3, 4, 1.15); // -> photophore flash
  setOut(4, 4, 0.95); // -> pheromone release

  // H5: Predator lunge when target visible in both/either eye
  if (archetype === 'predator') {
    setIn(5, 0, 1.25);
    setIn(5, 1, 1.25);
    setIn(5, 10, -0.35);
    setOut(0, 5, 1.0);
    setOut(2, 5, 1.55); // burst lunge
  } else {
    setIn(5, 7, 1.1); // alarm scent -> flee fast
    setOut(0, 5, 0.75);
    setOut(2, 5, 0.65);
  }

  // Bias outputs slightly so organisms start swimming gently rather than stalling
  bOut[0] = archetype === 'predator' ? 0.35 : 0.22;
  bOut[2] = -0.55; // burst off unless triggered
  bOut[3] = -0.2;

  return { hiddenCount, wIn, wRec, wOut, bHidden, bOut, tau };
}

/** Mutate brain weights, time constants, and occasionally hidden neuron topology. */
export function mutateBrain(brain: BrainGenome, rate: number, rng: PRNG): BrainGenome {
  let h = brain.hiddenCount;
  let wIn = new Float32Array(brain.wIn);
  let wRec = new Float32Array(brain.wRec);
  let wOut = new Float32Array(brain.wOut);
  let bHidden = new Float32Array(brain.bHidden);
  let bOut = new Float32Array(brain.bOut);
  let tau = new Float32Array(brain.tau);

  const sigma = 0.22 * (0.6 + rate);

  const mutateArray = (arr: Float32Array, min: number, max: number) => {
    for (let i = 0; i < arr.length; i++) {
      if (rng.chance(rate * 0.45)) {
        const leap = rng.chance(0.08) ? 2.5 : 1.0;
        arr[i] = clamp(arr[i] + rng.gaussian(0, sigma * leap), min, max);
      }
    }
  };

  mutateArray(wIn, -3.5, 3.5);
  mutateArray(wRec, -2.5, 2.5);
  mutateArray(wOut, -3.5, 3.5);
  mutateArray(bHidden, -2.5, 2.5);
  mutateArray(bOut, -2.5, 2.5);

  for (let i = 0; i < h; i++) {
    if (rng.chance(rate * 0.35)) {
      tau[i] = clamp(tau[i] * Math.exp(rng.gaussian(0, 0.18)), 0.12, 1.8);
    }
  }

  // Structural neuro-evolution: occasionally add or prune a hidden neuron
  if (rng.chance(rate * 0.08) && h < MAX_HIDDEN) {
    const nextH = h + 1;
    const nIn = new Float32Array(nextH * BRAIN_INPUTS);
    const nRec = new Float32Array(nextH * nextH);
    const nOut = new Float32Array(BRAIN_OUTPUTS * nextH);
    const nBH = new Float32Array(nextH);
    const nTau = new Float32Array(nextH);

    nIn.set(wIn);
    for (let j = 0; j < BRAIN_INPUTS; j++) {
      nIn[h * BRAIN_INPUTS + j] = rng.gaussian(0, 0.25);
    }
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < h; c++) {
        nRec[r * nextH + c] = wRec[r * h + c];
      }
      nRec[r * nextH + h] = rng.gaussian(0, 0.12);
    }
    for (let c = 0; c < nextH; c++) {
      nRec[h * nextH + c] = rng.gaussian(0, 0.12);
    }
    for (let o = 0; o < BRAIN_OUTPUTS; o++) {
      for (let c = 0; c < h; c++) {
        nOut[o * nextH + c] = wOut[o * h + c];
      }
      nOut[o * nextH + h] = rng.gaussian(0, 0.22);
    }
    nBH.set(bHidden);
    nBH[h] = rng.gaussian(0, 0.15);
    nTau.set(tau);
    nTau[h] = rng.range(0.2, 1.1);

    h = nextH;
    wIn = nIn;
    wRec = nRec;
    wOut = nOut;
    bHidden = nBH;
    tau = nTau;
  } else if (rng.chance(rate * 0.05) && h > MIN_HIDDEN) {
    // Prune the last hidden unit (keeps core reflex indices intact while allowing simplification)
    const nextH = h - 1;
    const nIn = new Float32Array(nextH * BRAIN_INPUTS);
    const nRec = new Float32Array(nextH * nextH);
    const nOut = new Float32Array(BRAIN_OUTPUTS * nextH);
    const nBH = new Float32Array(nextH);
    const nTau = new Float32Array(nextH);

    nIn.set(wIn.subarray(0, nextH * BRAIN_INPUTS));
    for (let r = 0; r < nextH; r++) {
      for (let c = 0; c < nextH; c++) {
        nRec[r * nextH + c] = wRec[r * h + c];
      }
    }
    for (let o = 0; o < BRAIN_OUTPUTS; o++) {
      for (let c = 0; c < nextH; c++) {
        nOut[o * nextH + c] = wOut[o * h + c];
      }
    }
    nBH.set(bHidden.subarray(0, nextH));
    nTau.set(tau.subarray(0, nextH));

    h = nextH;
    wIn = nIn;
    wRec = nRec;
    wOut = nOut;
    bHidden = nBH;
    tau = nTau;
  }

  return { hiddenCount: h, wIn, wRec, wOut, bHidden, bOut, tau };
}

/** Sexual recombination across two brains (handles differing hidden counts cleanly). */
export function crossoverBrain(a: BrainGenome, b: BrainGenome, rng: PRNG): BrainGenome {
  const dominant = rng.chance(0.5) ? a : b;
  const secondary = dominant === a ? b : a;
  const h = dominant.hiddenCount;
  const sharedH = Math.min(a.hiddenCount, b.hiddenCount);

  const child = cloneBrain(dominant);

  for (let i = 0; i < sharedH; i++) {
    if (rng.chance(0.5)) {
      child.bHidden[i] = secondary.bHidden[i];
      child.tau[i] = secondary.tau[i];
      for (let j = 0; j < BRAIN_INPUTS; j++) {
        child.wIn[i * BRAIN_INPUTS + j] = secondary.wIn[i * BRAIN_INPUTS + j];
      }
    }
    for (let k = 0; k < sharedH; k++) {
      if (rng.chance(0.5)) {
        child.wRec[i * h + k] = secondary.wRec[i * secondary.hiddenCount + k];
      }
    }
  }

  for (let o = 0; o < BRAIN_OUTPUTS; o++) {
    if (rng.chance(0.5)) child.bOut[o] = secondary.bOut[o];
    for (let i = 0; i < sharedH; i++) {
      if (rng.chance(0.5)) {
        child.wOut[o * h + i] = secondary.wOut[o * secondary.hiddenCount + i];
      }
    }
  }

  return child;
}
