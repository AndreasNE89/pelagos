import {
  Creature,
  EcologicalBulletin,
  EcologyEventKind,
  TelemetryPoint,
} from './types';
import { TaxonomyRegistry } from './taxonomy';

const COOLDOWNS: Record<EcologyEventKind, number> = {
  bloom: 660,
  radiation: 720,
  cascade: 690,
  'extinction-wave': 750,
  dominance: 900,
  swarm: 600,
  symbiosis: 660,
  geomorph: 780,
  dsl: 720,
};

/**
 * Macro-ecological event detector analyzing rolling telemetry, phylogenetic turnover,
 * and emergent collective behavior to synthesize concise naturalist field bulletins.
 */
export class EcologyDetector {
  private lastFired: Map<EcologyEventKind, number> = new Map();
  private lastDominantSpeciesId: number | null = null;
  private lastAccretedMilestone = 0;
  private lastErodedMilestone = 0;
  private lastDslState: 'mid' | 'surface' | 'deep' = 'mid';

  reset(): void {
    this.lastFired.clear();
    this.lastDominantSpeciesId = null;
    this.lastAccretedMilestone = 0;
    this.lastErodedMilestone = 0;
    this.lastDslState = 'mid';
  }

  private isReady(kind: EcologyEventKind, tick: number): boolean {
    const prev = this.lastFired.get(kind);
    return prev === undefined || tick - prev >= COOLDOWNS[kind];
  }

  private fire(
    kind: EcologyEventKind,
    title: string,
    detail: string,
    tick: number,
    generation: number,
    hue: number,
    speciesId?: number
  ): EcologicalBulletin {
    this.lastFired.set(kind, tick);
    return { kind, title, detail, tick, generation, hue, speciesId };
  }

  /**
   * Evaluate current world state (typically once per simulated second) and return at most
   * one salient macro-ecological bulletin when an authentic transition occurs.
   */
  evaluate(
    tick: number,
    maxGeneration: number,
    telemetry: readonly TelemetryPoint[],
    taxonomy: TaxonomyRegistry,
    creatures: readonly Creature[],
    totalReefAccreted = 0,
    totalReefEroded = 0,
    dslDepthNorm?: number,
    dslMigratorCount = 0
  ): EcologicalBulletin | null {
    if (tick < 150 || telemetry.length < 2) return null;

    const latest = telemetry[telemetry.length - 1];
    const lookbackIdx = Math.max(0, telemetry.length - 11); // ~300 ticks (~10s) window
    const prev = telemetry[lookbackIdx];

    // 1. Adaptive radiation: burst of genuine speciation branches
    if (tick >= 240 && this.isReady('radiation', tick)) {
      let recentDaughters = 0;
      let latestDaughterHue = 45;
      let latestDaughterId: number | undefined;
      for (const clade of taxonomy.clades.values()) {
        if (clade.parentId !== null && tick - clade.bornTick <= 450) {
          recentDaughters++;
          latestDaughterHue = clade.hue;
          latestDaughterId = clade.id;
        }
      }
      if (recentDaughters >= 3 && latest.speciesCount >= 5) {
        return this.fire(
          'radiation',
          'Adaptive radiation',
          `${recentDaughters} new clades branched across ${latest.speciesCount} living species`,
          tick,
          maxGeneration,
          latestDaughterHue,
          latestDaughterId
        );
      }
    }

    // 2. Mass extinction / ecological bottleneck
    if (this.isReady('extinction-wave', tick)) {
      let recentMajorExtinctions = 0;
      for (const clade of taxonomy.clades.values()) {
        if (
          clade.extinctTick !== null &&
          tick - clade.extinctTick <= 450 &&
          clade.peakPopulation >= 3
        ) {
          recentMajorExtinctions++;
        }
      }
      const sharpCrash =
        prev.totalPop >= 50 && latest.totalPop <= prev.totalPop * 0.56;
      if (recentMajorExtinctions >= 3 || sharpCrash) {
        const detail =
          recentMajorExtinctions >= 3
            ? `${recentMajorExtinctions} established lineages vanished in a rapid turnover wave`
            : `Population contracted from ${prev.totalPop} to ${latest.totalPop} organisms`;
        return this.fire(
          'extinction-wave',
          'Ecological bottleneck',
          detail,
          tick,
          maxGeneration,
          12
        );
      }
    }

    // 3. Trophic cascade (predator-prey swing)
    if (telemetry.length >= 8 && this.isReady('cascade', tick)) {
      const predDelta = latest.predators - prev.predators;
      const grazerDelta = latest.phototrophs - prev.phototrophs;
      if (predDelta >= 6 && latest.predators >= prev.predators * 1.45 && grazerDelta <= -12) {
        return this.fire(
          'cascade',
          'Trophic cascade',
          `Predator surge (${prev.predators}→${latest.predators}) compressed phototrophs to ${latest.phototrophs}`,
          tick,
          maxGeneration,
          8
        );
      }
      if (predDelta <= -6 && prev.predators >= 10 && grazerDelta >= 16) {
        return this.fire(
          'cascade',
          'Trophic rebound',
          `Predator decline released phototrophs (${prev.phototrophs}→${latest.phototrophs})`,
          tick,
          maxGeneration,
          164
        );
      }
    }

    // 4. Phytoplankton / phototroph bloom
    if (telemetry.length >= 6 && this.isReady('bloom', tick)) {
      const grazerRise = latest.phototrophs - prev.phototrophs;
      if (
        grazerRise >= 16 &&
        latest.phototrophs >= prev.phototrophs * 1.42 &&
        latest.meanNutrients >= 0.28
      ) {
        return this.fire(
          'bloom',
          'Pelagic bloom',
          `Phototroph wave expanded ${prev.phototrophs}→${latest.phototrophs} amid rich nutrients`,
          tick,
          maxGeneration,
          166
        );
      }
    }

    // 5. Clade ecological dominance
    if (tick >= 360 && latest.totalPop >= 35 && this.isReady('dominance', tick)) {
      const living = taxonomy.getLivingClades();
      if (living.length >= 2) {
        const leader = living[0];
        const share = leader.livingCount / latest.totalPop;
        if (share >= 0.48 && leader.id !== this.lastDominantSpeciesId) {
          this.lastDominantSpeciesId = leader.id;
          return this.fire(
            'dominance',
            'Clade ascendancy',
            `${leader.name} now comprises ${Math.round(share * 100)}% of the tank (${leader.livingCount} living)`,
            tick,
            maxGeneration,
            leader.hue,
            leader.id
          );
        }
      }
    }

    // 6. Symbiotic cleaning station wave (cross-species mutualism)
    if (creatures.length >= 10 && this.isReady('symbiosis', tick)) {
      let cleaners = 0;
      let hosts = 0;
      for (let i = 0; i < creatures.length; i++) {
        const c = creatures[i];
        if (c.symbiontPartnerId !== null && c.symbiosisGlow > 0.25) {
          if (c.symbiontRole === 'cleaner') cleaners++;
          else if (c.symbiontRole === 'host') hosts++;
        }
      }
      const activePairs = Math.min(cleaners, hosts);
      if (activePairs >= 2) {
        return this.fire(
          'symbiosis',
          'Cleaning station mutualism',
          `${activePairs} cross-species cleaner–host pairs exchanging grooming for metabolic energy`,
          tick,
          maxGeneration,
          152
        );
      }
    }

    // 7. Collective bioluminescent swarm / schooling alignment peak
    if (creatures.length >= 16 && this.isReady('swarm', tick)) {
      let courting = 0;
      let drafting = 0;
      let hueSum = 0;
      for (let i = 0; i < creatures.length; i++) {
        const c = creatures[i];
        if (c.courtshipTargetId !== null) {
          courting++;
          hueSum += c.genome.hue;
        }
        if (c.draftingFactor > 0.35) {
          drafting++;
        }
      }
      if (courting >= 6) {
        return this.fire(
          'swarm',
          'Bioluminescent courtship wave',
          `${courting} mature organisms locked in synchronized luminous displays`,
          tick,
          maxGeneration,
          hueSum / courting
        );
      }
      if (drafting >= 10) {
        return this.fire(
          'swarm',
          'Hydrodynamic schooling',
          `${drafting} organisms riding coordinated conspecific slipstreams`,
          tick,
          maxGeneration,
          196
        );
      }
    }

    // 8. Living biogeomorphology milestones (coral reef accretion & armored bio-erosion)
    if (this.isReady('geomorph', tick)) {
      const accreteDelta = totalReefAccreted - this.lastAccretedMilestone;
      const erodeDelta = totalReefEroded - this.lastErodedMilestone;
      if (accreteDelta >= 12 && accreteDelta >= erodeDelta) {
        this.lastAccretedMilestone = totalReefAccreted;
        return this.fire(
          'geomorph',
          'Living coral accretion',
          `Sunlit reef biofilms calcified +${totalReefAccreted} coral cells (${latest.reefCoveragePct.toFixed(1)}% reef cover)`,
          tick,
          maxGeneration,
          38
        );
      }
      if (erodeDelta >= 12) {
        this.lastErodedMilestone = totalReefEroded;
        return this.fire(
          'geomorph',
          'Reef bio-erosion',
          `Armored grazers carved ${totalReefEroded} reef margin cells into mineral-rich currents`,
          tick,
          maxGeneration,
          172
        );
      }
    }

    // 9. Deep Scattering Layer phototactic vertical migration pulses
    if (
      dslDepthNorm !== undefined &&
      dslMigratorCount >= 12 &&
      this.isReady('dsl', tick)
    ) {
      if (dslDepthNorm <= 0.39 && this.lastDslState !== 'surface') {
        this.lastDslState = 'surface';
        return this.fire(
          'dsl',
          'Dusk scattering ascent',
          `${dslMigratorCount} bioluminescent migrators rose to ${Math.round(dslDepthNorm * 100)}% depth`,
          tick,
          maxGeneration,
          208
        );
      }
      if (dslDepthNorm >= 0.61 && this.lastDslState !== 'deep') {
        this.lastDslState = 'deep';
        return this.fire(
          'dsl',
          'Dawn scattering descent',
          `${dslMigratorCount} migrators settled to ${Math.round(dslDepthNorm * 100)}% twilight refuge`,
          tick,
          maxGeneration,
          248
        );
      }
    }

    return null;
  }
}
