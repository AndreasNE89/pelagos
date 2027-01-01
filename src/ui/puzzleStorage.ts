export interface TrialRecord {
  stars: number;
  bestTicks: number;
  bestActions: number;
  solvedAt: number;
}

export type TrialProgressMap = Record<string, TrialRecord>;

const STORAGE_KEY = 'pelagos.trials.v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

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

export function getDailyDateKey(now = new Date()): string {
  const d = Number.isFinite(now.getTime()) ? now : new Date();
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseStrictDateKey(dateKey: string): { year: number; month: number; day: number } | null {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function shiftDateKey(dateKey: string, deltaDays: number): string | null {
  const parts = parseStrictDateKey(dateKey);
  if (!parts) return null;
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isDailySolved(map: TrialProgressMap, dateKey: string): boolean {
  const id = `daily-${dateKey}`;
  if (!Object.prototype.hasOwnProperty.call(map, id)) return false;
  const rec = map[id];
  return Boolean(
    rec && typeof rec.stars === 'number' && Number.isFinite(rec.stars) && rec.stars >= 1
  );
}

/**
 * Counts consecutive solved `daily-YYYY-MM-DD` days ending on `todayKey`
 * (or continuing through yesterday if today has not yet been solved).
 */
export function getDailyStreak(map: TrialProgressMap, todayKey = getDailyDateKey()): number {
  if (!map || typeof map !== 'object') return 0;
  if (!parseStrictDateKey(todayKey)) return 0;

  let cursor: string | null = todayKey;
  if (!isDailySolved(map, todayKey)) {
    cursor = shiftDateKey(todayKey, -1);
    if (!cursor || !isDailySolved(map, cursor)) return 0;
  }

  let streak = 0;
  while (cursor && streak < 4000 && isDailySolved(map, cursor)) {
    streak++;
    cursor = shiftDateKey(cursor, -1);
  }
  return streak;
}
