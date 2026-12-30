import { ArchetypeId, BodyPlanKind, Genome, TrophicGuild } from './types';
import { PRNG, clamp, wrapHue } from './prng';
import { cloneBrain, createStarterBrain, crossoverBrain, mutateBrain } from './brain';

export function getTrophicGuild(trophic: number): TrophicGuild {
  if (trophic < 0.35) return 'phototroph';
  if (trophic < 0.67) return 'omnivore';
  return 'predator';
}

export function getBodyPlanKind(bodyPlan: number): BodyPlanKind {
  if (bodyPlan < 0.36) return 'polychaete';
  if (bodyPlan < 0.68) return 'pteropod';
  return 'medusa';
}

export function cloneGenome(g: Genome): Genome {
  return {
    ...g,
    brain: cloneBrain(g.brain),
  };
}

/** Generate a starter genome tailored to one of six natural marine ecological archetypes. */
export function createArchetypeGenome(archetype: ArchetypeId, rng: PRNG): Genome {
  const brainKind =
    archetype === 'predator'
      ? 'predator'
      : archetype === 'thermophile'
        ? 'thermophile'
        : archetype === 'grazer' || archetype === 'pteropod'
          ? 'grazer'
          : 'filter';
  const brain = createStarterBrain(brainKind, rng);

  if (archetype === 'grazer') {
    return {
      bodyPlan: rng.range(0.06, 0.28),
      wingSpan: rng.range(0.05, 0.28),
      tentacleCount: rng.chance(0.25) ? 2 : 0,
      segmentCount: rng.int(3, 4),
      bodyScale: rng.range(0.85, 1.12),
      aspectRatio: rng.range(0.88, 1.2),
      taper: rng.range(0.45, 0.72),
      flagellumLength: rng.range(0.35, 0.75),
      ciliaDensity: rng.range(0.55, 0.92),
      spineArmor: rng.range(0.08, 0.32),
      trophic: rng.range(0.06, 0.24),
      eyeRange: rng.range(85, 130),
      eyeFov: rng.range(1.15, 1.65),
      chemoGain: rng.range(1.05, 1.65),
      photophore: rng.range(0.35, 0.68),
      preferredTemp: rng.range(0.22, 0.38),
      tempTolerance: rng.range(0.22, 0.34),
      reproEnergy: rng.range(108, 135),
      offspringShare: rng.range(0.44, 0.5),
      cpgFreq: rng.range(1.3, 2.0),
      hue: wrapHue(rng.range(145, 188)), // seafoam emerald-cyan
      iridescence: rng.range(0.3, 0.65),
      membraneAlpha: rng.range(0.52, 0.74),
      brain,
    };
  }

  if (archetype === 'pteropod') {
    // Translucent winged sea-angel glider
    return {
      bodyPlan: rng.range(0.42, 0.62),
      wingSpan: rng.range(0.68, 0.96),
      tentacleCount: rng.int(0, 2),
      segmentCount: rng.int(3, 4),
      bodyScale: rng.range(0.95, 1.25),
      aspectRatio: rng.range(0.82, 1.08),
      taper: rng.range(0.32, 0.54),
      flagellumLength: rng.range(0.25, 0.55),
      ciliaDensity: rng.range(0.28, 0.6),
      spineArmor: rng.range(0.05, 0.22),
      trophic: rng.range(0.14, 0.42),
      eyeRange: rng.range(105, 155),
      eyeFov: rng.range(1.2, 1.75),
      chemoGain: rng.range(1.1, 1.7),
      photophore: rng.range(0.55, 0.88),
      preferredTemp: rng.range(0.22, 0.42),
      tempTolerance: rng.range(0.24, 0.36),
      reproEnergy: rng.range(115, 145),
      offspringShare: rng.range(0.44, 0.5),
      cpgFreq: rng.range(1.15, 1.85),
      hue: wrapHue(rng.range(184, 232)), // translucent glacial cyan-periwinkle
      iridescence: rng.range(0.62, 0.95),
      membraneAlpha: rng.range(0.44, 0.66),
      brain,
    };
  }

  if (archetype === 'medusa') {
    // Pulsing bioluminescent jellyfish bell with trailing stinging/filter tentacles
    return {
      bodyPlan: rng.range(0.74, 0.96),
      wingSpan: rng.range(0.15, 0.45),
      tentacleCount: rng.int(3, 6),
      segmentCount: rng.int(3, 5),
      bodyScale: rng.range(1.05, 1.38),
      aspectRatio: rng.range(1.08, 1.42),
      taper: rng.range(0.35, 0.62),
      flagellumLength: rng.range(0.1, 0.35),
      ciliaDensity: rng.range(0.1, 0.35),
      spineArmor: rng.range(0.18, 0.48),
      trophic: rng.range(0.38, 0.64),
      eyeRange: rng.range(95, 145),
      eyeFov: rng.range(1.3, 1.95),
      chemoGain: rng.range(1.05, 1.6),
      photophore: rng.range(0.72, 0.98),
      preferredTemp: rng.range(0.2, 0.44),
      tempTolerance: rng.range(0.26, 0.4),
      reproEnergy: rng.range(125, 158),
      offspringShare: rng.range(0.43, 0.5),
      cpgFreq: rng.range(0.95, 1.48), // slow hypnotic pulsing rhythm
      hue: wrapHue(rng.range(258, 318)), // abyssal orchid-violet-rose
      iridescence: rng.range(0.68, 0.96),
      membraneAlpha: rng.range(0.42, 0.64),
      brain,
    };
  }

  if (archetype === 'filter') {
    return {
      bodyPlan: rng.range(0.22, 0.56),
      wingSpan: rng.range(0.32, 0.68),
      tentacleCount: rng.int(0, 2),
      segmentCount: rng.int(4, 5),
      bodyScale: rng.range(0.95, 1.24),
      aspectRatio: rng.range(0.74, 1.04),
      taper: rng.range(0.38, 0.65),
      flagellumLength: rng.range(0.65, 1.05),
      ciliaDensity: rng.range(0.45, 0.8),
      spineArmor: rng.range(0.22, 0.52),
      trophic: rng.range(0.4, 0.6),
      eyeRange: rng.range(105, 150),
      eyeFov: rng.range(1.05, 1.55),
      chemoGain: rng.range(0.95, 1.45),
      photophore: rng.range(0.45, 0.82),
      preferredTemp: rng.range(0.24, 0.48),
      tempTolerance: rng.range(0.25, 0.38),
      reproEnergy: rng.range(120, 150),
      offspringShare: rng.range(0.43, 0.5),
      cpgFreq: rng.range(1.5, 2.3),
      hue: wrapHue(rng.range(192, 242)), // pelagic cerulean-violet
      iridescence: rng.range(0.45, 0.82),
      membraneAlpha: rng.range(0.48, 0.72),
      brain,
    };
  }

  if (archetype === 'thermophile') {
    return {
      bodyPlan: rng.range(0.08, 0.44),
      wingSpan: rng.range(0.12, 0.48),
      tentacleCount: rng.int(0, 3),
      segmentCount: rng.int(3, 5),
      bodyScale: rng.range(0.9, 1.18),
      aspectRatio: rng.range(0.78, 1.1),
      taper: rng.range(0.42, 0.72),
      flagellumLength: rng.range(0.55, 0.95),
      ciliaDensity: rng.range(0.35, 0.72),
      spineArmor: rng.range(0.28, 0.6),
      trophic: rng.range(0.22, 0.48),
      eyeRange: rng.range(80, 125),
      eyeFov: rng.range(1.1, 1.6),
      chemoGain: rng.range(1.2, 1.85),
      photophore: rng.range(0.65, 0.95),
      preferredTemp: rng.range(0.62, 0.82),
      tempTolerance: rng.range(0.18, 0.3),
      reproEnergy: rng.range(115, 145),
      offspringShare: rng.range(0.44, 0.5),
      cpgFreq: rng.range(1.4, 2.2),
      hue: wrapHue(rng.range(28, 56)), // warm vent amber-gold
      iridescence: rng.range(0.5, 0.85),
      membraneAlpha: rng.range(0.55, 0.78),
      brain,
    };
  }

  // Predator
  return {
    bodyPlan: rng.range(0.04, 0.32),
    wingSpan: rng.range(0.1, 0.36),
    tentacleCount: rng.chance(0.2) ? 2 : 0,
    segmentCount: rng.int(4, 6),
    bodyScale: rng.range(1.12, 1.42),
    aspectRatio: rng.range(0.62, 0.85),
    taper: rng.range(0.3, 0.55),
    flagellumLength: rng.range(0.95, 1.38),
    ciliaDensity: rng.range(0.18, 0.45),
    spineArmor: rng.range(0.15, 0.42),
    trophic: rng.range(0.76, 0.94),
    eyeRange: rng.range(145, 200),
    eyeFov: rng.range(0.78, 1.25),
    chemoGain: rng.range(0.7, 1.2),
    photophore: rng.range(0.35, 0.72),
    preferredTemp: rng.range(0.22, 0.44),
    tempTolerance: rng.range(0.26, 0.4),
    reproEnergy: rng.range(145, 185),
    offspringShare: rng.range(0.42, 0.48),
    cpgFreq: rng.range(1.85, 2.75),
    hue: wrapHue(rng.range(346, 382)), // coral crimson-amber
    iridescence: rng.range(0.35, 0.72),
    membraneAlpha: rng.range(0.58, 0.82),
    brain,
  };
}

/** Mutate morphological, physiological, body-plan, and neural traits. */
export function mutateGenome(g: Genome, rate: number, rng: PRNG): Genome {
  const drift = (val: number, scale: number, min: number, max: number) => {
    if (!rng.chance(rate * 0.72)) return val;
    const leap = rng.chance(0.08) ? 2.4 : 1.0;
    return clamp(val + rng.gaussian(0, scale * leap), min, max);
  };

  let segs = g.segmentCount;
  if (rng.chance(rate * 0.18)) {
    segs = clamp(segs + (rng.chance(0.5) ? 1 : -1), 2, 7);
  }

  let tentacles = g.tentacleCount;
  if (rng.chance(rate * 0.16)) {
    tentacles = clamp(tentacles + (rng.chance(0.5) ? 1 : -1), 0, 6);
  }

  return {
    bodyPlan: drift(g.bodyPlan, 0.08, 0.0, 1.0),
    wingSpan: drift(g.wingSpan, 0.1, 0.0, 1.0),
    tentacleCount: tentacles,
    segmentCount: segs,
    bodyScale: drift(g.bodyScale, 0.1, 0.65, 1.85),
    aspectRatio: drift(g.aspectRatio, 0.085, 0.55, 1.55),
    taper: drift(g.taper, 0.06, 0.25, 0.92),
    flagellumLength: drift(g.flagellumLength, 0.12, 0.05, 1.5),
    ciliaDensity: drift(g.ciliaDensity, 0.095, 0.0, 1.0),
    spineArmor: drift(g.spineArmor, 0.1, 0.0, 1.0),
    trophic: drift(g.trophic, 0.08, 0.02, 0.98),
    eyeRange: drift(g.eyeRange, 14, 48, 220),
    eyeFov: drift(g.eyeFov, 0.12, 0.45, 2.2),
    chemoGain: drift(g.chemoGain, 0.14, 0.2, 2.0),
    photophore: drift(g.photophore, 0.1, 0.05, 1.0),
    preferredTemp: drift(g.preferredTemp, 0.07, 0.08, 0.92),
    tempTolerance: drift(g.tempTolerance, 0.03, 0.12, 0.44),
    reproEnergy: drift(g.reproEnergy, 8, 85, 210),
    offspringShare: drift(g.offspringShare, 0.025, 0.35, 0.55),
    cpgFreq: drift(g.cpgFreq, 0.16, 0.85, 3.2),
    hue: rng.chance(rate * 0.8) ? wrapHue(g.hue + rng.gaussian(0, 10)) : g.hue,
    iridescence: drift(g.iridescence, 0.08, 0.05, 1.0),
    membraneAlpha: drift(g.membraneAlpha, 0.05, 0.35, 0.85),
    brain: mutateBrain(g.brain, rate, rng),
  };
}

/** Sexual recombination (blend/pick morphological genes + crossover CTRNN weights). */
export function crossoverGenome(a: Genome, b: Genome, rng: PRNG): Genome {
  const mix = (x: number, y: number) => {
    const t = rng.next();
    if (t < 0.35) return x;
    if (t < 0.7) return y;
    return (x + y) * 0.5;
  };

  let dh = b.hue - a.hue;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  const childHue = wrapHue(a.hue + dh * rng.range(0.2, 0.8));

  return {
    bodyPlan: mix(a.bodyPlan, b.bodyPlan),
    wingSpan: mix(a.wingSpan, b.wingSpan),
    tentacleCount: rng.chance(0.5) ? a.tentacleCount : b.tentacleCount,
    segmentCount: rng.chance(0.5) ? a.segmentCount : b.segmentCount,
    bodyScale: mix(a.bodyScale, b.bodyScale),
    aspectRatio: mix(a.aspectRatio, b.aspectRatio),
    taper: mix(a.taper, b.taper),
    flagellumLength: mix(a.flagellumLength, b.flagellumLength),
    ciliaDensity: mix(a.ciliaDensity, b.ciliaDensity),
    spineArmor: mix(a.spineArmor, b.spineArmor),
    trophic: mix(a.trophic, b.trophic),
    eyeRange: mix(a.eyeRange, b.eyeRange),
    eyeFov: mix(a.eyeFov, b.eyeFov),
    chemoGain: mix(a.chemoGain, b.chemoGain),
    photophore: mix(a.photophore, b.photophore),
    preferredTemp: mix(a.preferredTemp, b.preferredTemp),
    tempTolerance: mix(a.tempTolerance, b.tempTolerance),
    reproEnergy: mix(a.reproEnergy, b.reproEnergy),
    offspringShare: mix(a.offspringShare, b.offspringShare),
    cpgFreq: mix(a.cpgFreq, b.cpgFreq),
    hue: childHue,
    iridescence: mix(a.iridescence, b.iridescence),
    membraneAlpha: mix(a.membraneAlpha, b.membraneAlpha),
    brain: crossoverBrain(a.brain, b.brain, rng),
  };
}

/** Normalized phylogenetic distance between two genomes. */
export function geneticDistance(a: Genome, b: Genome): number {
  let d2 = 0;
  const add = (diff: number, weight: number) => {
    d2 += diff * diff * weight;
  };

  add(a.bodyPlan - b.bodyPlan, 1.8);
  add(a.wingSpan - b.wingSpan, 0.75);
  add((a.tentacleCount - b.tentacleCount) / 6, 0.85);
  add((a.segmentCount - b.segmentCount) / 5, 1.3);
  add((a.bodyScale - b.bodyScale) / 1.2, 1.2);
  add((a.aspectRatio - b.aspectRatio) / 1.0, 0.7);
  add((a.flagellumLength - b.flagellumLength) / 1.5, 0.9);
  add(a.ciliaDensity - b.ciliaDensity, 0.7);
  add(a.spineArmor - b.spineArmor, 1.1);
  add(a.trophic - b.trophic, 2.4);
  add((a.eyeRange - b.eyeRange) / 170, 0.6);
  add(a.photophore - b.photophore, 0.5);
  add((a.preferredTemp - b.preferredTemp) / 0.85, 1.8);
  add((a.cpgFreq - b.cpgFreq) / 2.4, 0.5);
  add((a.brain.hiddenCount - b.brain.hiddenCount) / 4, 0.6);

  const rawH = Math.abs(a.hue - b.hue);
  const hueDiff = Math.min(rawH, 360 - rawH) / 180;
  add(hueDiff, 0.55);

  const sharedOut = Math.min(a.brain.wOut.length, b.brain.wOut.length);
  if (sharedOut > 0) {
    let wDiff2 = 0;
    for (let i = 0; i < sharedOut; i++) {
      const dw = a.brain.wOut[i] - b.brain.wOut[i];
      wDiff2 += dw * dw;
    }
    const rmsW = Math.sqrt(wDiff2 / sharedOut) / 2.2;
    add(rmsW, 0.95);
  }

  return Math.sqrt(d2 / 3.2);
}

/** Compact portable DNA string codec (`PLG1:...`) backward-compatible with v1 & v2 genomes. */
export function encodeDNA(g: Genome): string {
  const payload = {
    v: 2,
    bp: round3(g.bodyPlan),
    ws: round3(g.wingSpan),
    tc: g.tentacleCount,
    s: g.segmentCount,
    sc: round3(g.bodyScale),
    ar: round3(g.aspectRatio),
    tp: round3(g.taper),
    fl: round3(g.flagellumLength),
    ci: round3(g.ciliaDensity),
    sp: round3(g.spineArmor),
    tr: round3(g.trophic),
    er: round3(g.eyeRange),
    ef: round3(g.eyeFov),
    cg: round3(g.chemoGain),
    ph: round3(g.photophore),
    pt: round3(g.preferredTemp),
    tt: round3(g.tempTolerance),
    re: round3(g.reproEnergy),
    os: round3(g.offspringShare),
    cf: round3(g.cpgFreq),
    hu: round3(g.hue),
    ir: round3(g.iridescence),
    ma: round3(g.membraneAlpha),
    b: {
      h: g.brain.hiddenCount,
      wi: Array.from(g.brain.wIn, round3),
      wr: Array.from(g.brain.wRec, round3),
      wo: Array.from(g.brain.wOut, round3),
      bh: Array.from(g.brain.bHidden, round3),
      bo: Array.from(g.brain.bOut, round3),
      ta: Array.from(g.brain.tau, round3),
    },
  };
  return 'PLG1:' + toBase64(JSON.stringify(payload));
}

export function decodeDNA(code: string): Genome {
  const trimmed = code.trim();
  if (!trimmed.startsWith('PLG1:')) {
    throw new Error('DNA code must start with PLG1:');
  }
  const parsed = JSON.parse(fromBase64(trimmed.slice(5)));
  if ((parsed.v !== 1 && parsed.v !== 2) || !parsed.b) {
    throw new Error('Unsupported Pelagos DNA version');
  }
  const h = clamp(Math.round(Number(parsed.b.h)), 6, 10);
  return {
    bodyPlan: parsed.bp !== undefined ? clamp(Number(parsed.bp), 0, 1) : 0.15,
    wingSpan: parsed.ws !== undefined ? clamp(Number(parsed.ws), 0, 1) : 0.15,
    tentacleCount: parsed.tc !== undefined ? clamp(Math.round(Number(parsed.tc)), 0, 6) : 0,
    segmentCount: clamp(Math.round(Number(parsed.s)), 2, 7),
    bodyScale: clamp(Number(parsed.sc), 0.65, 1.85),
    aspectRatio: clamp(Number(parsed.ar), 0.55, 1.55),
    taper: clamp(Number(parsed.tp), 0.25, 0.92),
    flagellumLength: clamp(Number(parsed.fl), 0.05, 1.5),
    ciliaDensity: clamp(Number(parsed.ci), 0, 1),
    spineArmor: clamp(Number(parsed.sp), 0, 1),
    trophic: clamp(Number(parsed.tr), 0.02, 0.98),
    eyeRange: clamp(Number(parsed.er), 48, 220),
    eyeFov: clamp(Number(parsed.ef), 0.45, 2.2),
    chemoGain: clamp(Number(parsed.cg), 0.2, 2.0),
    photophore: clamp(Number(parsed.ph), 0.05, 1),
    preferredTemp: clamp(Number(parsed.pt), 0.08, 0.92),
    tempTolerance: clamp(Number(parsed.tt), 0.12, 0.44),
    reproEnergy: clamp(Number(parsed.re), 85, 210),
    offspringShare: clamp(Number(parsed.os), 0.35, 0.55),
    cpgFreq: clamp(Number(parsed.cf), 0.85, 3.2),
    hue: wrapHue(Number(parsed.hu)),
    iridescence: clamp(Number(parsed.ir), 0.05, 1),
    membraneAlpha: clamp(Number(parsed.ma), 0.35, 0.85),
    brain: {
      hiddenCount: h,
      wIn: Float32Array.from(parsed.b.wi),
      wRec: Float32Array.from(parsed.b.wr),
      wOut: Float32Array.from(parsed.b.wo),
      bHidden: Float32Array.from(parsed.b.bh),
      bOut: Float32Array.from(parsed.b.bo),
      tau: Float32Array.from(parsed.b.ta),
    },
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function toBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}
