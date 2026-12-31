import { clamp } from './prng';
import { ChallengeStatus, Creature, TelemetryPoint, WorldConfig } from './types';
import { TaxonomyRegistry } from './taxonomy';

export interface ChallengeEvalContext {
  tick: number;
  config: WorldConfig;
  creatures: readonly Creature[];
  telemetry: readonly TelemetryPoint[];
  taxonomy: TaxonomyRegistry;
  completedIds: Set<string>;
}

/**
 * Evaluate optional wet-lab evolutionary challenges against current biosphere state.
 * Once completed in a run, a challenge stays marked completed in `ctx.completedIds`.
 */
export function evaluateChallenges(ctx: ChallengeEvalContext): ChallengeStatus[] {
  const { tick, config, creatures, telemetry, taxonomy, completedIds } = ctx;
  const latest = telemetry.length > 0 ? telemetry[telemetry.length - 1] : null;
  const livingClades = taxonomy.getLivingClades();
  const speciesCount = latest ? latest.speciesCount : livingClades.length;

  // 1. Adaptive Radiation: 10+ living species simultaneously
  const radGoal = 10;
  if (speciesCount >= radGoal) completedIds.add('adaptive-radiation');
  const radDone = completedIds.has('adaptive-radiation');

  // 2. Symbiotic Oasis: 2+ simultaneous cleaner-host pairs OR 6+ living symbiotic cleanings logged
  let activeCleaners = 0;
  let activeHosts = 0;
  let totalSymbiosisCount = 0;
  let maxCladeTempPref = 0;
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i];
    if (c.symbiontPartnerId !== null && c.symbiosisGlow > 0.15) {
      if (c.symbiontRole === 'cleaner') activeCleaners++;
      else if (c.symbiontRole === 'host') activeHosts++;
    }
    totalSymbiosisCount += c.symbiosisCount;
  }
  for (let i = 0; i < livingClades.length; i++) {
    if (livingClades[i].livingCount >= 2 && livingClades[i].founderGenome.preferredTemp > maxCladeTempPref) {
      maxCladeTempPref = livingClades[i].founderGenome.preferredTemp;
    }
  }
  const activePairs = Math.min(activeCleaners, activeHosts);
  if (activePairs >= 2 || totalSymbiosisCount >= 6) {
    completedIds.add('symbiotic-oasis');
  }
  const symDone = completedIds.has('symbiotic-oasis');
  const symProgress = symDone
    ? 1
    : clamp(Math.max(activePairs / 2, totalSymbiosisCount / 6), 0, 1);

  // 3. Thermal Extremophile: living clade (pop >= 2) adapted to >= 32 °C (preferredTemp >= 0.58) in dim/abyssal basin
  const minBasinSun =
    config.sunlight *
    Math.min(config.westSunlightMultiplier, config.eastSunlightMultiplier);
  const dimWater = minBasinSun <= 0.35;
  const tempGoal = 0.58;
  if (dimWater && maxCladeTempPref >= tempGoal) {
    completedIds.add('abyssal-extremophile');
  }
  const thermoDone = completedIds.has('abyssal-extremophile');
  const thermoDeg = Math.round(4 + maxCladeTempPref * 48);
  const thermoProgress = thermoDone
    ? 1
    : clamp(
        (clamp(maxCladeTempPref / tempGoal, 0, 1) * 0.7) + (dimWater ? 0.3 : 0),
        0,
        0.95
      );

  // 4. Trophic Equilibrium: tick >= 450 with phototrophs >= 8, omnivores >= 6, predators >= 6
  const photo = latest?.phototrophs ?? 0;
  const omni = latest?.omnivores ?? 0;
  const pred = latest?.predators ?? 0;
  const guildReady = photo >= 8 && omni >= 6 && pred >= 6;
  if (tick >= 450 && guildReady) {
    completedIds.add('trophic-equilibrium');
  }
  const eqDone = completedIds.has('trophic-equilibrium');
  const eqGuildProgress =
    (clamp(photo / 8, 0, 1) + clamp(omni / 6, 0, 1) + clamp(pred / 6, 0, 1)) / 3;
  const eqTimeProgress = clamp(tick / 450, 0, 1);
  const eqProgress = eqDone ? 1 : clamp(eqGuildProgress * 0.65 + eqTimeProgress * 0.35, 0, 0.99);

  return [
    {
      id: 'adaptive-radiation',
      title: 'Adaptive Radiation',
      description: 'Cultivate 10+ living species simultaneously',
      progress: radDone ? 1 : clamp(speciesCount / radGoal, 0, 1),
      progressLabel: radDone ? 'Achieved' : `${speciesCount}/${radGoal} spp`,
      completed: radDone,
      hue: 168,
    },
    {
      id: 'symbiotic-oasis',
      title: 'Symbiotic Oasis',
      description: 'Foster cross-species cleaner–host mutualisms',
      progress: symProgress,
      progressLabel: symDone
        ? 'Achieved'
        : activePairs > 0
          ? `${activePairs}/2 pairs`
          : `${Math.min(6, totalSymbiosisCount)}/6 cleanings`,
      completed: symDone,
      hue: 148,
    },
    {
      id: 'abyssal-extremophile',
      title: 'Thermal Extremophile',
      description: 'Sustain a ≥32 °C clade in dim or abyssal water',
      progress: thermoProgress,
      progressLabel: thermoDone
        ? 'Achieved'
        : `${thermoDeg}°C · ${dimWater ? 'dim' : 'dim sun'}`,
      completed: thermoDone,
      hue: 28,
    },
    {
      id: 'trophic-equilibrium',
      title: 'Trophic Equilibrium',
      description: 'Balance all 3 guilds past tick 450 (8/6/6)',
      progress: eqProgress,
      progressLabel: eqDone
        ? 'Achieved'
        : `${photo}/${omni}/${pred} · t${Math.min(450, tick)}`,
      completed: eqDone,
      hue: 198,
    },
  ];
}
