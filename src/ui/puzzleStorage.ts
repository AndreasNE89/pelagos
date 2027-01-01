export interface TrialRecord {
  stars: number;
  bestTicks: number;
  bestActions: number;
  solvedAt: number;
}

export type TrialProgressMap = Record<string, TrialRecord>;

const STORAGE_KEY = 'pelagos.trials.v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function loadTrialProgress(): TrialProgressMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const src = parsed as Record<string, unknown>;
    const sanitized: TrialProgressMap = {};
    for (const key of Object.keys(src)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const entry = src[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      if (
        typeof rec.stars !== 'number' ||
        !Number.isFinite(rec.stars) ||
        rec.stars < 1 ||
        typeof rec.bestTicks !== 'number' ||
        !Number.isFinite(rec.bestTicks) ||
        typeof rec.bestActions !== 'number' ||
        !Number.isFinite(rec.bestActions) ||
        typeof rec.solvedAt !== 'number' ||
        !Number.isFinite(rec.solvedAt)
      ) {
        continue;
      }
      sanitized[key] = {
        stars: Math.min(3, Math.max(1, Math.floor(rec.stars))),
        bestTicks: Math.max(0, rec.bestTicks),
        bestActions: Math.max(0, rec.bestActions),
        solvedAt: rec.solvedAt,
      };
    }
    return sanitized;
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
  if (FORBIDDEN_KEYS.has(puzzleId)) return map;
  const safeStars = Math.min(3, Math.max(1, Math.floor(Number.isFinite(stars) ? stars : 1)));
  const safeTicks = Math.max(0, Number.isFinite(ticks) ? ticks : 0);
  const safeActions = Math.max(0, Number.isFinite(actions) ? actions : 0);
  const prev = Object.prototype.hasOwnProperty.call(map, puzzleId) ? map[puzzleId] : undefined;
  const next: TrialProgressMap = {
    ...map,
    [puzzleId]: {
      stars: prev ? Math.max(prev.stars, safeStars) : safeStars,
      bestTicks: prev ? Math.min(prev.bestTicks, safeTicks) : safeTicks,
      bestActions: prev ? Math.min(prev.bestActions, safeActions) : safeActions,
      solvedAt: Date.now(),
    },
  };
  saveTrialProgress(next);
  return next;
}

export function getSolvedCount(map: TrialProgressMap, validIds: readonly string[]): number {
  let n = 0;
  for (let i = 0; i < validIds.length; i++) {
    const id = validIds[i];
    if (Object.prototype.hasOwnProperty.call(map, id) && map[id].stars >= 1) n++;
  }
  return n;
}

export function getTotalStars(map: TrialProgressMap, validIds: readonly string[]): number {
  let sum = 0;
  for (let i = 0; i < validIds.length; i++) {
    const id = validIds[i];
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      sum += map[id].stars;
    }
  }
  return sum;
}
