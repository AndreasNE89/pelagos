import { Clade, Genome, SavedSpecimen } from '../sim/types';
import { PelagosWorld } from '../sim/world';
import { SCENARIOS } from '../sim/scenarios';
import { crossoverGenome, decodeDNA, getBodyPlanKind, mutateGenome } from '../sim/genome';
import { renderSpecimenPortrait } from '../render/portrait';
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
  onSelectScenario: (scenarioId: string) => void;
  onSpawnSpecimen: (specimen: SavedSpecimen) => void;
  onDeleteSpecimen: (id: string) => void;
  onImportDNA: (dnaCode: string) => { ok: boolean; error?: string };
  onSpliceRelease: (genome: Genome, label: string) => void;
  onConfigChanged: () => void;
}

/**
 * Collapsible Evolutionary Observatory Drawer.
 * Houses the live Phylogenetic Cladogram, Trophic & Trait-Drift Telemetry charts,
 * persistent Specimen Jar + Two-Parent Genetic Splicer, and Wet-Lab Environment Controls + Field Notes.
 */
export class ObservatoryDrawer {
  readonly root: HTMLElement;
  private activeTab: ObservatoryTab = 'cladogram';
  private bodyEl: HTMLElement;
  private tabButtons: Map<ObservatoryTab, HTMLButtonElement> = new Map();
  private callbacks: ObservatoryCallbacks;

  private isOpen = false;
  private highlightedSpeciesId: number | null = null;
  private selectedCladeId: number | null = null;
  private cladeFilter: CladeFilter = 'all';
  private showExtinctEphemeral = false;
  private spliceParentA: string | null = null;
  private spliceParentB: string | null = null;
  private lastRenderTick = -1;
  private jarDirty = true;
  private cladogramBuilt = false;
  private cladeRowMap: Map<number, SVGGElement> = new Map();
  private lastMonographKey = '';
  private labBuilt = false;
  private telemetryBuilt = false;
  private pointerDownInBody = false;
  private lastWorldRef: PelagosWorld | null = null;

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
      });
    });
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) {
      this.lastRenderTick = -1;
      this.jarDirty = true;
    }
  }

  getOpen(): boolean {
    return this.isOpen;
  }

  setTab(tab: ObservatoryTab): void {
    this.activeTab = tab;
    this.tabButtons.forEach((btn, key) => {
      btn.classList.toggle('active', key === tab);
    });
    this.bodyEl.scrollTop = 0;
    this.lastRenderTick = -1;
    this.jarDirty = true;
    this.cladogramBuilt = false;
    this.cladeRowMap.clear();
    this.lastMonographKey = '';
    this.labBuilt = false;
    this.telemetryBuilt = false;
  }

  markJarDirty(): void {
    this.jarDirty = true;
  }

  markLabDirty(): void {
    this.labBuilt = false;
  }

  update(world: PelagosWorld, jar: readonly SavedSpecimen[], force = false): void {
    if (!this.isOpen) return;

    if (this.activeTab === 'cladogram') {
      if (force || (!this.pointerDownInBody && (world.tick - this.lastRenderTick >= 30 || this.lastRenderTick < 0))) {
        this.renderCladogram(world);
        this.lastRenderTick = world.tick;
      }
    } else if (this.activeTab === 'telemetry') {
      if (force || !this.telemetryBuilt || world.tick - this.lastRenderTick >= 25 || this.lastRenderTick < 0) {
        this.renderTelemetry(world);
        this.lastRenderTick = world.tick;
      }
    } else if (this.activeTab === 'jar') {
      if (force || this.jarDirty) {
        this.renderJar(jar);
        this.jarDirty = false;
      }
    } else if (this.activeTab === 'lab') {
      if (force || !this.labBuilt) {
        this.renderLab(world);
        this.labBuilt = true;
        this.lastRenderTick = world.tick;
      } else if (world.tick - this.lastRenderTick >= 30) {
        this.updateFieldNotesOnly(world);
        this.lastRenderTick = world.tick;
      }
    }
  }

  /** Persistent-shell interactive phylogenetic tree SVG + Fossil Monograph Card (zero live DOM thrashing). */
  private renderCladogram(world: PelagosWorld): void {
    this.lastWorldRef = world;
    const allClades = world.taxonomy.getAllClades();
    const living = world.taxonomy.getLivingClades();
    const fossils = world.taxonomy.getFossilClades();

    if (this.selectedCladeId !== null && !world.taxonomy.clades.has(this.selectedCladeId)) {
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
          <button class="mini-btn hidden" data-act="toggle-eph"></button>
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

      // Stable event listeners attached ONCE so live refreshes never drop clicks or focus!
      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-cfilter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.cladeFilter = btn.dataset.cfilter as CladeFilter;
          if (this.lastWorldRef) this.renderCladogram(this.lastWorldRef);
        });
      });

      this.bodyEl.querySelector('[data-act="toggle-eph"]')?.addEventListener('click', () => {
        this.showExtinctEphemeral = !this.showExtinctEphemeral;
        if (this.lastWorldRef) this.renderCladogram(this.lastWorldRef);
      });

      // Delegated row click on stable .cladogram-wrap container
      this.bodyEl.querySelector<HTMLElement>('[data-cl="wrap"]')?.addEventListener('click', (e) => {
        const row = (e.target as Element).closest<SVGGElement>('.clade-row');
        if (!row || !this.lastWorldRef) return;
        const w = this.lastWorldRef;
        const spId = Number(row.dataset.species);
        const clade = w.taxonomy.clades.get(spId);
        if (this.selectedCladeId === spId) {
          this.selectedCladeId = null;
          this.highlightedSpeciesId = null;
        } else {
          this.selectedCladeId = spId;
          this.highlightedSpeciesId = clade && clade.livingCount > 0 ? spId : null;
        }
        this.callbacks.onHighlightSpecies(this.highlightedSpeciesId);
        this.lastMonographKey = '';
        this.renderCladogram(w);
      });

      // Delegated monograph button clicks on stable slot
      this.bodyEl.querySelector<HTMLElement>('[data-cl="monograph"]')?.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
        if (!btn || !this.lastWorldRef) return;
        const w = this.lastWorldRef;
        const selected = this.selectedCladeId !== null ? w.taxonomy.clades.get(this.selectedCladeId) ?? null : null;
        const act = btn.dataset.act;
        if (act === 'clade-locate' && selected && selected.livingCount > 0) {
          this.callbacks.onFocusSpeciesMember(selected.id);
        } else if (act === 'clade-revive' && selected) {
          this.callbacks.onReviveClade(selected.id);
          this.lastMonographKey = '';
          this.renderCladogram(w);
        } else if (act === 'clade-collect' && selected) {
          this.callbacks.onCollectClade(selected);
        } else if (act === 'clade-sculpt' && selected) {
          this.callbacks.onSculptClade(selected);
        } else if (act === 'clade-clear') {
          this.selectedCladeId = null;
          this.highlightedSpeciesId = null;
          this.callbacks.onHighlightSpecies(null);
          this.lastMonographKey = '';
          this.renderCladogram(w);
        }
      });

      this.cladogramBuilt = true;
      this.lastMonographKey = '';
    }

    // Keep clades according to active filter while retaining tree connectivity when viewing 'all'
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
            pid = world.taxonomy.clades.get(pid)?.parentId ?? null;
          }
        }
      }
    }
    const clades = allClades.filter((c) => keepIds.has(c.id));
    const hiddenCount = this.cladeFilter === 'all' ? allClades.length - clades.length : 0;

    // Update persistent counters & filter button states in-place
    const elLiv = this.bodyEl.querySelector('[data-cl="living"]');
    const elFos = this.bodyEl.querySelector('[data-cl="fossils"]');
    const elGen = this.bodyEl.querySelector('[data-cl="gen"]');
    if (elLiv) elLiv.textContent = `${living.length}`;
    if (elFos) elFos.textContent = `${fossils.length}`;
    if (elGen) elGen.textContent = `${world.maxGeneration}`;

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

    // Build parent -> children map with living clades prioritized near the top of each subtree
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

    // Assign vertical row order via depth-first traversal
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

    const maxTick = Math.max(240, world.tick);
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
      const endTick = c.extinctTick ?? world.tick;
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

      // Keyed SVG row reconciliation: update existing <g class="clade-row"> in-place so clicks & focus never drop!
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

    const selectedClade = this.selectedCladeId !== null ? world.taxonomy.clades.get(this.selectedCladeId) ?? null : null;
    const monoSlot = this.bodyEl.querySelector<HTMLElement>('[data-cl="monograph"]');
    const hintEl = this.bodyEl.querySelector<HTMLElement>('[data-cl="hint"]');
    if (hintEl) hintEl.classList.toggle('hidden', selectedClade !== null);

    const monoKey = selectedClade
      ? `${selectedClade.id}:${selectedClade.livingCount}:${selectedClade.peakPopulation}:${selectedClade.peakGeneration}:${selectedClade.extinctTick ?? 'L'}`
      : 'none';
    if (monoSlot && monoKey !== this.lastMonographKey) {
      this.lastMonographKey = monoKey;
      monoSlot.innerHTML = selectedClade ? this.renderCladeMonographHtml(selectedClade, world) : '';
      if (selectedClade) {
        const cv = monoSlot.querySelector<HTMLCanvasElement>('[data-ref="clade-portrait"]');
        if (cv) renderSpecimenPortrait(cv, selectedClade.founderGenome, 0.9);
      }
    }
  }

  private renderCladeMonographHtml(c: Clade, world: PelagosWorld): string {
    const isLiving = c.livingCount > 0;
    const plan = getBodyPlanKind(c.founderGenome.bodyPlan);
    const planLabel = plan === 'medusa' ? 'Medusa' : plan === 'pteropod' ? 'Winged ray' : 'Polychaete';
    const parent = c.parentId !== null ? world.taxonomy.clades.get(c.parentId) : null;
    const spanSec = Math.max(1, Math.round(((c.extinctTick ?? world.tick) - c.bornTick) / 30));
    const optC = Math.round(4 + c.founderGenome.preferredTemp * 44);
    const badgeClass = isLiving ? 'living' : 'fossil';
    const badgeText = isLiving
      ? `Living · ${c.livingCount} active (peak ${c.peakPopulation})`
      : `Extinct Fossil · Peak ${c.peakPopulation}`;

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
          <button class="mini-btn ${!isLiving ? 'primary' : ''}" data-act="clade-revive">${
            isLiving ? 'Spawn founder' : 'Revive fossil'
          }</button>
          <button class="mini-btn" data-act="clade-collect">Collect</button>
          <button class="mini-btn" data-act="clade-sculpt">Sculpt</button>
        </div>
      </div>
    `;
  }

  /** Real-time multi-series ecological and trait-evolution telemetry plots + in-place Living World Records (zero scroll/click reset!). */
  private renderTelemetry(world: PelagosWorld): void {
    const pts = world.telemetry;
    const latest = pts[pts.length - 1];

    if (!this.telemetryBuilt) {
      this.bodyEl.innerHTML = `
        <div class="obs-summary-strip">
          <div><span class="muted">Organisms</span> <strong class="num" data-tel="pop">0</strong></div>
          <div><span class="muted">Shannon H′</span> <strong class="num" data-tel="shannon">0.00</strong></div>
          <div><span class="muted">Mean speed</span> <strong class="num" data-tel="speed">0</strong></div>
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

        <div class="records-block">
          <div class="section-head">
            <span>Living world records</span>
            <span class="section-hint">Click to inspect</span>
          </div>
          <div class="records-list" data-tel="records"></div>
        </div>
      `;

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
      const records = world.getWorldRecords();
      const recContainer = this.bodyEl.querySelector<HTMLElement>('[data-tel="records"]');
      if (recContainer) {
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
                  <button class="mini-btn primary" data-act="spawn" data-id="${s.id}">Release</button>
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
      <button class="action-btn primary full-width" data-act="open-sculptor">Open genome sculptor</button>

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
              <button class="action-btn primary full-width" data-act="splice">Splice and release hybrid</button>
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
      this.callbacks.onOpenSculptor();
    });

    // Render miniature procedural portraits onto each jar thumbnail
    for (const s of jar) {
      const cv = this.bodyEl.querySelector<HTMLCanvasElement>(`canvas[data-thumb="${s.id}"]`);
      if (cv) renderSpecimenPortrait(cv, s.genome, 0.8);
    }

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-act="spawn"]').forEach((btn) => {
      btn.addEventListener('click', () => {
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

  /** Interactive Wet-Lab Environment Controls + Scenario Selector + Field Naturalist Notes. */
  private renderLab(world: PelagosWorld): void {
    const cfg = world.config;

    const scenarioItems = SCENARIOS.map(
      (s) => `
      <button class="scenario-card ${s.id === world.scenarioId ? 'active' : ''}" data-scen="${s.id}">
        <div class="scenario-title">${escapeHtml(s.name)}</div>
        <div class="scenario-desc">${escapeHtml(s.summary)}</div>
      </button>
    `
    ).join('');

    this.bodyEl.innerHTML = `
      <div class="lab-section">
        <div class="section-head"><span>Environment parameters</span></div>
        ${this.sliderHtml('sunlight', 'Solar illumination', cfg.sunlight, 0, 1.5, 0.05, `${Math.round(cfg.sunlight * 100)}%`)}
        ${this.sliderHtml('mutationRate', 'Mutation rate', cfg.mutationRate, 0.02, 0.65, 0.01, `${Math.round(cfg.mutationRate * 100)}%`)}
        ${this.sliderHtml('ventIntensity', 'Hydrothermal vent flow', cfg.ventIntensity, 0, 2.0, 0.05, `${Math.round(cfg.ventIntensity * 100)}%`)}
        ${this.sliderHtml('vorticity', 'Fluid vorticity', cfg.vorticity, 0, 3.2, 0.05, cfg.vorticity.toFixed(2))}
        ${this.sliderHtml('viscosity', 'Water viscosity', cfg.viscosity, 0.0006, 0.012, 0.0001, cfg.viscosity.toFixed(4))}
        ${this.sliderHtml('carryingCapacity', 'Carrying capacity', cfg.carryingCapacity, 80, 260, 5, `${cfg.carryingCapacity}`)}
        <label class="toggle-row" for="toggle-diurnal">
          <span>Diurnal day and night cycle</span>
          <span class="optical-switch">
            <input id="toggle-diurnal" name="diurnalCycle" type="checkbox" data-toggle="diurnalCycle" ${cfg.diurnalCycle ? 'checked' : ''} />
            <span class="optical-switch-track"></span>
          </span>
        </label>
      </div>

      <div class="lab-section">
        <div class="section-head"><span>Biosphere archive</span></div>
        <div class="archive-actions">
          <button class="action-btn" data-act="export-tank">Save tank</button>
          <button class="action-btn" data-act="import-tank">Load tank</button>
          <button class="action-btn primary" data-act="capture-plate">Capture plate</button>
          <input id="tank-file-input" name="tankFile" type="file" accept="application/json,.json" class="hidden" data-ref="tank-file" />
        </div>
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

    this.updateFieldNotesOnly(world);

    this.bodyEl.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((slider) => {
      slider.addEventListener('input', () => {
        const key = slider.dataset.param as keyof typeof cfg;
        const val = Number(slider.value);
        (cfg[key] as number) = val;
        const labelVal = slider.parentElement?.querySelector('.slider-val');
        if (labelVal) {
          if (key === 'sunlight' || key === 'mutationRate' || key === 'ventIntensity') {
            labelVal.textContent = `${Math.round(val * 100)}%`;
          } else if (key === 'carryingCapacity') {
            labelVal.textContent = `${Math.round(val)}`;
          } else if (key === 'viscosity') {
            labelVal.textContent = val.toFixed(4);
          } else {
            labelVal.textContent = val.toFixed(2);
          }
        }
        this.callbacks.onConfigChanged();
      });
    });

    this.bodyEl.querySelector<HTMLInputElement>('[data-toggle="diurnalCycle"]')?.addEventListener('change', (e) => {
      cfg.diurnalCycle = (e.target as HTMLInputElement).checked;
      this.callbacks.onConfigChanged();
    });

    this.bodyEl.querySelector('[data-act="export-tank"]')?.addEventListener('click', () => {
      this.callbacks.onExportWorld();
    });
    const fileIn = this.bodyEl.querySelector<HTMLInputElement>('[data-ref="tank-file"]');
    this.bodyEl.querySelector('[data-act="import-tank"]')?.addEventListener('click', () => {
      fileIn?.click();
    });
    fileIn?.addEventListener('change', () => {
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

  private updateFieldNotesOnly(world: PelagosWorld): void {
    const container = this.bodyEl.querySelector('[data-ref="field-notes"]');
    if (!container) return;
    container.innerHTML = world.taxonomy.notes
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
    display: string
  ): string {
    return `
      <div class="slider-row">
        <div class="slider-meta">
          <label for="lab-${param}">${label}</label>
          <span class="slider-val num">${display}</span>
        </div>
        <input id="lab-${param}" name="${param}" type="range" data-param="${param}" min="${min}" max="${max}" step="${step}" value="${value}" />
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
