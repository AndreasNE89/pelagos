import { PUZZLES, getDailyPuzzle } from '../sim/puzzles';
import { PuzzleStatePacket, ToolId } from '../sim/types';
import { clamp } from '../sim/prng';
import {
  TrialProgressMap,
  getDailyDateKey,
  getDailyStreak,
  getSolvedCount,
  getTotalStars,
} from './puzzleStorage';

export interface PuzzleHudCallbacks {
  onSelectPuzzle: (puzzleId: string) => void;
  onRetryPuzzle: () => void;
  onNextPuzzle: () => void;
  onExitToSandbox: () => void;
  onTriggerSonar: () => void;
  onVictoryRecorded: (puzzleId: string, stars: number, ticks: number, actions: number) => void;
}

const TOOL_DISPLAY: Record<ToolId, string> = {
  observe: 'Inspect',
  stir: 'Stir',
  feed: 'Feed',
  rock: 'Reef',
  vent: 'Vent',
  jet: 'Jet',
  mutagen: 'Mutagen',
  spawn: 'Spawn',
};

/**
 * Manages the Field Trials HUD card, Field Trials Atlas modal,
 * and Par Medallion victory / retry result overlay.
 * Updates live objective counters in-place so active ticks never drop button clicks.
 */
export class PuzzleHud {
  readonly hudEl: HTMLElement;
  readonly resultBackdropEl: HTMLElement;
  readonly atlasBackdropEl: HTMLElement;

  private callbacks: PuzzleHudCallbacks;
  private progress: TrialProgressMap;

  private collapsed = false;
  private hintVisible = false;
  private atlasOpen = false;
  private resultOpen = false;
  private hiddenForInspector = false;
  private lastPacket: PuzzleStatePacket | null = null;
  private lastPuzzleId = '';
  private lastRunId = -1;
  private lastStatus: 'playing' | 'won' | 'failed' = 'playing';
  private lastTriggerEl: HTMLElement | null = null;
  private lastResultTriggerEl: HTMLElement | null = null;

  // Cached in-place HUD refs
  private indexEl: HTMLElement;
  private titleEl: HTMLElement;
  private subtitleEl: HTMLElement;
  private timerValEl: HTMLElement;
  private timerFillEl: HTMLElement;
  private actionsValEl: HTMLElement;
  private objectivesEl: HTMLElement;
  private hintBoxEl: HTMLElement;
  private sonarBtnEl: HTMLButtonElement;
  private collapseBtnEl: HTMLButtonElement;
  private hudBodyEl: HTMLElement;

  constructor(initialProgress: TrialProgressMap, callbacks: PuzzleHudCallbacks) {
    this.progress = initialProgress;
    this.callbacks = callbacks;

    // 1. Floating Field Trial HUD (top-left, yields cleanly to Specimen Inspector)
    this.hudEl = document.createElement('aside');
    this.hudEl.className = 'trial-hud hidden';
    this.hudEl.setAttribute('aria-label', 'Active field trial objectives');
    this.hudEl.innerHTML = `
      <div class="trial-hud-head">
        <div class="trial-hud-title-wrap">
          <span class="trial-step-num num" data-ref="step">1/${PUZZLES.length}</span>
          <h2 class="trial-hud-title" data-ref="title"></h2>
        </div>
        <button class="icon-btn" data-act="toggle-collapse" title="Minimize trial panel" aria-label="Minimize trial panel">−</button>
      </div>
      <div class="trial-hud-body" data-ref="body">
        <p class="trial-hud-sub" data-ref="sub"></p>
        <div class="trial-meta-row">
          <span class="trial-meta-item">Time left <strong class="num" data-ref="timer">30.0s</strong></span>
          <span class="trial-meta-item">Actions <strong class="num" data-ref="actions">0 (par 1)</strong></span>
        </div>
        <div class="trial-timer-track"><div class="trial-timer-fill" data-ref="timer-fill"></div></div>
        <div class="trial-objectives" data-ref="objectives"></div>
        <div class="trial-hint hidden" data-ref="hint"></div>
        <div class="trial-hud-actions">
          <button class="mini-btn" data-act="hint">Hint</button>
          <button class="mini-btn" data-act="retry" title="Restart trial (R)">Retry</button>
          <button class="mini-btn" data-act="atlas">All trials</button>
          <button class="mini-btn primary hidden" data-act="sonar" title="Emit active sonar ping (E)">Ping sonar</button>
        </div>
      </div>
    `;

    this.indexEl = this.hudEl.querySelector('[data-ref="step"]')!;
    this.titleEl = this.hudEl.querySelector('[data-ref="title"]')!;
    this.subtitleEl = this.hudEl.querySelector('[data-ref="sub"]')!;
    this.timerValEl = this.hudEl.querySelector('[data-ref="timer"]')!;
    this.timerFillEl = this.hudEl.querySelector('[data-ref="timer-fill"]')!;
    this.actionsValEl = this.hudEl.querySelector('[data-ref="actions"]')!;
    this.objectivesEl = this.hudEl.querySelector('[data-ref="objectives"]')!;
    this.hintBoxEl = this.hudEl.querySelector('[data-ref="hint"]')!;
    this.sonarBtnEl = this.hudEl.querySelector('[data-act="sonar"]')!;
    this.collapseBtnEl = this.hudEl.querySelector('[data-act="toggle-collapse"]')!;
    this.hudBodyEl = this.hudEl.querySelector('[data-ref="body"]')!;

    this.collapseBtnEl.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.hudBodyEl.classList.toggle('hidden', this.collapsed);
      this.collapseBtnEl.textContent = this.collapsed ? '+' : '−';
      this.collapseBtnEl.setAttribute(
        'aria-label',
        this.collapsed ? 'Expand trial panel' : 'Minimize trial panel'
      );
    });
    this.hudEl.querySelector('[data-act="hint"]')!.addEventListener('click', () => {
      this.hintVisible = !this.hintVisible;
      this.hintBoxEl.classList.toggle('hidden', !this.hintVisible);
    });
    this.hudEl.querySelector('[data-act="retry"]')!.addEventListener('click', () => {
      this.callbacks.onRetryPuzzle();
    });
    this.hudEl.querySelector('[data-act="atlas"]')!.addEventListener('click', (e) => {
      this.openAtlas(e.currentTarget as HTMLElement);
    });
    this.sonarBtnEl.addEventListener('click', () => {
      this.callbacks.onTriggerSonar();
    });

    // 2. Victory / Retry Overlay Modal
    this.resultBackdropEl = document.createElement('div');
    this.resultBackdropEl.className = 'trial-modal-backdrop hidden';
    this.resultBackdropEl.tabIndex = -1;
    this.resultBackdropEl.setAttribute('role', 'dialog');
    this.resultBackdropEl.setAttribute('aria-modal', 'true');
    this.resultBackdropEl.setAttribute('aria-label', 'Field trial result');
    this.resultBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.resultBackdropEl) this.closeResult();
    });
    this.resultBackdropEl.addEventListener('keydown', (e) => {
      if (!this.resultOpen) return;
      this.trapDialogTab(this.resultBackdropEl, e);
    });

    // 3. Field Trials Atlas Modal (campaign map)
    this.atlasBackdropEl = document.createElement('div');
    this.atlasBackdropEl.className = 'trial-modal-backdrop hidden';
    this.atlasBackdropEl.tabIndex = -1;
    this.atlasBackdropEl.setAttribute('role', 'dialog');
    this.atlasBackdropEl.setAttribute('aria-modal', 'true');
    this.atlasBackdropEl.setAttribute('aria-label', 'Pelagos field trials atlas');
    this.atlasBackdropEl.addEventListener('click', (e) => {
      if (e.target === this.atlasBackdropEl) this.closeAtlas();
    });
    this.atlasBackdropEl.addEventListener('keydown', (e) => {
      if (!this.atlasOpen) return;
      this.trapDialogTab(this.atlasBackdropEl, e);
    });
  }

  setProgress(map: TrialProgressMap): void {
    this.progress = map;
    if (this.atlasOpen) {
      this.renderAtlas();
    }
  }

  setInspectorOpen(open: boolean): void {
    this.hiddenForInspector = open;
    this.syncHudVisibility();
  }

  isAnyModalOpen(): boolean {
    return this.atlasOpen || this.resultOpen;
  }

  closeModals(): boolean {
    if (this.atlasOpen) {
      this.closeAtlas();
      return true;
    }
    if (this.resultOpen) {
      this.closeResult();
      return true;
    }
    return false;
  }

  openAtlas(triggerEl?: HTMLElement): void {
    const activeEl = document.activeElement as HTMLElement | null;
    const fallback =
      triggerEl ??
      (activeEl &&
      !this.atlasBackdropEl.contains(activeEl) &&
      !this.resultBackdropEl.contains(activeEl)
        ? activeEl
        : this.lastResultTriggerEl);
    this.closeResult(false);
    this.lastTriggerEl = fallback && fallback.isConnected ? fallback : null;
    this.atlasOpen = true;
    this.renderAtlas();
    this.atlasBackdropEl.classList.remove('hidden');
    this.atlasBackdropEl.querySelector<HTMLButtonElement>('[data-act="close-atlas"]')?.focus();
  }

  closeAtlas(): void {
    if (!this.atlasOpen) return;
    this.atlasOpen = false;
    this.atlasBackdropEl.classList.add('hidden');
    const trigger = this.lastTriggerEl;
    this.lastTriggerEl = null;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
  }

  closeResult(restoreFocus = true): void {
    if (!this.resultOpen) return;
    this.resultOpen = false;
    this.resultBackdropEl.classList.add('hidden');
    const trigger = this.lastResultTriggerEl;
    this.lastResultTriggerEl = null;
    if (restoreFocus && trigger && trigger.isConnected) {
      trigger.focus();
    }
  }

  private trapDialogTab(container: HTMLElement, e: KeyboardEvent): void {
    if (e.key !== 'Tab') return;
    const selector =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
      (el) =>
        !el.classList.contains('hidden') &&
        el.getClientRects().length > 0 &&
        window.getComputedStyle(el).visibility !== 'hidden'
    );
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!active || !focusables.includes(active) || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (!active || !focusables.includes(active) || active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  resetForNewTrial(expectedRunId?: number): void {
    this.hintVisible = false;
    this.hintBoxEl.classList.add('hidden');
    this.collapsed = false;
    this.hudBodyEl.classList.remove('hidden');
    this.collapseBtnEl.textContent = '−';
    if (expectedRunId !== undefined) {
      this.lastRunId = expectedRunId;
    }
    this.lastStatus = 'playing';
    this.closeResult();
  }

  private syncHudVisibility(): void {
    const visible = this.lastPacket !== null && !this.hiddenForInspector;
    this.hudEl.classList.toggle('hidden', !visible);
  }

  update(packet: PuzzleStatePacket | null): void {
    this.lastPacket = packet;
    if (!packet) {
      this.lastPuzzleId = '';
      this.lastRunId = -1;
      this.lastStatus = 'playing';
      this.syncHudVisibility();
      this.closeResult();
      return;
    }

    if (packet.puzzleId !== this.lastPuzzleId || packet.runId !== this.lastRunId) {
      this.lastPuzzleId = packet.puzzleId;
      this.lastRunId = packet.runId;
      this.lastStatus = 'playing';
      this.hintVisible = false;
      this.hintBoxEl.classList.add('hidden');
      this.closeResult();
    } else if (packet.status === 'playing' && this.resultOpen) {
      this.closeResult();
    }

    this.syncHudVisibility();

    this.indexEl.textContent = packet.isDaily
      ? 'Daily'
      : `${packet.index + 1}/${packet.totalPuzzles}`;
    this.titleEl.textContent = packet.title;
    this.subtitleEl.textContent = packet.subtitle;
    this.hintBoxEl.textContent = packet.hint;

    const remTicks = Math.max(0, packet.timeLimitTicks - packet.tick);
    const remSec = (remTicks / 30).toFixed(1);
    const remFrac = clamp(remTicks / Math.max(1, packet.timeLimitTicks), 0, 1);
    this.timerValEl.textContent =
      packet.status === 'won'
        ? 'Solved'
        : packet.status === 'failed'
          ? 'Failed'
          : `${remSec}s`;
    this.timerFillEl.style.width = `${Math.round(remFrac * 100)}%`;
    this.timerFillEl.className =
      'trial-timer-fill' +
      (packet.status === 'won'
        ? ' done'
        : packet.status === 'failed' || remFrac < 0.14
          ? ' danger'
          : remFrac < 0.3
            ? ' warn'
            : '');

    this.actionsValEl.textContent = `${packet.actionsUsed} (par ${packet.parActions})`;
    this.sonarBtnEl.classList.toggle('hidden', !packet.allowSonar);

    // Keyed in-place objective row updates
    const rows = this.objectivesEl.querySelectorAll<HTMLElement>('.trial-obj-row');
    if (rows.length === packet.objectives.length) {
      for (let i = 0; i < packet.objectives.length; i++) {
        const obj = packet.objectives[i];
        const row = rows[i];
        row.classList.toggle('done', obj.satisfied);
        const dot = row.querySelector<HTMLElement>('.trial-obj-dot');
        const lbl = row.querySelector<HTMLElement>('.trial-obj-label');
        const val = row.querySelector<HTMLElement>('.trial-obj-val');
        const bar = row.querySelector<HTMLElement>('.trial-obj-fill');
        if (dot) dot.textContent = obj.satisfied ? '✓' : '';
        if (lbl && lbl.textContent !== obj.label) lbl.textContent = obj.label;
        if (val) val.textContent = obj.progressLabel;
        if (bar) bar.style.width = `${Math.round(clamp(obj.progress, 0, 1) * 100)}%`;
      }
    } else {
      this.objectivesEl.innerHTML = packet.objectives
        .map((obj) => {
          const pct = Math.round(clamp(obj.progress, 0, 1) * 100);
          return `
            <div class="trial-obj-row ${obj.satisfied ? 'done' : ''}">
              <div class="trial-obj-top">
                <span class="trial-obj-dot">${obj.satisfied ? '✓' : ''}</span>
                <span class="trial-obj-label">${escapeHtml(obj.label)}</span>
                <span class="trial-obj-val num">${escapeHtml(obj.progressLabel)}</span>
              </div>
              <div class="trial-obj-track">
                <div class="trial-obj-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Detect clean transition from playing -> won / failed to surface result dialog once
    if (this.lastStatus === 'playing' && packet.status !== 'playing') {
      this.lastStatus = packet.status;
      if (packet.status === 'won') {
        this.callbacks.onVictoryRecorded(
          packet.puzzleId,
          packet.starsEarned,
          packet.tick,
          packet.actionsUsed
        );
      }
      this.openResultModal(packet);
    } else if (packet.status === 'playing') {
      this.lastStatus = 'playing';
    }
  }

  private openResultModal(packet: PuzzleStatePacket): void {
    this.closeAtlas();
    const activeEl = document.activeElement as HTMLElement | null;
    this.lastResultTriggerEl =
      activeEl && !this.resultBackdropEl.contains(activeEl) ? activeEl : null;
    this.resultOpen = true;
    const isWin = packet.status === 'won';
    const elapsedSec = (packet.tick / 30).toFixed(1);
    const parSec = (packet.parTicks / 30).toFixed(1);
    const hasNext = packet.index + 1 < packet.totalPuzzles;

    if (isWin) {
      const medallions = [1, 2, 3]
        .map((n) => `<span class="par-medal ${packet.starsEarned >= n ? 'earned' : ''}" aria-hidden="true">◆</span>`)
        .join('');
      const timeMet = packet.tick <= packet.parTicks;
      const actMet = packet.actionsUsed <= packet.parActions;
      const resultSub = packet.isDaily
        ? `Daily Trial · ${escapeHtml(packet.dateKey ?? getDailyDateKey())}`
        : `Field Trial ${packet.index + 1} of ${packet.totalPuzzles}`;
      const primaryBtn = packet.isDaily
        ? `<button class="action-btn primary" data-act="open-atlas">Browse atlas</button>`
        : hasNext
          ? `<button class="action-btn primary" data-act="next-trial">Next trial</button>`
          : `<button class="action-btn primary" data-act="open-atlas">View completed atlas</button>`;

      this.resultBackdropEl.innerHTML = `
        <div class="trial-result-card win">
          <div class="tr-head">
            <div>
              <h2 class="tr-title">${escapeHtml(packet.title)} complete</h2>
              <p class="tr-sub">${resultSub}</p>
            </div>
            <div class="par-medals" aria-label="${packet.starsEarned} of 3 par medallions earned">${medallions}</div>
          </div>
          <div class="tr-stats">
            <div class="tr-stat ${timeMet ? 'met' : ''}">
              <span class="muted">Elapsed time</span>
              <strong class="num">${elapsedSec}s</strong>
              <span class="tr-par">Par ≤ ${parSec}s</span>
            </div>
            <div class="tr-stat ${actMet ? 'met' : ''}">
              <span class="muted">Interventions</span>
              <strong class="num">${packet.actionsUsed}</strong>
              <span class="tr-par">Par ≤ ${packet.parActions}</span>
            </div>
          </div>
          <div class="tr-actions">
            ${primaryBtn}
            <button class="action-btn" data-act="replay-trial">${packet.starsEarned < 3 ? 'Replay for 3◆' : 'Replay'}</button>
            <button class="action-btn" data-act="keep-observing">Keep observing</button>
          </div>
        </div>
      `;
    } else {
      this.resultBackdropEl.innerHTML = `
        <div class="trial-result-card fail">
          <div class="tr-head">
            <div>
              <h2 class="tr-title">${escapeHtml(packet.title)} incomplete</h2>
              <p class="tr-sub">${escapeHtml(packet.failReason ?? 'Trial objectives did not lock in before time expired.')}</p>
            </div>
          </div>
          <p class="tr-hint-box">${escapeHtml(packet.hint)}</p>
          <div class="tr-actions">
            <button class="action-btn primary" data-act="replay-trial">Retry trial</button>
            <button class="action-btn" data-act="open-atlas">All trials</button>
            <button class="action-btn" data-act="keep-observing">Inspect tank</button>
          </div>
        </div>
      `;
    }

    this.resultBackdropEl.querySelector('[data-act="next-trial"]')?.addEventListener('click', () => {
      this.closeResult();
      this.callbacks.onNextPuzzle();
    });
    this.resultBackdropEl.querySelector('[data-act="replay-trial"]')?.addEventListener('click', () => {
      this.closeResult();
      this.callbacks.onRetryPuzzle();
    });
    this.resultBackdropEl.querySelector('[data-act="keep-observing"]')?.addEventListener('click', () => {
      this.closeResult();
    });
    this.resultBackdropEl.querySelector('[data-act="open-atlas"]')?.addEventListener('click', () => {
      const trigger =
        this.lastResultTriggerEl && this.lastResultTriggerEl.isConnected
          ? this.lastResultTriggerEl
          : undefined;
      this.closeResult(false);
      this.openAtlas(trigger);
    });

    this.resultBackdropEl.classList.remove('hidden');
    this.resultBackdropEl.querySelector<HTMLButtonElement>('.action-btn.primary')?.focus();
  }

  private renderAtlas(): void {
    const ids = PUZZLES.map((p) => p.id);
    const solved = getSolvedCount(this.progress, ids);
    const stars = getTotalStars(this.progress, ids);
    const maxStars = PUZZLES.length * 3;
    const activeId = this.lastPacket?.puzzleId ?? null;

    const todayKey = getDailyDateKey();
    const daily = getDailyPuzzle(todayKey);
    const dailyRec = Object.prototype.hasOwnProperty.call(this.progress, daily.id)
      ? this.progress[daily.id]
      : undefined;
    const dailyEarned = dailyRec?.stars ?? 0;
    const dailyMedals = [1, 2, 3]
      .map((n) => `<span class="par-medal sm ${dailyEarned >= n ? 'earned' : ''}">◆</span>`)
      .join('');
    const dailyTools = daily.allowedTools
      .filter((t) => t !== 'observe')
      .map((t) => TOOL_DISPLAY[t]);
    if (daily.allowSonar) dailyTools.push('Sonar');
    const dailyBestText = dailyRec
      ? `Best ${(dailyRec.bestTicks / 30).toFixed(1)}s · ${dailyRec.bestActions} act`
      : `Par ${(daily.parTicks / 30).toFixed(0)}s · ${daily.parActions} act`;
    const streak = getDailyStreak(this.progress, todayKey);
    const streakHtml =
      streak >= 1 ? `<span class="daily-streak-pill num">${streak}-day streak</span>` : '';

    const dailyCard = `
      <button class="daily-trial-card ${activeId === daily.id ? 'active' : ''} ${dailyEarned > 0 ? 'solved' : ''}" data-puzzle-id="${escapeHtml(daily.id)}">
        <div class="daily-card-head">
          <div class="daily-card-title-group">
            <span class="daily-badge num">Daily · ${escapeHtml(todayKey)}</span>
            <span class="atlas-name">${escapeHtml(daily.title)}</span>
          </div>
          <div class="daily-card-meta">
            ${streakHtml}
            <span class="atlas-medals">${dailyMedals}</span>
          </div>
        </div>
        <p class="atlas-desc">${escapeHtml(daily.subtitle)}</p>
        <div class="atlas-foot">
          <span class="atlas-tools">${escapeHtml(dailyTools.join(', '))}</span>
          <span class="atlas-best num">${dailyBestText}</span>
        </div>
      </button>
    `;

    const cards = PUZZLES.map((p, idx) => {
      const rec = this.progress[p.id];
      const earned = rec?.stars ?? 0;
      const medals = [1, 2, 3]
        .map((n) => `<span class="par-medal sm ${earned >= n ? 'earned' : ''}">◆</span>`)
        .join('');
      const tools = p.allowedTools
        .filter((t) => t !== 'observe')
        .map((t) => TOOL_DISPLAY[t]);
      if (p.allowSonar) tools.push('Sonar');

      const bestText = rec
        ? `Best ${(rec.bestTicks / 30).toFixed(1)}s · ${rec.bestActions} act`
        : `Par ${(p.parTicks / 30).toFixed(0)}s · ${p.parActions} act`;

      return `
        <button class="atlas-card ${activeId === p.id ? 'active' : ''} ${earned > 0 ? 'solved' : ''}" data-puzzle-id="${escapeHtml(p.id)}">
          <div class="atlas-card-head">
            <span class="atlas-num num">${idx + 1}</span>
            <span class="atlas-name">${escapeHtml(p.title)}</span>
            <span class="atlas-medals">${medals}</span>
          </div>
          <p class="atlas-desc">${escapeHtml(p.subtitle)}</p>
          <div class="atlas-foot">
            <span class="atlas-tools">${escapeHtml(tools.join(', '))}</span>
            <span class="atlas-best num">${bestText}</span>
          </div>
        </button>
      `;
    }).join('');

    this.atlasBackdropEl.innerHTML = `
      <div class="trial-atlas-card">
        <div class="gl-header">
          <div>
            <h2 class="gl-title">Field trials</h2>
            <p class="gl-sub">${solved} of ${PUZZLES.length} solved &nbsp; ${stars} / ${maxStars} par medallions</p>
          </div>
          <div class="atlas-header-actions">
            <button class="subtle-btn" data-act="atlas-sandbox">Open sandbox</button>
            <button class="icon-btn" data-act="close-atlas" aria-label="Close field trials">×</button>
          </div>
        </div>
        <div class="atlas-body">
          ${dailyCard}
          <div class="atlas-grid">${cards}</div>
        </div>
      </div>
    `;

    this.atlasBackdropEl.querySelector('[data-act="close-atlas"]')?.addEventListener('click', () => {
      this.closeAtlas();
    });
    this.atlasBackdropEl.querySelector('[data-act="atlas-sandbox"]')?.addEventListener('click', () => {
      this.closeAtlas();
      this.callbacks.onExitToSandbox();
    });
    this.atlasBackdropEl.querySelectorAll<HTMLButtonElement>('[data-puzzle-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.puzzleId;
        if (id) {
          this.closeAtlas();
          this.callbacks.onSelectPuzzle(id);
        }
      });
    });
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
