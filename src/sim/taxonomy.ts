import { Clade, FieldNote, Genome } from './types';
import { cloneGenome, geneticDistance, getBodyPlanKind, getTrophicGuild } from './genome';

const MEDUSA_GENERA = [
  'Aurelia',
  'Chrysaora',
  'Pelagia',
  'Aequorea',
  'Atolla',
  'Periphylla',
];

const PTEROPOD_GENERA = [
  'Clione',
  'Limacina',
  'Velella',
  'Glaucus',
  'Pneumoderma',
  'Pteron',
];

const PHOTOTROPH_GENERA = [
  'Chlorovela',
  'Thalassia',
  'Ciliophora',
  'Virella',
  'Nectophyra',
  'Lumina',
  'Aureliax',
  'Planktera',
];

const OMNIVORE_GENERA = [
  'Pelagis',
  'Velaria',
  'Spirocha',
  'Corallina',
  'Noctiluca',
  'Benthis',
  'Pyrosoma',
  'Ctenophora',
];

const PREDATOR_GENERA = [
  'Morsula',
  'Raptoria',
  'Sagitta',
  'Dracona',
  'Charybdis',
  'Stygia',
  'Voracis',
  'Acanthos',
];

const FALLBACK_EPITHETS = [
  'pelagica',
  'marina',
  'profunda',
  'vaga',
  'clara',
  'tenera',
  'mira',
  'nova',
  'silva',
  'prima',
];

/**
 * Tracks real-time Darwinian speciation, assigns morphology-grounded binomial Latin names,
 * maintains the full phylogenetic tree (cladogram), and writes concise field-journal entries.
 */
export class TaxonomyRegistry {
  clades: Map<number, Clade> = new Map();
  cladeOrder: number[] = [];
  notes: FieldNote[] = [];

  private nextCladeId = 1;
  private nextNoteId = 1;
  private usedNames: Set<string> = new Set();

  /** Genetic distance beyond which an offspring founds a distinct species branch. */
  readonly speciationThreshold = 0.255;

  reset(): void {
    this.clades.clear();
    this.cladeOrder = [];
    this.notes = [];
    this.nextCladeId = 1;
    this.nextNoteId = 1;
    this.usedNames.clear();
  }

  registerFounder(genome: Genome, tick: number, generation: number, parentId: number | null = null): Clade {
    const id = this.nextCladeId++;
    const guild = getTrophicGuild(genome.trophic);
    const parent = parentId !== null ? this.clades.get(parentId) ?? null : null;
    const { name, traitNote } = this.generateBinomial(genome, parent, id);

    const clade: Clade = {
      id,
      name,
      parentId,
      bornTick: tick,
      extinctTick: null,
      generation,
      peakGeneration: generation,
      hue: genome.hue,
      trophicGuild: guild,
      founderGenome: cloneGenome(genome),
      peakPopulation: 1,
      livingCount: 1,
      totalBorn: 1,
      traitNote,
    };

    this.clades.set(id, clade);
    this.cladeOrder.push(id);

    if (parent !== null) {
      this.addNote(
        tick,
        generation,
        'speciation',
        `${name} diverged from ${parent.name} (${traitNote})`,
        id
      );
    }
    return clade;
  }

  /**
   * Decide whether a newborn stays in its parent's species, merges into a closely related living clade,
   * or founds a genuinely distinct daughter species.
   */
  classifyOffspring(
    genome: Genome,
    parentSpeciesId: number,
    tick: number,
    generation: number
  ): { speciesId: number; speciated: boolean; clade: Clade } {
    const parentClade = this.clades.get(parentSpeciesId);
    if (!parentClade) {
      const created = this.registerFounder(genome, tick, generation, null);
      return { speciesId: created.id, speciated: true, clade: created };
    }

    const distParent = geneticDistance(genome, parentClade.founderGenome);
    if (distParent < this.speciationThreshold) {
      parentClade.livingCount++;
      parentClade.totalBorn++;
      if (generation > parentClade.peakGeneration) parentClade.peakGeneration = generation;
      if (parentClade.livingCount > parentClade.peakPopulation) {
        parentClade.peakPopulation = parentClade.livingCount;
      }
      return { speciesId: parentClade.id, speciated: false, clade: parentClade };
    }

    // Check if genetically within another already-living clade before creating a redundant branch
    let nearestLiving: Clade | null = null;
    let nearestDist = this.speciationThreshold * 0.94;
    for (const clade of this.clades.values()) {
      if (clade.livingCount <= 0 || clade.id === parentClade.id) continue;
      const d = geneticDistance(genome, clade.founderGenome);
      if (d < nearestDist) {
        nearestDist = d;
        nearestLiving = clade;
      }
    }
    if (nearestLiving) {
      nearestLiving.livingCount++;
      nearestLiving.totalBorn++;
      if (generation > nearestLiving.peakGeneration) nearestLiving.peakGeneration = generation;
      if (nearestLiving.livingCount > nearestLiving.peakPopulation) {
        nearestLiving.peakPopulation = nearestLiving.livingCount;
      }
      return { speciesId: nearestLiving.id, speciated: false, clade: nearestLiving };
    }

    // Prune extinct ephemeral singletons (peak <= 2) when registry grows large so cladogram stays crisp
    if (this.clades.size >= 36) {
      this.pruneEphemeralExtinct();
    }

    if (this.clades.size < 90) {
      const daughter = this.registerFounder(genome, tick, generation, parentClade.id);
      return { speciesId: daughter.id, speciated: true, clade: daughter };
    }

    parentClade.livingCount++;
    parentClade.totalBorn++;
    if (generation > parentClade.peakGeneration) parentClade.peakGeneration = generation;
    if (parentClade.livingCount > parentClade.peakPopulation) {
      parentClade.peakPopulation = parentClade.livingCount;
    }
    return { speciesId: parentClade.id, speciated: false, clade: parentClade };
  }

  private pruneEphemeralExtinct(): void {
    // Only prune leaf clades (no children referencing them) that went extinct with peak <= 2
    const hasChild = new Set<number>();
    for (const c of this.clades.values()) {
      if (c.parentId !== null) hasChild.add(c.parentId);
    }
    const removable: number[] = [];
    for (const id of this.cladeOrder) {
      const c = this.clades.get(id);
      if (!c) continue;
      if (c.livingCount === 0 && c.peakPopulation <= 2 && !hasChild.has(c.id)) {
        removable.push(c.id);
      }
    }
    if (removable.length === 0) return;
    const removeSet = new Set(removable);
    for (const id of removable) {
      this.clades.delete(id);
    }
    this.cladeOrder = this.cladeOrder.filter((id) => !removeSet.has(id));
  }

  recordBirthInExisting(speciesId: number, generation = 1): void {
    const c = this.clades.get(speciesId);
    if (!c) return;
    c.livingCount++;
    c.totalBorn++;
    c.extinctTick = null; // Clear extinction timestamp if revived into the tank
    if (generation > c.peakGeneration) c.peakGeneration = generation;
    if (c.livingCount > c.peakPopulation) c.peakPopulation = c.livingCount;
  }

  recordDeath(speciesId: number, tick: number, generation: number): boolean {
    const c = this.clades.get(speciesId);
    if (!c) return false;
    c.livingCount = Math.max(0, c.livingCount - 1);
    if (c.livingCount === 0 && c.extinctTick === null) {
      c.extinctTick = tick;
      if (c.peakPopulation >= 3) {
        this.addNote(
          tick,
          generation,
          'extinction',
          `${c.name} went extinct after peaking at ${c.peakPopulation} individuals`,
          c.id
        );
      }
      return true;
    }
    return false;
  }

  addNote(
    tick: number,
    generation: number,
    kind: FieldNote['kind'],
    text: string,
    speciesId?: number
  ): void {
    this.notes.unshift({
      id: this.nextNoteId++,
      tick,
      generation,
      kind,
      text,
      speciesId,
    });
    if (this.notes.length > 100) {
      this.notes.length = 100;
    }
  }

  /** Notable extinct clades (peak >= 3) preserved for the interactive Fossil Record Museum. */
  getFossilClades(): Clade[] {
    const out: Clade[] = [];
    for (const id of this.cladeOrder) {
      const c = this.clades.get(id);
      if (c && c.livingCount === 0 && c.peakPopulation >= 3) out.push(c);
    }
    out.sort((a, b) => b.peakPopulation - a.peakPopulation || (b.extinctTick ?? 0) - (a.extinctTick ?? 0));
    return out;
  }

  getLivingClades(): Clade[] {
    const out: Clade[] = [];
    for (const id of this.cladeOrder) {
      const c = this.clades.get(id);
      if (c && c.livingCount > 0) out.push(c);
    }
    out.sort((a, b) => b.livingCount - a.livingCount);
    return out;
  }

  getAllClades(): Clade[] {
    return this.cladeOrder.map((id) => this.clades.get(id)!).filter(Boolean);
  }

  getSpeciesName(speciesId: number): string {
    return this.clades.get(speciesId)?.name ?? `Clade #${speciesId}`;
  }

  private generateBinomial(
    genome: Genome,
    parent: Clade | null,
    id: number
  ): { name: string; traitNote: string } {
    const guild = getTrophicGuild(genome.trophic);
    const plan = getBodyPlanKind(genome.bodyPlan);
    const genera =
      plan === 'medusa' && guild !== 'predator'
        ? MEDUSA_GENERA
        : plan === 'pteropod' && guild !== 'predator'
          ? PTEROPOD_GENERA
          : guild === 'phototroph'
            ? PHOTOTROPH_GENERA
            : guild === 'predator'
              ? PREDATOR_GENERA
              : OMNIVORE_GENERA;

    // Daughter species keep parent genus when retaining both guild and body plan
    let genus: string;
    if (parent && parent.trophicGuild === guild && getBodyPlanKind(parent.founderGenome.bodyPlan) === plan) {
      genus = parent.name.split(' ')[0];
    } else {
      genus = genera[(id * 3 + genome.segmentCount) % genera.length];
    }

    // Determine standout trait & descriptive epithet
    const candidates: Array<{ epithet: string; note: string; score: number }> = [
      {
        epithet: 'medusae',
        note: 'pulsing jet-propulsion bell',
        score: plan === 'medusa' ? 1.15 : 0,
      },
      {
        epithet: 'alata',
        note: 'broad gliding pelagic wings',
        score: plan === 'pteropod' && genome.wingSpan > 0.55 ? 1.12 : 0,
      },
      {
        epithet: 'cirrata',
        note: 'long trailing tentacles',
        score: genome.tentacleCount >= 4 ? 1.05 : 0,
      },
      {
        epithet: 'thermophila',
        note: 'heat-adapted vent specialist',
        score: genome.preferredTemp > 0.56 ? genome.preferredTemp * 1.4 : 0,
      },
      {
        epithet: 'abyssalis',
        note: 'cold-water specialist',
        score: genome.preferredTemp < 0.2 ? (0.3 - genome.preferredTemp) * 3.0 : 0,
      },
      {
        epithet: 'spinosa',
        note: 'heavy defensive spines',
        score: genome.spineArmor > 0.5 ? genome.spineArmor * 1.25 : 0,
      },
      {
        epithet: 'velox',
        note: 'elongated high-thrust flagellum',
        score: genome.flagellumLength > 1.0 ? genome.flagellumLength * 0.85 : 0,
      },
      {
        epithet: 'lucens',
        note: 'bright bioluminescent photophore',
        score: genome.photophore > 0.7 ? genome.photophore * 1.05 : 0,
      },
      {
        epithet: 'ferox',
        note: 'specialized predatory jaws',
        score: genome.trophic > 0.75 ? genome.trophic * 1.15 : 0,
      },
      {
        epithet: 'magna',
        note: 'enlarged multi-segment body',
        score: genome.bodyScale > 1.3 ? genome.bodyScale * 0.75 : 0,
      },
      {
        epithet: 'minima',
        note: 'compact agile morphology',
        score: genome.bodyScale < 0.82 ? (1.0 - genome.bodyScale) * 3.2 : 0,
      },
      {
        epithet: 'ciliata',
        note: 'dense maneuvering cilia',
        score: genome.ciliaDensity > 0.72 ? genome.ciliaDensity * 0.95 : 0,
      },
      {
        epithet: 'oculata',
        note: 'long-range photoreceptors',
        score: genome.eyeRange > 165 ? genome.eyeRange / 200 : 0,
      },
      {
        epithet: 'cerebrata',
        note: 'expanded recurrent connectome',
        score: genome.brain.hiddenCount >= 9 ? 0.95 : 0,
      },
    ];

    // If diverging from parent, boost traits that shifted most relative to parent
    if (parent) {
      const pg = parent.founderGenome;
      if (genome.preferredTemp - pg.preferredTemp > 0.14) {
        candidates.push({ epithet: 'calida', note: 'warmer thermal niche', score: 1.5 });
      }
      if (genome.spineArmor - pg.spineArmor > 0.18) {
        candidates.push({ epithet: 'armata', note: 'evolved thicker spines', score: 1.45 });
      }
      if (genome.trophic - pg.trophic > 0.16) {
        candidates.push({ epithet: 'rapax', note: 'shifted toward predation', score: 1.6 });
      }
      if (pg.trophic - genome.trophic > 0.16) {
        candidates.push({ epithet: 'viridis', note: 'shifted toward grazing', score: 1.55 });
      }
      if (genome.flagellumLength - pg.flagellumLength > 0.22) {
        candidates.push({ epithet: 'cursor', note: 'faster tail propulsion', score: 1.4 });
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    for (const c of candidates) {
      if (c.score <= 0) break;
      const candidateName = `${genus} ${c.epithet}`;
      if (!this.usedNames.has(candidateName)) {
        this.usedNames.add(candidateName);
        return { name: candidateName, traitNote: c.note };
      }
    }

    // Try alternate genus with top epithet, then fallback epithets
    const topNote = candidates[0]?.score > 0 ? candidates[0].note : 'drifted lineage';
    for (const altGenus of genera) {
      for (const ep of FALLBACK_EPITHETS) {
        const nm = `${altGenus} ${ep}`;
        if (!this.usedNames.has(nm)) {
          this.usedNames.add(nm);
          return { name: nm, traitNote: topNote };
        }
      }
    }

    const roman = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][id % 9];
    const fallback = `${genus} ${FALLBACK_EPITHETS[id % FALLBACK_EPITHETS.length]} ${roman}`;
    this.usedNames.add(fallback);
    return { name: fallback, traitNote: topNote };
  }
}
