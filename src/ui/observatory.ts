import {
  Clade,
  Genome,
  SavedSpecimen,
  SimPerfStats,
  WorldConfig,
} from '../sim/types';
import { ObservatoryPacket } from '../sim/framePacker';
import { SCENARIOS } from '../sim/scenarios';
import { crossoverGenome, decodeDNA, getBodyPlanKind, mutateGenome } from '../sim/genome';
import { renderSpecimenPortrait } from '../render/portrait';
import { HydrophoneSpectrogram } from './spectrogram';
import { RenderFramePacket } from '../sim/framePacker';
import { PRNG, clamp } from '../sim/prng';

export type ObservatoryTab = 'cladogram' | 'telemetry' | 'jar' | 'lab';
export type CladeFilter = 'all' | 'living' | 'fossils';

export interface ObservatoryCallbacks {
  onClose: () => void;
  onHighlightSpecies: (speciesId: number | null) => void;
  onFocusCreature: (creatureId: number) => void;
  onFocusSpeciesMember: (speciesId: number) => void;
  onReviveClade: (cladeId: number) => void;
  onCollectClade: (clade: Clade) => void;
  onSculptClade: (clade: Clade) => void;
  onOpenSculptor: () => void;
  onExportWorld: () => void;
  onImportWorldFile: (file: File) => void;
  onCapturePlate: () => void;
  onExportCladogramSvg: () => void;
  onExportTelemetryCsv: () => void;
  onSelectScenario: (scenarioId: string) => void;
  onSpawnSpecimen: (specimen: SavedSpecimen) => void;
  onDeleteSpecimen: (id: string) => void;
  onImportDNA: (dnaCode: string) => { ok: boolean; error?: string };
  onSpliceRelease: (genome: Genome, label: string) => void;
  onConfigPatch: (patch: Partial<WorldConfig>) => void;
  onRestoreEpoch: (epochIndex: number) => void;
  onSonarPing: () => void;
  onExportWav: () => void;
}

/**
 * Collapsible Evolutionary Observatory Drawer.
 * Houses the live Phylogenetic Cladogram & Fossil Museum, Trophic/Trait Telemetry,
 * Engine Performance HUD, Biosphere Time Machine, Live Food-Web & Mutualism readout,
 * Specimen Jar + Genetic Splicer, Evolutionary Lab Challenges, and Field Notes.
 */
export class ObservatoryDrawer {
  readonly root: HTMLElement;
  private activeTab: ObservatoryTab = 'cladogram';
  private bodyEl: HTMLElement;
  private tabButtons: Map<ObservatoryTab, HTMLButtonElement> = new Map();
  private callbacks: ObservatoryCallbacks;

  private isOpen = false;
  private inTrialMode = false;
  private highlightedSpeciesId: number | null = null;
  private selectedCladeId: number | null = null;
  private cladeFilter: CladeFilter = 'all';
  private showExtinctEphemeral = false;
  private spliceParentA: string | null = null;
  private spliceParentB: string | null = null;
  private lastRenderTick = -1;
  private lastRenderedObsRef: ObservatoryPacket | null = null;
  private jarDirty = true;
  private cladogramBuilt = false;
  private cladeRowMap: Map<number, SVGGElement> = new Map();
  private lastMonographKey = '';
  private labBuilt = false;
  private lastLabScenarioId = '';
  private telemetryBuilt = false;
  private spectrogram: HydrophoneSpectrogram | null = null;
  private spectrogramModeEl: HTMLElement | null = null;
  private pointerDownInBody = false;
  private scrubbedEpochIndex: number | null = null;
  private lastObsRef: ObservatoryPacket | null = null;
  private lastPerfRef: SimPerfStats = { fps: 60, simMsPerTick: 0.6, mode: 'worker', pendingFrames: 0 };
  private lastJarRef: readonly SavedSpecimen[] = [];

  constructor(callbacks: ObservatoryCallbacks) {
    this.callbacks = callbacks;
    this.root = document.createElement('section');
    this.root.className = 'observatory-drawer hidden';
    this.root.setAttribute('aria-label', 'Evolutionary observatory');

    this.root.innerHTML = `
      <div class="obs-header">
        <div class="obs-tabs" role="tablist">
          <button class="obs-tab active" data-tab="cladogram" role="tab">Cladogram</button>
          <button class="obs-tab" data-tab="telemetry" role="tab">Telemetry</button>
          <button class="obs-tab" data-tab="jar" role="tab">Specimens</button>
          <button class="obs-tab" data-tab="lab" role="tab">Laboratory</button>
        </div>
        <button class="icon-btn" data-act="close" title="Close observatory" aria-label="Close observatory">×</button>
      </div>
      <div class="obs-body"></div>
    `;

    this.bodyEl = this.root.querySelector('.obs-body')!;
    this.bodyEl.addEventListener('pointerdown', () => {
      this.pointerDownInBody = true;
    });
    window.addEventListener('pointerup', () => {
      this.pointerDownInBody = false;
    });
    this.root.querySelector('[data-act="close"]')!.addEventListener('click', () => {
      this.setOpen(false);
      this.callbacks.onClose();
    });

    this.root.querySelectorAll<HTMLButtonElement>('.obs-tab').forEach((btn) => {
      const tab = btn.dataset.tab as ObservatoryTab;
      this.tabButtons.set(tab, btn);
      btn.addEventListener('click', () => {
        this.setTab(tab);
        if (this.lastObsRef) {
          this.renderActiveTab(this.lastObsRef, this.lastPerfRef, this.lastJarRef, true);
        }
      });
    });
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) {
      this.lastRenderTick = -1;
      this.lastRenderedObsRef = null;
      this.jarDirty = true;
    }
  }

  getOpen(): boolean {
    return this.isOpen;
  }

  setTrialMode(inTrial: boolean): void {
    if (this.inTrialMode === inTrial) return;
    this.inTrialMode = inTrial;
    this.jarDirty = true;
    this.labBuilt = false;
    this.lastMonographKey = '';
    this.lastRenderedObsRef = null;
    if (this.isOpen && this.lastObsRef) {
      this.renderActiveTab(this.lastObsRef, this.lastPerfRef, this.lastJarRef, true);
    }
  }

  setTab(tab: ObservatoryTab): void {
    this.activeTab = tab;
    this.tabButtons.forEach((btn, key) => {
      btn.classList.toggle('active', key === tab);
    });
    this.bodyEl.scrollTop = 0;
    this.lastRenderTick = -1;
    this.lastRenderedObsRef = null;
    this.jarDirty = true;
    this.cladogramBuilt = false;
    this.cladeRowMap.clear();
    this.lastMonographKey = '';
    this.labBuilt = false;
    this.telemetryBuilt = false;
    this.scrubbedEpochIndex = null;
  }

  updateSpectrogram(
    frame: RenderFramePacket,
    sampleFft: ((out: Uint8Array<ArrayBuffer>) => boolean) | null,
    sampleRate: number
  ): void {
    if (!this.isOpen || this.activeTab !== 'telemetry' || !this.spectrogram) return;
    const mode = this.spectrogram.pushFrame(frame, sampleFft, sampleRate);
    if (this.spectrogramModeEl) {
      const next = mode === 'fft' ? 'Live FFT' : frame.dslChorusActive ? 'Dusk chorus' : 'Acoustic model';
      if (this.spectrogramModeEl.textContent !== next) {
        this.spectrogramModeEl.textContent = next;
      }
    }
  }

  markJarDirty(): void {
    this.jarDirty = true;
  }

  markLabDirty(): void {
    this.labBuilt = false;
    this.lastRenderedObsRef = null;
    this.scrubbedEpochIndex = null;
  }

  update(
    obs: ObservatoryPacket,
    perf: SimPerfStats,
    jar: readonly SavedSpecimen[],
    force = false
  ): void {
    this.lastObsRef = obs;
    this.lastPerfRef = perf;
    this.lastJarRef = jar;
    if (!this.isOpen) return;
    this.renderActiveTab(obs, perf, jar, force);
  }

  private renderActiveTab(
    obs: ObservatoryPacket,
    perf: SimPerfStats,
    jar: readonly SavedSpecimen[] | null,
    force: boolean
  ): void {
    const isFreshObs = obs !== this.lastRenderedObsRef;
    if (this.activeTab === 'cladogram') {
      if (
        force ||
        !this.cladogramBuilt ||
        (!this.pointerDownInBody && (isFreshObs || Math.abs(obs.tick - this.lastRenderTick) >= 20 || this.lastRenderTick < 0))
      ) {
        this.renderCladogram(obs);
        this.lastRenderTick = obs.tick;
        this.lastRenderedObsRef = obs;
      }
    } else if (this.activeTab === 'telemetry') {
      if (
        force ||
        !this.telemetryBuilt ||
        isFreshObs ||
        Math.abs(obs.tick - this.lastRenderTick) >= 20 ||
        this.lastRenderTick < 0
      ) {
        this.renderTelemetry(obs, perf);
        this.lastRenderTick = obs.tick;
        this.lastRenderedObsRef = obs;
      } else {
        // Keep live FPS / Worker performance strip fresh even while paused or between telemetry samples
        this.updatePerfStripOnly(perf);
      }
    } else if (this.activeTab === 'jar') {
      if (jar && (force || this.jarDirty)) {
        this.renderJar(jar);
        this.jarDirty = false;
      }
    } else if (this.activeTab === 'lab') {
      if (force || !this.labBuilt || obs.scenarioId !== this.lastLabScenarioId) {
        this.renderLab(obs);
        this.labBuilt = true;
        this.lastLabScenarioId = obs.scenarioId;
        this.lastRenderTick = obs.tick;
        this.lastRenderedObsRef = obs;
      } else if (isFreshObs || Math.abs(obs.tick - this.lastRenderTick) >= 20) {
        this.updateChallengesOnly(obs);
        this.updateFieldNotesOnly(obs);
        this.lastRenderTick = obs.tick;
        this.lastRenderedObsRef = obs;
      }
    }
  }

  /** Persistent-shell interactive phylogenetic tree SVG + Fossil Monograph Card (zero live DOM thrashing). */
  private renderCladogram(obs: ObservatoryPacket): void {
    const allClades = obs.clades;
    const cladeMap = new Map<number, Clade>();
    const living: Clade[] = [];
    const fossils: Clade[] = [];
    for (let i = 0; i < allClades.length; i++) {
      const c = allClades[i];
      cladeMap.set(c.id, c);
      if (c.livingCount > 0) living.push(c);
      else if (c.extinctTick !== null && (c.peakPopulation >= 3 || c.parentId === null)) {
        fossils.push(c);
      }
    }
    living.sort((a, b) => b.livingCount - a.livingCount);
    fossils.sort((a, b) => b.peakPopulation - a.peakPopulation || (b.extinctTick ?? 0) - (a.extinctTick ?? 0));

    if (this.selectedCladeId !== null && !cladeMap.has(this.selectedCladeId)) {
      this.selectedCladeId = null;
    }

    if (!this.cladogramBuilt) {
      this.bodyEl.innerHTML = `
        <div class="obs-summary-strip">
          <div><span class="muted">Living</span> <strong class="num" data-cl="living">0</strong></div>
          <div><span class="muted">Fossils</span> <strong class="num" data-cl="fossils">0</strong></div>
          <div><span class="muted">Generation</span> <strong class="num" data-cl="gen">1</strong></div>
        </div>
        <div class="cladogram-toolbar">
          <div class="clade-filters" role="group" aria-label="Filter clades">
            <button class="mini-btn" data-cfilter="all">All</button>
            <button class="mini-btn" data-cfilter="living">Living</button>
            <button class="mini-btn" data-cfilter="fossils">Fossils (0)</button>
          </div>
          <div class="cladogram-toolbar-right">
            <button class="mini-btn hidden" data-act="toggle-eph"></button>
            <button class="mini-btn" data-act="export-cladogram-svg" title="Download standalone SVG phylogenetic monograph">Export SVG</button>
          </div>
        </div>
        <div class="cladogram-wrap" data-cl="wrap">
          <div class="empty-jar hidden" data-cl="empty"></div>
          <svg viewBox="0 0 374 150" width="374" height="150" class="cladogram-svg" data-cl="svg">
            <g data-layer="lines"></g>
            <g data-layer="nodes"></g>
          </svg>
        </div>
        <div data-cl="monograph"></div>
        <p class="obs-caption" data-cl="hint">Click any living or extinct clade to inspect its founder monograph, highlight members, or revive fossil DNA.</p>
      `;

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-cfilter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.cladeFilter = btn.dataset.cfilter as CladeFilter;
          if (this.lastObsRef) this.renderCladogram(this.lastObsRef);
        });
      });

      this.bodyEl.querySelector('[data-act="toggle-eph"]')?.addEventListener('click', () => {
        this.showExtinctEphemeral = !this.showExtinctEphemeral;
        if (this.lastObsRef) this.renderCladogram(this.lastObsRef);
      });

      this.bodyEl.querySelector('[data-act="export-cladogram-svg"]')?.addEventListener('click', () => {
        this.callbacks.onExportCladogramSvg();
      });

      this.bodyEl.querySelector<HTMLElement>('[data-cl="wrap"]')?.addEventListener('click', (e) => {
        const row = (e.target as Element).closest<SVGGElement>('.clade-row');
        if (!row || !this.lastObsRef) return;
        const curObs = this.lastObsRef;
        const spId = Number(row.dataset.species);
        const clade = curObs.clades.find((c) => c.id === spId);
        if (this.selectedCladeId === spId) {
          this.selectedCladeId = null;
          this.highlightedSpeciesId = null;
        } else {
          this.selectedCladeId = spId;
          this.highlightedSpeciesId = clade && clade.livingCount > 0 ? spId : null;
        }
        this.callbacks.onHighlightSpecies(this.highlightedSpeciesId);
        this.lastMonographKey = '';
        this.renderCladogram(curObs);
      });

      this.bodyEl.querySelector<HTMLElement>('[data-cl="monograph"]')?.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
        if (!btn || !this.lastObsRef) return;
        const curObs = this.lastObsRef;
        const selected =
          this.selectedCladeId !== null
            ? curObs.clades.find((c) => c.id === this.selectedCladeId) ?? null
            : null;
        const act = btn.dataset.act;
        if (act === 'clade-locate' && selected && selected.livingCount > 0) {
          this.callbacks.onFocusSpeciesMember(selected.id);
        } else if (act === 'clade-revive' && selected && !this.inTrialMode) {
          this.callbacks.onReviveClade(selected.id);
          this.lastMonographKey = '';
        } else if (act === 'clade-collect' && selected) {
          this.callbacks.onCollectClade(selected);
        } else if (act === 'clade-sculpt' && selected && !this.inTrialMode) {
          this.callbacks.onSculptClade(selected);
        } else if (act === 'clade-clear') {
          this.selectedCladeId = null;
          this.highlightedSpeciesId = null;
          this.callbacks.onHighlightSpecies(null);
          this.lastMonographKey = '';
          this.renderCladogram(curObs);
        }
      });

      this.cladogramBuilt = true;
      this.lastMonographKey = '';
    }

    const keepIds = new Set<number>();
    if (this.cladeFilter === 'living') {
      for (const c of living) keepIds.add(c.id);
    } else if (this.cladeFilter === 'fossils') {
      for (const c of fossils) keepIds.add(c.id);
    } else {
      for (const c of allClades) {
        if (this.showExtinctEphemeral || c.livingCount > 0 || c.peakPopulation >= 3 || c.parentId === null) {
          keepIds.add(c.id);
          let pid = c.parentId;
          while (pid !== null && !keepIds.has(pid)) {
            keepIds.add(pid);
            pid = cladeMap.get(pid)?.parentId ?? null;
          }
        }
      }
    }
    const clades = allClades.filter((c) => keepIds.has(c.id));
    const hiddenCount = this.cladeFilter === 'all' ? allClades.length - clades.length : 0;

    const elLiv = this.bodyEl.querySelector('[data-cl="living"]');
    const elFos = this.bodyEl.querySelector('[data-cl="fossils"]');
    const elGen = this.bodyEl.querySelector('[data-cl="gen"]');
    if (elLiv) elLiv.textContent = `${living.length}`;
    if (elFos) elFos.textContent = `${fossils.length}`;
    if (elGen) elGen.textContent = `${obs.maxGeneration}`;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-cfilter]').forEach((btn) => {
      const f = btn.dataset.cfilter as CladeFilter;
      btn.classList.toggle('primary', f === this.cladeFilter);
      if (f === 'fossils') btn.textContent = `Fossils (${fossils.length})`;
    });
    const ephBtn = this.bodyEl.querySelector<HTMLButtonElement>('[data-act="toggle-eph"]');
    if (ephBtn) {
      const showBtn = hiddenCount > 0 || (this.cladeFilter === 'all' && this.showExtinctEphemeral);
      ephBtn.classList.toggle('hidden', !showBtn);
      if (showBtn) {
        ephBtn.textContent = this.showExtinctEphemeral ? 'Hide ephemeral' : `+${hiddenCount} brief`;
      }
    }

    const childrenMap = new Map<number | null, Clade[]>();
    for (const c of clades) {
      const pid = c.parentId !== null && keepIds.has(c.parentId) ? c.parentId : null;
      const arr = childrenMap.get(pid) ?? [];
      arr.push(c);
      childrenMap.set(pid, arr);
    }
    for (const arr of childrenMap.values()) {
      arr.sort((a, b) => {
        const aLive = a.livingCount > 0 ? 1 : 0;
        const bLive = b.livingCount > 0 ? 1 : 0;
        if (aLive !== bLive) return bLive - aLive;
        return b.peakPopulation - a.peakPopulation;
      });
    }

    const ordered: Array<{ clade: Clade; depth: number; row: number }> = [];
    let rowIdx = 0;
    const visit = (parentId: number | null, depth: number) => {
      const kids = childrenMap.get(parentId);
      if (!kids) return;
      for (const k of kids) {
        ordered.push({ clade: k, depth, row: rowIdx++ });
        visit(k.id, depth + 1);
      }
    };
    visit(null, 0);

    const maxTick = Math.max(240, obs.tick);
    const svgW = 374;
    const rowH = 26;
    const svgH = Math.max(150, ordered.length * rowH + 28);
    const leftPad = 14;
    const timelineW = 198;
    const posMap = new Map<number, { x: number; y: number }>();

    for (const item of ordered) {
      const x = leftPad + (item.clade.bornTick / maxTick) * (timelineW - 22);
      const y = 20 + item.row * rowH;
      posMap.set(item.clade.id, { x, y });
    }

    const linesSvg: string[] = [];
    const svgNs = 'http://www.w3.org/2000/svg';

    const wrap = this.bodyEl.querySelector<HTMLElement>('[data-cl="wrap"]');
    const emptyEl = wrap?.querySelector<HTMLElement>('[data-cl="empty"]');
    const svgEl = wrap?.querySelector<SVGSVGElement>('[data-cl="svg"]');
    const linesLayer = svgEl?.querySelector<SVGGElement>('[data-layer="lines"]');
    const nodesLayer = svgEl?.querySelector<SVGGElement>('[data-layer="nodes"]');

    if (emptyEl && svgEl) {
      if (ordered.length === 0) {
        emptyEl.textContent =
          this.cladeFilter === 'fossils'
            ? 'No established extinct fossils yet. Fast-forward evolution to populate the fossil museum.'
            : 'No lineages match this filter.';
        emptyEl.classList.remove('hidden');
        svgEl.classList.add('hidden');
      } else {
        emptyEl.classList.add('hidden');
        svgEl.classList.remove('hidden');
        const nextViewBox = `0 0 ${svgW} ${svgH}`;
        if (svgEl.getAttribute('viewBox') !== nextViewBox) {
          svgEl.setAttribute('viewBox', nextViewBox);
          svgEl.setAttribute('height', `${svgH}`);
        }
      }
    }

    const activeRowIds = new Set<number>();

    for (const item of ordered) {
      const c = item.clade;
      activeRowIds.add(c.id);
      const pos = posMap.get(c.id)!;
      const endTick = c.extinctTick ?? obs.tick;
      const endX = leftPad + Math.max(pos.x - leftPad + 14, (endTick / maxTick) * timelineW);
      const isLiving = c.livingCount > 0;
      const isSelected = this.selectedCladeId === c.id;
      const isHi = this.highlightedSpeciesId === c.id || isSelected;
      const strokeCol = isLiving
        ? `hsl(${Math.round(c.hue)}, 72%, 66%)`
        : 'rgba(180, 192, 198, 0.36)';

      if (c.parentId !== null && posMap.has(c.parentId)) {
        const pPos = posMap.get(c.parentId)!;
        const branchX = Math.max(pPos.x, pos.x - 10);
        linesSvg.push(
          `<path d="M ${branchX.toFixed(1)} ${pPos.y.toFixed(1)} L ${branchX.toFixed(1)} ${pos.y.toFixed(
            1
          )} L ${pos.x.toFixed(1)} ${pos.y.toFixed(1)}" fill="none" stroke="${strokeCol}" stroke-width="${
            isLiving ? 1.4 : 1.0
          }" stroke-dasharray="${isLiving ? '' : '3 3'}" opacity="0.72" />`
        );
      }

      linesSvg.push(
        `<line x1="${pos.x.toFixed(1)}" y1="${pos.y.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${pos.y.toFixed(
          1
        )}" stroke="${strokeCol}" stroke-width="${isHi ? 3.2 : isLiving ? 2.2 : 1.2}" stroke-dasharray="${
          isLiving ? '' : '3 3'
        }" />`
      );

      if (nodesLayer) {
        let g = this.cladeRowMap.get(c.id);
        if (!g) {
          g = document.createElementNS(svgNs, 'g');
          g.setAttribute('class', 'clade-row');
          g.dataset.species = `${c.id}`;
          g.style.cursor = 'pointer';

          const bg = document.createElementNS(svgNs, 'rect');
          bg.setAttribute('x', '0');
          bg.setAttribute('width', `${svgW}`);
          bg.setAttribute('height', '22');
          bg.setAttribute('rx', '4');

          const startDot = document.createElementNS(svgNs, 'circle');

          const endDot = document.createElementNS(svgNs, 'circle');
          endDot.setAttribute('r', '2.4');

          const endCross = document.createElementNS(svgNs, 'path');
          endCross.setAttribute('stroke', 'rgba(223,108,92,0.72)');
          endCross.setAttribute('stroke-width', '1.2');

          const nameText = document.createElementNS(svgNs, 'text');
          nameText.setAttribute('x', `${(timelineW + 18).toFixed(1)}`);
          nameText.setAttribute('font-family', "'Iowan Old Style', Georgia, serif");
          nameText.setAttribute('font-style', 'italic');
          nameText.setAttribute('font-size', '11.5');

          const countText = document.createElementNS(svgNs, 'text');
          countText.setAttribute('x', `${svgW - 8}`);
          countText.setAttribute('text-anchor', 'end');
          countText.setAttribute('font-family', "'SF Mono', ui-monospace, monospace");
          countText.setAttribute('font-size', '10.5');

          g.append(bg, startDot, endDot, endCross, nameText, countText);
          this.cladeRowMap.set(c.id, g);
          nodesLayer.appendChild(g);
        }

        const bg = g.children[0] as SVGRectElement;
        const startDot = g.children[1] as SVGCircleElement;
        const endDot = g.children[2] as SVGCircleElement;
        const endCross = g.children[3] as SVGPathElement;
        const nameText = g.children[4] as SVGTextElement;
        const countText = g.children[5] as SVGTextElement;

        const labelColor = isHi ? '#e5a94c' : isLiving ? '#e9e5da' : 'rgba(233, 229, 218, 0.54)';
        const countColor = isLiving ? 'rgba(233, 229, 218, 0.82)' : 'rgba(229, 169, 76, 0.65)';
        const countBadge = isLiving ? `${c.livingCount}` : `†${c.peakPopulation}`;

        bg.setAttribute('y', (pos.y - 11).toFixed(1));
        bg.setAttribute('fill', isHi ? 'rgba(229, 169, 76, 0.14)' : 'transparent');

        startDot.setAttribute('cx', pos.x.toFixed(1));
        startDot.setAttribute('cy', pos.y.toFixed(1));
        startDot.setAttribute('r', isLiving ? '3.6' : '2.6');
        startDot.setAttribute('fill', strokeCol);

        if (isLiving) {
          endDot.style.display = '';
          endDot.setAttribute('cx', endX.toFixed(1));
          endDot.setAttribute('cy', pos.y.toFixed(1));
          endDot.setAttribute('fill', strokeCol);
          endCross.style.display = 'none';
        } else {
          endDot.style.display = 'none';
          endCross.style.display = '';
          endCross.setAttribute(
            'd',
            `M ${(endX - 3).toFixed(1)} ${(pos.y - 3).toFixed(1)} L ${(endX + 3).toFixed(
              1
            )} ${(pos.y + 3).toFixed(1)} M ${(endX + 3).toFixed(1)} ${(pos.y - 3).toFixed(
              1
            )} L ${(endX - 3).toFixed(1)} ${(pos.y + 3).toFixed(1)}`
          );
        }

        nameText.setAttribute('y', (pos.y + 3.5).toFixed(1));
        nameText.setAttribute('fill', labelColor);
        if (nameText.textContent !== c.name) nameText.textContent = c.name;

        countText.setAttribute('y', (pos.y + 3.5).toFixed(1));
        countText.setAttribute('fill', countColor);
        if (countText.textContent !== countBadge) countText.textContent = countBadge;
      }
    }

    if (linesLayer) {
      linesLayer.innerHTML = linesSvg.join('');
    }
    if (nodesLayer) {
      for (const [id, g] of this.cladeRowMap) {
        if (!activeRowIds.has(id)) {
          g.remove();
          this.cladeRowMap.delete(id);
        }
      }
    }

    const selectedClade = this.selectedCladeId !== null ? cladeMap.get(this.selectedCladeId) ?? null : null;
    const monoSlot = this.bodyEl.querySelector<HTMLElement>('[data-cl="monograph"]');
    const hintEl = this.bodyEl.querySelector<HTMLElement>('[data-cl="hint"]');
    if (hintEl) hintEl.classList.toggle('hidden', selectedClade !== null);

    const monoKey = selectedClade
      ? `${selectedClade.id}:${selectedClade.livingCount}:${selectedClade.peakPopulation}:${selectedClade.peakGeneration}:${selectedClade.extinctTick ?? 'L'}:${this.inTrialMode ? 1 : 0}`
      : 'none';
    if (monoSlot && monoKey !== this.lastMonographKey) {
      this.lastMonographKey = monoKey;
      monoSlot.innerHTML = selectedClade ? this.renderCladeMonographHtml(selectedClade, obs, cladeMap) : '';
      if (selectedClade) {
        const cv = monoSlot.querySelector<HTMLCanvasElement>('[data-ref="clade-portrait"]');
        if (cv) renderSpecimenPortrait(cv, selectedClade.founderGenome, 0.9);
      }
    }
  }

  private renderCladeMonographHtml(
    c: Clade,
    obs: ObservatoryPacket,
    cladeMap: Map<number, Clade>
  ): string {
    const isLiving = c.livingCount > 0;
    const plan = getBodyPlanKind(c.founderGenome.bodyPlan);
    const planLabel = plan === 'medusa' ? 'Medusa' : plan === 'pteropod' ? 'Winged ray' : 'Polychaete';
    const parent = c.parentId !== null ? cladeMap.get(c.parentId) ?? null : null;
    const spanSec = Math.max(1, Math.round(((c.extinctTick ?? obs.tick) - c.bornTick) / 30));
    const optC = Math.round(4 + c.founderGenome.preferredTemp * 44);
    const badgeClass = isLiving ? 'living' : 'fossil';
    const badgeText = isLiving
      ? `Living · ${c.livingCount} active (peak ${c.peakPopulation})`
      : `Extinct Fossil · Peak ${c.peakPopulation}`;

    const lockedAttr = this.inTrialMode ? ' disabled title="Available in Sandbox mode"' : '';

    return `
      <div class="clade-monograph">
        <div class="clade-mono-top">
          <canvas class="clade-mono-thumb" width="176" height="120" data-ref="clade-portrait"></canvas>
          <div class="clade-mono-info">
            <div class="clade-mono-head">
              <span class="clade-mono-name">${escapeHtml(c.name)}</span>
              <button class="icon-btn" data-act="clade-clear" title="Clear selection" aria-label="Clear clade selection">×</button>
            </div>
            <div class="clade-badge ${badgeClass}">${badgeText}</div>
            <div class="clade-mono-trait">${escapeHtml(c.traitNote)}</div>
            <div class="clade-mono-meta">
              ${planLabel} · ${c.trophicGuild} · ${optC} °C · Gen ${c.generation}${
                c.peakGeneration > c.generation ? `–${c.peakGeneration}` : ''
              } · ${spanSec}s${parent ? ` · from ${escapeHtml(parent.name)}` : ''}
            </div>
          </div>
        </div>
        <div class="clade-mono-actions">
          ${isLiving ? `<button class="mini-btn primary" data-act="clade-locate">Locate</button>` : ''}
          <button class="mini-btn ${!isLiving ? 'primary' : ''}" data-act="clade-revive"${lockedAttr}>${
            isLiving ? 'Spawn founder' : 'Revive fossil'
          }</button>
          <button class="mini-btn" data-act="clade-collect">Collect</button>
          <button class="mini-btn" data-act="clade-sculpt"${lockedAttr}>Sculpt</button>
        </div>
      </div>
    `;
  }

  /** Real-time telemetry charts, Engine Performance strip, Time Machine, Food-Web, and Living Records. */
  private renderTelemetry(obs: ObservatoryPacket, perf: SimPerfStats): void {
    const pts = obs.telemetry;
    const latest = pts[pts.length - 1];

    if (!this.telemetryBuilt) {
      this.bodyEl.innerHTML = `
        <div class="obs-summary-strip">
          <div><span class="muted">Organisms</span> <strong class="num" data-tel="pop">0</strong></div>
          <div><span class="muted">Shannon H′</span> <strong class="num" data-tel="shannon">0.00</strong></div>
          <div><span class="muted">Mean speed</span> <strong class="num" data-tel="speed">0</strong></div>
        </div>

        <div class="perf-strip">
          <div><span class="muted">Render</span> <strong class="num" data-perf="fps">60 FPS</strong></div>
          <div><span class="muted">Sim</span> <strong class="num" data-perf="ms">0.6 ms/tick</strong></div>
          <span class="perf-badge worker" data-perf="mode">Web Worker</span>
        </div>

        <div class="timemachine-box">
          <div class="section-head">
            <span>Biosphere time machine</span>
            <span class="section-hint num" data-tel="tm-count">1 epoch</span>
          </div>
          <input id="epoch-scrubber" name="epochIndex" type="range" min="0" max="0" step="1" value="0" data-tel="tm-range" aria-label="Scrub captured biosphere epochs" />
          <div class="tm-row">
            <div class="tm-preview" data-tel="tm-preview">Origin · tick 0</div>
            <button class="mini-btn primary" data-act="branch-epoch" disabled>Branch</button>
          </div>
        </div>

        <div class="acoustic-block">
          <div class="section-head">
            <span>Bioacoustics</span>
            <div class="inline-actions">
              <button class="mini-btn" data-act="export-wav" title="Synthesize and download lossless 8s stereo WAV hydrophone recording">Export WAV</button>
              <button class="mini-btn" data-act="sonar-ping" title="Emit active sonar ping (E)">Ping sonar</button>
            </div>
          </div>
          <div class="perf-strip">
            <div><span class="muted">Calls/m</span> <strong class="num" data-tel="ac-calls">0</strong></div>
            <div><span class="muted">Echoes/m</span> <strong class="num" data-tel="ac-echoes">0</strong></div>
            <div><span class="muted">Waves</span> <strong class="num" data-tel="ac-waves">0</strong></div>
          </div>
          <div class="spectrogram-wrap">
            <canvas class="spectrogram-canvas" width="356" height="58" data-ref="spectrogram"></canvas>
            <div class="spectrogram-meta">
              <span data-tel="spec-src">Acoustic model</span>
              <span>90 Hz – 2.2 kHz</span>
            </div>
          </div>
        </div>

        <div class="geomorph-block">
          <div class="section-head">
            <span>Biogeomorphology &amp; chemistry</span>
            <button class="mini-btn" data-act="export-telemetry-csv" title="Download telemetry time-series CSV">Export CSV</button>
          </div>
          <div class="perf-strip">
            <div><span class="muted">Reef cover</span> <strong class="num" data-tel="reef-cover">0.0%</strong></div>
            <div><span class="muted">Accreted</span> <strong class="num" data-tel="reef-accreted">+0</strong></div>
            <div><span class="muted">Eroded</span> <strong class="num" data-tel="reef-eroded">-0</strong></div>
          </div>
          <div class="perf-strip">
            <div><span class="muted">Salinity</span> <strong class="num" data-tel="sal-mean">35 PSU</strong></div>
            <div><span class="muted">Halocline Δ</span> <strong class="num" data-tel="sal-delta">0 PSU</strong></div>
          </div>
          <div class="perf-strip">
            <div><span class="muted">DSL depth</span> <strong class="num" data-tel="dsl-depth">50%</strong></div>
            <div><span class="muted">Migrators</span> <strong class="num" data-tel="dsl-count">0</strong></div>
          </div>
        </div>

        <div class="chart-block">
          <div class="chart-head stacked">
            <span class="chart-title">Trophic population dynamics</span>
            <div class="chart-legend">
              <span style="color:#58c9b9">Phototrophs <strong class="num" data-tel="photo">0</strong></span>
              <span style="color:#7fa8e8">Omnivores <strong class="num" data-tel="omni">0</strong></span>
              <span style="color:#df6c5c">Predators <strong class="num" data-tel="pred">0</strong></span>
            </div>
          </div>
          <div data-tel="chart-pop"></div>
        </div>

        <div class="chart-block">
          <div class="chart-head stacked">
            <span class="chart-title">Evolutionary trait drift (normalized)</span>
            <div class="chart-legend">
              <span style="color:#e5a94c">Body size</span>
              <span style="color:#d49ce8">Spine armor</span>
              <span style="color:#df6c5c">Thermal pref.</span>
              <span style="color:#58c9b9">Brain units</span>
            </div>
          </div>
          <div data-tel="chart-trait"></div>
        </div>

        <div class="chart-block">
          <div class="chart-head stacked">
            <span class="chart-title">Biodiversity and dissolved nutrients</span>
            <div class="chart-legend">
              <span style="color:#e5a94c">Shannon H′</span>
              <span style="color:#58c9b9">Dissolved nutrients</span>
            </div>
          </div>
          <div data-tel="chart-div"></div>
        </div>

        <div class="foodweb-block">
          <div class="section-head">
            <span>Active food-web and mutualism</span>
            <span class="section-hint">Click to locate</span>
          </div>
          <div class="foodweb-list" data-tel="foodweb"></div>
        </div>

        <div class="records-block">
          <div class="section-head">
            <span>Living world records</span>
            <span class="section-hint">Click to inspect</span>
          </div>
          <div class="records-list" data-tel="records"></div>
        </div>
      `;

      const tmRange = this.bodyEl.querySelector<HTMLInputElement>('[data-tel="tm-range"]')!;
      tmRange.addEventListener('input', () => {
        const idx = Number(tmRange.value);
        const total = this.lastObsRef?.epochs.length ?? 1;
        this.scrubbedEpochIndex = idx < total - 1 ? idx : null;
        if (this.lastObsRef) this.updateTimeMachineUI(this.lastObsRef);
      });

      this.bodyEl.querySelector('[data-act="branch-epoch"]')?.addEventListener('click', () => {
        if (this.inTrialMode || !this.lastObsRef || this.lastObsRef.epochs.length === 0) return;
        const idx = this.scrubbedEpochIndex ?? Math.max(0, this.lastObsRef.epochs.length - 1);
        this.scrubbedEpochIndex = null;
        this.callbacks.onRestoreEpoch(idx);
      });

      this.bodyEl.querySelector('[data-act="sonar-ping"]')?.addEventListener('click', () => {
        this.callbacks.onSonarPing();
      });

      this.bodyEl.querySelector('[data-act="export-wav"]')?.addEventListener('click', () => {
        this.callbacks.onExportWav();
      });

      const specCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-ref="spectrogram"]');
      this.spectrogram = specCanvas ? new HydrophoneSpectrogram(specCanvas) : null;
      this.spectrogramModeEl = this.bodyEl.querySelector<HTMLElement>('[data-tel="spec-src"]');

      this.bodyEl.querySelector('[data-act="export-telemetry-csv"]')?.addEventListener('click', () => {
        this.callbacks.onExportTelemetryCsv();
      });

      const fwContainer = this.bodyEl.querySelector<HTMLElement>('[data-tel="foodweb"]')!;
      fwContainer.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-species-id]');
        if (!btn) return;
        const spId = Number(btn.dataset.speciesId);
        if (Number.isFinite(spId)) this.callbacks.onFocusSpeciesMember(spId);
      });

      const recContainer = this.bodyEl.querySelector<HTMLElement>('[data-tel="records"]')!;
      recContainer.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-focus-id]');
        if (!btn) return;
        const id = Number(btn.dataset.focusId);
        if (Number.isFinite(id)) this.callbacks.onFocusCreature(id);
      });

      this.telemetryBuilt = true;
    }

    const setTxt = (key: string, val: string) => {
      const el = this.bodyEl.querySelector(`[data-tel="${key}"]`);
      if (el) el.textContent = val;
    };
    setTxt('pop', `${latest?.totalPop ?? 0}`);
    setTxt('shannon', (latest?.shannonDiversity ?? 0).toFixed(2));
    setTxt('speed', `${Math.round(latest?.meanSpeed ?? 0)}`);
    setTxt('photo', `${latest?.phototrophs ?? 0}`);
    setTxt('omni', `${latest?.omnivores ?? 0}`);
    setTxt('pred', `${latest?.predators ?? 0}`);
    setTxt('ac-calls', `${obs.acoustics.callsPerMin}`);
    setTxt('ac-echoes', `${obs.acoustics.echoesPerMin}`);
    setTxt('ac-waves', `${obs.acoustics.activeWaves}`);
    const reef = obs.reefStats ?? { coveragePct: 0, accretedTotal: 0, erodedTotal: 0 };
    setTxt('reef-cover', `${reef.coveragePct.toFixed(1)}%`);
    setTxt('reef-accreted', `+${reef.accretedTotal}`);
    setTxt('reef-eroded', `-${reef.erodedTotal}`);
    const ocean = obs.oceanStats ?? { meanSalinityPsu: 35, haloclineDeltaPsu: 0 };
    const salDelta = Math.round(ocean.haloclineDeltaPsu);
    setTxt('sal-mean', `${Math.round(ocean.meanSalinityPsu)} PSU`);
    setTxt('sal-delta', salDelta > 0 ? `+${salDelta} PSU` : `${salDelta} PSU`);
    const dsl = obs.dslStats ?? { meanDepthPct: 50, migratorCount: 0, chorusActive: false };
    setTxt('dsl-depth', `${dsl.meanDepthPct}%`);
    setTxt('dsl-count', dsl.chorusActive ? `${dsl.migratorCount} chorus` : `${dsl.migratorCount}`);

    this.updatePerfStripOnly(perf);
    this.updateTimeMachineUI(obs);

    const popSvg = this.buildMultiChart(
      pts,
      [
        { label: 'Phototrophs', color: '#58c9b9', get: (p) => p.phototrophs },
        { label: 'Omnivores', color: '#7fa8e8', get: (p) => p.omnivores },
        { label: 'Predators', color: '#df6c5c', get: (p) => p.predators },
      ],
      Math.max(40, ...pts.map((p) => Math.max(p.phototrophs, p.omnivores, p.predators)))
    );
    const traitSvg = this.buildMultiChart(
      pts,
      [
        { label: 'Body size', color: '#e5a94c', get: (p) => clamp((p.meanSize - 0.65) / 1.15, 0, 1) },
        { label: 'Spine armor', color: '#d49ce8', get: (p) => p.meanArmor },
        { label: 'Thermal pref.', color: '#df6c5c', get: (p) => p.meanTempPref },
        { label: 'Brain units', color: '#58c9b9', get: (p) => clamp((p.meanBrainSize - 6) / 4, 0, 1) },
      ],
      1.0
    );
    const divSvg = this.buildMultiChart(
      pts,
      [
        { label: 'Shannon H′', color: '#e5a94c', get: (p) => p.shannonDiversity },
        { label: 'Mean nutrients', color: '#58c9b9', get: (p) => p.meanNutrients * 1.4 },
      ],
      Math.max(2.2, ...pts.map((p) => Math.max(p.shannonDiversity, p.meanNutrients * 1.4)))
    );

    const chartPop = this.bodyEl.querySelector('[data-tel="chart-pop"]');
    const chartTrait = this.bodyEl.querySelector('[data-tel="chart-trait"]');
    const chartDiv = this.bodyEl.querySelector('[data-tel="chart-div"]');
    if (chartPop) chartPop.innerHTML = popSvg;
    if (chartTrait) chartTrait.innerHTML = traitSvg;
    if (chartDiv) chartDiv.innerHTML = divSvg;

    if (!this.pointerDownInBody) {
      this.updateFoodWebList(obs);
      this.updateWorldRecordsList(obs);
    }
  }

  private updatePerfStripOnly(perf: SimPerfStats): void {
    const fpsEl = this.bodyEl.querySelector('[data-perf="fps"]');
    const msEl = this.bodyEl.querySelector('[data-perf="ms"]');
    const modeEl = this.bodyEl.querySelector<HTMLElement>('[data-perf="mode"]');
    if (fpsEl) fpsEl.textContent = `${perf.fps} FPS`;
    if (msEl) msEl.textContent = `${perf.simMsPerTick.toFixed(2)} ms/tick`;
    if (modeEl) {
      modeEl.textContent = perf.mode === 'worker' ? 'Web Worker' : 'Main Thread';
      modeEl.className = `perf-badge ${perf.mode}`;
    }
  }

  private updateTimeMachineUI(obs: ObservatoryPacket): void {
    const epochs = obs.epochs;
    const countEl = this.bodyEl.querySelector('[data-tel="tm-count"]');
    const rangeEl = this.bodyEl.querySelector<HTMLInputElement>('[data-tel="tm-range"]');
    const previewEl = this.bodyEl.querySelector<HTMLElement>('[data-tel="tm-preview"]');
    const branchBtn = this.bodyEl.querySelector<HTMLButtonElement>('[data-act="branch-epoch"]');
    if (!rangeEl || !previewEl || !branchBtn) return;

    const maxIdx = Math.max(0, epochs.length - 1);
    if (this.scrubbedEpochIndex !== null && this.scrubbedEpochIndex > maxIdx) {
      this.scrubbedEpochIndex = null;
    }
    const selIdx = this.scrubbedEpochIndex ?? maxIdx;

    if (countEl) {
      countEl.textContent = `${epochs.length} epoch${epochs.length === 1 ? '' : 's'}`;
    }
    rangeEl.max = `${maxIdx}`;
    rangeEl.disabled = epochs.length <= 1;
    if (!this.pointerDownInBody) {
      rangeEl.value = `${selIdx}`;
    }

    const ep = epochs[selIdx];
    if (!ep) {
      previewEl.textContent = 'Capturing initial epoch…';
      branchBtn.disabled = true;
      return;
    }
    const isPast = selIdx < maxIdx;
    previewEl.innerHTML = `<span class="record-dot" style="background:hsl(${Math.round(
      ep.topSpeciesHue
    )}, 75%, 64%)"></span><span><strong>${escapeHtml(ep.label)}</strong> · t${ep.tick} · ${
      ep.totalPop
    } org · ${ep.speciesCount} spp</span>`;
    branchBtn.disabled = this.inTrialMode || epochs.length <= 1;
    branchBtn.title = this.inTrialMode ? 'Available in Sandbox mode' : '';
    branchBtn.textContent = isPast ? `Branch t${ep.tick}` : 'Rewind latest';
  }

  private updateFoodWebList(obs: ObservatoryPacket): void {
    const fwContainer = this.bodyEl.querySelector<HTMLElement>('[data-tel="foodweb"]');
    if (!fwContainer) return;
    const edges = obs.foodWebEdges;
    if (edges.length === 0) {
      fwContainer.innerHTML = `<div class="obs-caption">Observing cross-species predation and cleaning mutualism…</div>`;
      return;
    }
    fwContainer.innerHTML = edges
      .map((e) => {
        const isMut = e.kind === 'mutualism';
        const arrow = isMut ? '↔' : '→';
        const tag = isMut ? 'mutualism' : 'preys on';
        return `
          <button class="foodweb-row" data-species-id="${e.sourceSpeciesId}" title="Click to locate ${escapeHtml(
          e.sourceName
        )}">
            <span class="record-dot" style="background:hsl(${Math.round(e.sourceHue)}, 76%, 64%)"></span>
            <span class="fw-name">${escapeHtml(e.sourceName)}</span>
            <span class="fw-arrow ${isMut ? 'mut' : 'pred'}" title="${tag}">${arrow}</span>
            <span class="record-dot" style="background:hsl(${Math.round(e.targetHue)}, 76%, 64%)"></span>
            <span class="fw-name">${escapeHtml(e.targetName)}</span>
            <span class="fw-tag ${isMut ? 'mut' : 'pred'}">${isMut ? 'clean' : 'hunt'}</span>
          </button>
        `;
      })
      .join('');
  }

  private updateWorldRecordsList(obs: ObservatoryPacket): void {
    const records = obs.worldRecords;
    const recContainer = this.bodyEl.querySelector<HTMLElement>('[data-tel="records"]');
    if (!recContainer) return;
    const existing = recContainer.querySelectorAll<HTMLButtonElement>('.record-row');
    if (existing.length === records.length) {
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        const btn = existing[i];
        btn.dataset.focusId = `${r.creatureId}`;
        const dot = btn.querySelector<HTMLElement>('.record-dot');
        const cat = btn.querySelector<HTMLElement>('.record-cat');
        const sp = btn.querySelector<HTMLElement>('.record-species');
        const val = btn.querySelector<HTMLElement>('.record-val');
        if (dot) dot.style.background = `hsl(${Math.round(r.hue)}, 75%, 64%)`;
        if (cat) cat.textContent = r.category;
        if (sp) sp.textContent = r.speciesName;
        if (val) val.textContent = r.valueLabel;
      }
    } else {
      recContainer.innerHTML = records
        .map(
          (r) => `
          <button class="record-row" data-focus-id="${r.creatureId}">
            <span class="record-dot" style="background:hsl(${Math.round(r.hue)}, 75%, 64%)"></span>
            <span class="record-cat">${escapeHtml(r.category)}</span>
            <span class="record-species">${escapeHtml(r.speciesName)}</span>
            <span class="record-val num">${escapeHtml(r.valueLabel)}</span>
          </button>
        `
        )
        .join('');
    }
  }

  private buildMultiChart<T>(
    points: readonly T[],
    series: ReadonlyArray<{ label: string; color: string; get: (p: T) => number }>,
    maxVal: number
  ): string {
    const w = 352;
    const h = 104;
    const padX = 6;
    const padY = 8;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;
    const denom = Math.max(0.001, maxVal);

    const gridLines = [0.25, 0.5, 0.75].map((f) => {
      const y = (padY + innerH * f).toFixed(1);
      return `<line x1="${padX}" y1="${y}" x2="${w - padX}" y2="${y}" stroke="rgba(233,229,218,0.08)" stroke-width="1" />`;
    });

    const paths = series.map((s) => {
      if (points.length < 2) return '';
      const d = points
        .map((p, idx) => {
          const x = padX + (idx / (points.length - 1)) * innerW;
          const y = padY + innerH * (1 - clamp(s.get(p) / denom, 0, 1));
          return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(' ');
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.65" stroke-linejoin="round" />`;
    });

    return `
      <svg class="telemetry-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
        ${gridLines.join('')}
        ${paths.join('')}
      </svg>
    `;
  }

  /** Persistent Specimen Jar + DNA Import/Export + Two-Parent Genetic Splicer. */
  private renderJar(jar: readonly SavedSpecimen[]): void {
    const canSplice = jar.length >= 2;
    if (canSplice) {
      if (!jar.some((s) => s.id === this.spliceParentA)) this.spliceParentA = jar[0].id;
      if (!jar.some((s) => s.id === this.spliceParentB) || this.spliceParentB === this.spliceParentA) {
        this.spliceParentB = jar.find((s) => s.id !== this.spliceParentA)?.id ?? jar[1].id;
      }
    }

    const lockedAttr = this.inTrialMode ? ' disabled title="Available in Sandbox mode"' : '';

    const cardsHtml =
      jar.length === 0
        ? `<div class="empty-jar">No collected specimens yet. Click any living organism in the tank and choose Collect to preserve its genome here.</div>`
        : jar
            .map(
              (s) => `
            <div class="jar-card" data-id="${s.id}">
              <canvas class="jar-thumb" width="76" height="52" data-thumb="${s.id}"></canvas>
              <div class="jar-info">
                <div class="jar-name">${escapeHtml(s.speciesName)}</div>
                <div class="jar-meta">Gen ${s.generation}, ${s.trophicGuild}</div>
                <div class="jar-btns">
                  <button class="mini-btn primary" data-act="spawn" data-id="${s.id}"${lockedAttr}>Release</button>
                  <button class="mini-btn" data-act="copy" data-id="${s.id}">Copy DNA</button>
                  <button class="mini-btn danger" data-act="del" data-id="${s.id}">Remove</button>
                </div>
              </div>
            </div>
          `
            )
            .join('');

    const optionHtml = (selectedId: string | null) =>
      jar
        .map(
          (s) =>
            `<option value="${s.id}" ${s.id === selectedId ? 'selected' : ''}>${escapeHtml(
              s.speciesName
            )} (Gen ${s.generation})</option>`
        )
        .join('');

    this.bodyEl.innerHTML = `
      <button class="action-btn primary full-width" data-act="open-sculptor"${lockedAttr}>Open genome sculptor</button>

      <div class="splicer-box">
        <div class="section-head">
          <span>Genetic splicer</span>
          <span class="section-hint">${canSplice ? 'Recombine two specimens' : 'Collect 2+ specimens'}</span>
        </div>
        ${
          canSplice
            ? `
            <div class="splicer-controls">
              <select id="splice-parent-a" name="spliceParentA" class="select-input" data-ref="splice-a">${optionHtml(this.spliceParentA)}</select>
              <select id="splice-parent-b" name="spliceParentB" class="select-input" data-ref="splice-b">${optionHtml(this.spliceParentB)}</select>
              <button class="action-btn primary full-width" data-act="splice"${lockedAttr}>Splice and release hybrid</button>
            </div>
          `
            : `<p class="obs-caption">Collect at least two evolved organisms from the tank to crossbreed their genomes and CTRNN neural networks.</p>`
        }
      </div>

      <div class="jar-list">${cardsHtml}</div>

      <div class="dna-import-box">
        <div class="section-head"><span>Import DNA sequence</span></div>
        <div class="dna-row">
          <input id="dna-import-input" name="dnaCode" type="text" class="text-input" data-ref="dna-in" placeholder="Paste PLG1:... code" />
          <button class="action-btn" data-act="import-dna">Import</button>
        </div>
        <div class="dna-feedback" data-ref="dna-msg"></div>
      </div>
    `;

    this.bodyEl.querySelector('[data-act="open-sculptor"]')?.addEventListener('click', () => {
      if (this.inTrialMode) return;
      this.callbacks.onOpenSculptor();
    });

    for (const s of jar) {
      const cv = this.bodyEl.querySelector<HTMLCanvasElement>(`canvas[data-thumb="${s.id}"]`);
      if (cv) renderSpecimenPortrait(cv, s.genome, 0.8);
    }

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-act="spawn"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.inTrialMode) return;
        const sp = jar.find((item) => item.id === btn.dataset.id);
        if (sp) this.callbacks.onSpawnSpecimen(sp);
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-act="copy"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sp = jar.find((item) => item.id === btn.dataset.id);
        if (!sp) return;
        void navigator.clipboard?.writeText(sp.dnaCode);
        btn.textContent = 'Copied';
        window.setTimeout(() => {
          btn.textContent = 'Copy DNA';
        }, 1100);
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-act="del"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.id) this.callbacks.onDeleteSpecimen(btn.dataset.id);
      });
    });

    const selA = this.bodyEl.querySelector<HTMLSelectElement>('[data-ref="splice-a"]');
    const selB = this.bodyEl.querySelector<HTMLSelectElement>('[data-ref="splice-b"]');
    selA?.addEventListener('change', () => {
      this.spliceParentA = selA.value;
    });
    selB?.addEventListener('change', () => {
      this.spliceParentB = selB.value;
    });

    this.bodyEl.querySelector('[data-act="splice"]')?.addEventListener('click', () => {
      if (this.inTrialMode) return;
      const a = jar.find((s) => s.id === this.spliceParentA);
      const b = jar.find((s) => s.id === this.spliceParentB);
      if (!a || !b) return;
      const rng = new PRNG(Date.now() & 0xffffffff);
      const hybrid = mutateGenome(crossoverGenome(a.genome, b.genome, rng), 0.12, rng);
      const label = `${a.speciesName.split(' ')[0]} × ${b.speciesName.split(' ')[0]} hybrid`;
      this.callbacks.onSpliceRelease(hybrid, label);
    });

    this.bodyEl.querySelector('[data-act="import-dna"]')?.addEventListener('click', () => {
      const input = this.bodyEl.querySelector<HTMLInputElement>('[data-ref="dna-in"]');
      const msg = this.bodyEl.querySelector<HTMLElement>('[data-ref="dna-msg"]');
      if (!input || !msg) return;
      const code = input.value.trim();
      if (!code) {
        msg.textContent = 'Paste a PLG1 DNA code to import.';
        return;
      }
      try {
        decodeDNA(code);
        const res = this.callbacks.onImportDNA(code);
        if (res.ok) {
          input.value = '';
          msg.textContent = 'Specimen imported to jar.';
        } else {
          msg.textContent = res.error ?? 'Could not import DNA sequence.';
        }
      } catch (e) {
        msg.textContent = e instanceof Error ? e.message : 'Invalid DNA sequence.';
      }
    });
  }

  /** Wet-Lab Environment Controls + Biosphere Archive + Evolutionary Challenges + Scenarios + Field Notes. */
  private renderLab(obs: ObservatoryPacket): void {
    const cfg = obs.config;
    const locked = this.inTrialMode;
    const lockedAttr = locked ? ' disabled' : '';

    const scenarioItems = SCENARIOS.map(
      (s) => `
      <button class="scenario-card ${s.id === obs.scenarioId ? 'active' : ''}" data-scen="${s.id}">
        <div class="scenario-title">${escapeHtml(s.name)}</div>
        <div class="scenario-desc">${escapeHtml(s.summary)}</div>
      </button>
    `
    ).join('');

    this.bodyEl.innerHTML = `
      <div class="lab-section">
        <div class="section-head"><span>Environment parameters</span></div>
        ${
          locked
            ? `<p class="obs-caption trial-lock-note">Environment parameters and tank loading are locked during Field Trials.</p>`
            : ''
        }
        ${this.sliderHtml('sunlight', 'Solar illumination', cfg.sunlight, 0, 1.5, 0.05, `${Math.round(cfg.sunlight * 100)}%`, locked)}
        ${this.sliderHtml('mutationRate', 'Mutation rate', cfg.mutationRate, 0.02, 0.65, 0.01, `${Math.round(cfg.mutationRate * 100)}%`, locked)}
        ${this.sliderHtml('ventIntensity', 'Hydrothermal vent flow', cfg.ventIntensity, 0, 2.0, 0.05, `${Math.round(cfg.ventIntensity * 100)}%`, locked)}
        ${this.sliderHtml('haloclineStrength', 'Halocline stratification', cfg.haloclineStrength ?? 0, 0, 1.2, 0.05, `${Math.round((cfg.haloclineStrength ?? 0) * 100)}%`, locked)}
        ${this.sliderHtml('vorticity', 'Fluid vorticity', cfg.vorticity, 0, 3.2, 0.05, cfg.vorticity.toFixed(2), locked)}
        ${this.sliderHtml('viscosity', 'Water viscosity', cfg.viscosity, 0.0006, 0.012, 0.0001, cfg.viscosity.toFixed(4), locked)}
        ${this.sliderHtml('carryingCapacity', 'Carrying capacity', cfg.carryingCapacity, 80, 260, 5, `${cfg.carryingCapacity}`, locked)}
        <label class="toggle-row${locked ? ' disabled' : ''}" for="toggle-diurnal">
          <span>Diurnal day and night cycle</span>
          <span class="optical-switch">
            <input id="toggle-diurnal" name="diurnalCycle" type="checkbox" data-toggle="diurnalCycle" ${cfg.diurnalCycle ? 'checked' : ''}${lockedAttr} />
            <span class="optical-switch-track"></span>
          </span>
        </label>
        <label class="toggle-row${locked ? ' disabled' : ''}" for="toggle-dynamic-reefs">
          <span>Living reef accretion and bio-erosion</span>
          <span class="optical-switch">
            <input id="toggle-dynamic-reefs" name="dynamicReefs" type="checkbox" data-toggle="dynamicReefs" ${cfg.dynamicReefs ? 'checked' : ''}${lockedAttr} />
            <span class="optical-switch-track"></span>
          </span>
        </label>
      </div>

      <div class="lab-section">
        <div class="section-head"><span>Biosphere archive</span></div>
        <div class="archive-actions">
          <button class="action-btn" data-act="export-tank">Save tank</button>
          <button class="action-btn" data-act="import-tank"${locked ? ' disabled title="Available in Sandbox mode"' : ''}>Load tank</button>
          <button class="action-btn primary" data-act="capture-plate">Capture plate</button>
          <input id="tank-file-input" name="tankFile" type="file" accept="application/json,.json" class="hidden" data-ref="tank-file" />
        </div>
      </div>

      <div class="lab-section">
        <div class="section-head">
          <span>Evolutionary lab milestones</span>
          <span class="section-hint num" data-ref="challenge-tally">0/4</span>
        </div>
        <div class="challenges-list" data-ref="challenges"></div>
      </div>

      <div class="lab-section">
        <div class="section-head"><span>Experiment scenarios</span></div>
        <div class="scenario-list">${scenarioItems}</div>
      </div>

      <div class="lab-section">
        <div class="section-head"><span>Field notes</span></div>
        <div class="field-notes" data-ref="field-notes"></div>
      </div>
    `;

    this.updateChallengesOnly(obs);
    this.updateFieldNotesOnly(obs);

    this.bodyEl.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((slider) => {
      slider.addEventListener('input', () => {
        if (this.inTrialMode) return;
        const key = slider.dataset.param as keyof WorldConfig;
        const val = Number(slider.value);
        const labelVal = slider.parentElement?.querySelector('.slider-val');
        if (labelVal) {
          if (
            key === 'sunlight' ||
            key === 'mutationRate' ||
            key === 'ventIntensity' ||
            key === 'haloclineStrength'
          ) {
            labelVal.textContent = `${Math.round(val * 100)}%`;
          } else if (key === 'carryingCapacity') {
            labelVal.textContent = `${Math.round(val)}`;
          } else if (key === 'viscosity') {
            labelVal.textContent = val.toFixed(4);
          } else {
            labelVal.textContent = val.toFixed(2);
          }
        }
        this.callbacks.onConfigPatch({ [key]: val });
      });
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-toggle="diurnalCycle"]')?.addEventListener('change', (e) => {
      if (this.inTrialMode) return;
      this.callbacks.onConfigPatch({ diurnalCycle: (e.target as HTMLInputElement).checked });
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-toggle="dynamicReefs"]')?.addEventListener('change', (e) => {
      if (this.inTrialMode) return;
      this.callbacks.onConfigPatch({ dynamicReefs: (e.target as HTMLInputElement).checked });
    });

    this.bodyEl.querySelector('[data-act="export-tank"]')?.addEventListener('click', () => {
      this.callbacks.onExportWorld();
    });
    const fileIn = this.bodyEl.querySelector<HTMLInputElement>('[data-ref="tank-file"]');
    this.bodyEl.querySelector('[data-act="import-tank"]')?.addEventListener('click', () => {
      if (this.inTrialMode) return;
      fileIn?.click();
    });
    fileIn?.addEventListener('change', () => {
      if (this.inTrialMode) {
        fileIn.value = '';
        return;
      }
      const f = fileIn.files?.[0];
      if (f) this.callbacks.onImportWorldFile(f);
      fileIn.value = '';
    });
    this.bodyEl.querySelector('[data-act="capture-plate"]')?.addEventListener('click', () => {
      this.callbacks.onCapturePlate();
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-scen]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.scen) {
          this.callbacks.onSelectScenario(btn.dataset.scen);
          this.labBuilt = false;
        }
      });
    });
  }

  private updateChallengesOnly(obs: ObservatoryPacket): void {
    const container = this.bodyEl.querySelector<HTMLElement>('[data-ref="challenges"]');
    const tally = this.bodyEl.querySelector<HTMLElement>('[data-ref="challenge-tally"]');
    if (!container) return;
    const list = obs.challenges;
    const doneCount = list.filter((c) => c.completed).length;
    if (tally) tally.textContent = `${doneCount}/${list.length}`;

    container.innerHTML = list
      .map((ch) => {
        const pct = Math.round(clamp(ch.progress, 0, 1) * 100);
        return `
          <div class="challenge-row ${ch.completed ? 'done' : ''}" title="${escapeHtml(ch.description)}">
            <div class="challenge-top">
              <span class="challenge-title">${escapeHtml(ch.title)}</span>
              <span class="challenge-status num">${escapeHtml(ch.progressLabel)}</span>
            </div>
            <div class="challenge-desc">${escapeHtml(ch.description)}</div>
            <div class="challenge-bar">
              <div class="challenge-fill" style="width:${pct}%;background:hsl(${Math.round(ch.hue)}, 66%, 58%)"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private updateFieldNotesOnly(obs: ObservatoryPacket): void {
    const container = this.bodyEl.querySelector('[data-ref="field-notes"]');
    if (!container) return;
    container.innerHTML = obs.fieldNotes
      .slice(0, 26)
      .map(
        (n) => `
        <div class="note-item ${n.kind}">
          <span class="note-tick num">G${n.generation}</span>
          <span class="note-text">${escapeHtml(n.text)}</span>
        </div>
      `
      )
      .join('');
  }

  private sliderHtml(
    param: string,
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    display: string,
    disabled = false
  ): string {
    return `
      <div class="slider-row">
        <div class="slider-meta">
          <label for="lab-${param}">${label}</label>
          <span class="slider-val num">${display}</span>
        </div>
        <input id="lab-${param}" name="${param}" type="range" data-param="${param}" min="${min}" max="${max}" step="${step}" value="${value}"${disabled ? ' disabled' : ''} />
      </div>
    `;
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
