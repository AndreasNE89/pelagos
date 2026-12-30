import { Genome, SavedSpecimen } from '../sim/types';
import { decodeDNA, encodeDNA, getTrophicGuild } from '../sim/genome';

const STORAGE_KEY = 'pelagos.specimen-jar.v1';

interface StoredRecord {
  id: string;
  label: string;
  speciesName: string;
  generation: number;
  savedAt: number;
  dnaCode: string;
}

export function loadSpecimenJar(): SavedSpecimen[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredRecord[];
    if (!Array.isArray(parsed)) return [];
    const out: SavedSpecimen[] = [];
    for (const item of parsed) {
      try {
        const genome = decodeDNA(item.dnaCode);
        out.push({
          id: item.id,
          label: item.label,
          speciesName: item.speciesName,
          generation: item.generation,
          savedAt: item.savedAt,
          trophicGuild: getTrophicGuild(genome.trophic),
          genome,
          dnaCode: item.dnaCode,
        });
      } catch {
        // Ignore corrupted individual entries gracefully
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSpecimenJar(items: readonly SavedSpecimen[]): void {
  try {
    const records: StoredRecord[] = items.map((s) => ({
      id: s.id,
      label: s.label,
      speciesName: s.speciesName,
      generation: s.generation,
      savedAt: s.savedAt,
      dnaCode: s.dnaCode,
    }));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function createSavedSpecimen(
  genome: Genome,
  speciesName: string,
  generation: number,
  label?: string
): SavedSpecimen {
  const dnaCode = encodeDNA(genome);
  return {
    id: `sp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    label: label ?? speciesName,
    speciesName,
    generation,
    savedAt: Date.now(),
    trophicGuild: getTrophicGuild(genome.trophic),
    genome,
    dnaCode,
  };
}
