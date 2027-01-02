import { Creature, Genome, WORLD_HEIGHT } from './types';
import { clamp } from './prng';

export type DvmRole = 'migrator' | 'epipelagic' | 'hunter' | 'benthic';

export interface DvmProfile {
  role: DvmRole;
  /** Coupling strength [0..1]; 0 for hydrothermal benthic specialists. */
  strength: number;
}

export interface DvmTarget {
  /** Normalized water column depth [0 = surface, 1 = abyssal floor]. */
  targetNormY: number;
  strength: number;
}

export interface DslSnapshot {
  /** Normalized mean depth of vertical migrators [0..1]. */
  meanDepthNorm: number;
  /** Upper/lower world-space depth envelope (mean ± 1 SD clamped). */
  bandMinY: number;
  bandMaxY: number;
  migratorCount: number;
  chorusActive: boolean;
}

/**
 * Derive an organism's phototactic diel vertical migration role directly from existing
 * heritable `PLG1:` genome genes (zero DNA or snapshot schema changes).
 */
export function computeDvmProfile(g: Genome): DvmProfile {
  // Hydrothermal vent thermophiles remain anchored to deep mineral chimneys
  if (g.preferredTemp >= 0.55) {
    return { role: 'benthic', strength: 0 };
  }
  // Visual apex predators loosely shadow the sunlit hunting lanes & twilight corridor
  if (g.trophic >= 0.65) {
    return { role: 'hunter', strength: 0.42 };
  }
  // Bioluminescent grazers, pteropods & medusae form the Deep Scattering Layer
  if (g.photophore >= 0.42) {
    return {
      role: 'migrator',
      strength: clamp((g.photophore - 0.32) / 0.66, 0.25, 1.0),
    };
  }
  // Low-photophore phototrophs hold softly in sunlit epipelagic surface waters
  return {
    role: 'epipelagic',
    strength: clamp((0.46 - g.trophic) / 0.46, 0.18, 0.68),
  };
}

/**
 * Compute target normalized water-column depth for an organism given diurnal illumination.
 * Bright Day drives DSL migrators into dark mesopelagic refuge; Dusk/Night brings them up to bloom layers.
 */
export function computeDvmTargetDepth(
  profile: DvmProfile,
  diurnalLight: number
): DvmTarget {
  if (profile.role === 'benthic' || profile.strength <= 0) {
    return { targetNormY: 0.82, strength: 0 };
  }

  // Smoothly normalize Pelagos diurnalLight [0.24..1.0] -> [0..1]
  const sun = clamp((diurnalLight - 0.24) / 0.76, 0, 1);

  if (profile.role === 'migrator') {
    // Night surface foraging (~0.21) <-> Day deep dark refuge (~0.74)
    return {
      targetNormY: 0.21 + sun * 0.53,
      strength: profile.strength,
    };
  }
  if (profile.role === 'epipelagic') {
    // Surface phototrophs gently track sunlit upper band (~0.24 day, ~0.35 night)
    return {
      targetNormY: 0.35 - sun * 0.11,
      strength: profile.strength * 0.7,
    };
  }
  // Visual hunters cruise slightly shallower in bright water and shadow mid-depths at dusk/night
  return {
    targetNormY: 0.44 - sun * 0.14,
    strength: profile.strength * 0.6,
  };
}

/**
 * Visual predators experience slightly shorter sight range in deep dark water during bright daylight,
 * giving migrating scattering-layer organisms an authentic Darwinian survival advantage.
 */
export function getPredatorSightMultiplier(
  worldY: number,
  diurnalLight: number,
  isDiurnalActive: boolean
): number {
  if (!isDiurnalActive) return 1.0;
  const depthNorm = clamp(worldY / WORLD_HEIGHT, 0, 1);
  if (depthNorm <= 0.52) return 1.0;
  const sun = clamp((diurnalLight - 0.24) / 0.76, 0, 1);
  const depthShade = clamp((depthNorm - 0.52) / 0.42, 0, 1);
  // Up to 22% visual range attenuation in the dark abyssal refuge
  return 1 - depthShade * (0.14 + 0.08 * sun);
}

/**
 * Zero-allocation summary of the live Deep Scattering Layer across all active organisms.
 */
export function computeDslSnapshot(
  creatures: readonly Creature[],
  diurnalLight: number,
  phaseLabel: 'Day' | 'Dusk' | 'Night' | 'Dawn'
): DslSnapshot {
  let count = 0;
  let sumY = 0;
  let sumY2 = 0;

  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i];
    if (c.health <= 0) continue;
    const g = c.genome;
    if (g.preferredTemp >= 0.55 || g.trophic >= 0.65 || g.photophore < 0.42) continue;
    const y = clamp(c.y, 0, WORLD_HEIGHT);
    sumY += y;
    sumY2 += y * y;
    count++;
  }

  if (count === 0) {
    return {
      meanDepthNorm: 0.5,
      bandMinY: WORLD_HEIGHT * 0.42,
      bandMaxY: WORLD_HEIGHT * 0.58,
      migratorCount: 0,
      chorusActive: false,
    };
  }

  const meanY = sumY / count;
  const variance = Math.max(0, sumY2 / count - meanY * meanY);
  const sd = clamp(Math.sqrt(variance), 28, WORLD_HEIGHT * 0.22);
  const chorusActive =
    count >= 8 && (phaseLabel === 'Dusk' || phaseLabel === 'Dawn' || diurnalLight <= 0.44);

  return {
    meanDepthNorm: clamp(meanY / WORLD_HEIGHT, 0, 1),
    bandMinY: clamp(meanY - sd, 32, WORLD_HEIGHT - 32),
    bandMaxY: clamp(meanY + sd, 32, WORLD_HEIGHT - 32),
    migratorCount: count,
    chorusActive,
  };
}
