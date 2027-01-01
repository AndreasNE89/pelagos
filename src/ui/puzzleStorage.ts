export interface TrialRecord {
  stars: number;
  bestTicks: number;
  bestActions: number;
  solvedAt: number;
}

export type TrialProgressMap = Record<string, TrialRecord>;

const STORAGE_KEY = 'pelagos.trials.v1';

export function loadTrialProgress(): TrialProgressMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as TrialProgressMap;
  } catch {
    return {};
  }
}

export function saveTrialProgress(map: TrialProgressMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export function recordTrialVictory(
  map: TrialProgressMap,
  puzzleId: string,
  stars: number,
  ticks: number,
  actions: number
): TrialProgressMap {
  const prev = map[puzzleId];
  const next: TrialProgressMap = {
    ...map,
    [puzzleId]: {
      stars: prev ? Math.max(prev.stars, stars) : stars,
      bestTicks: prev ? Math.min(prev.bestTicks, ticks) : ticks,
      bestActions: prev ? Math.min(prev.bestActions, actions) : actions,
      solvedAt: Date.now(),
    },
  };
  saveTrialProgress(next);
  return next;
}

export function getSolvedCount(map: TrialProgressMap, validIds: readonly string[]): number {
  let n = 0;
  for (let i = 0; i < validIds.length; i++) {
    if (map[validIds[i]]?.stars >= 1) n++;
  }
  return n;
}

export function getTotalStars(map: TrialProgressMap, validIds: readonly string[]): number {
  let sum = 0;
  for (let i = 0; i < validIds.length; i++) {
    sum += map[validIds[i]]?.stars ?? 0;
  }
  return sum;
}
