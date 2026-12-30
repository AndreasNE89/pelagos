import { ArchetypeId, Genome } from '../sim/types';
import {
  cloneGenome,
  createArchetypeGenome,
  encodeDNA,
  getBodyPlanKind,
  getTrophicGuild,
} from '../sim/genome';
import { createStarterBrain } from '../sim/brain';
import { PRNG } from '../sim/prng';
import { renderSpecimenPortrait } from '../render/portrait';

export interface GenomeLabCallbacks {
  onRelease: (genome: Genome, count: number, label: string) => void;
  onSaveToJar: (genome: Genome, label: string) => void;
  onClose: () => void;
}

/**
 * Interactive Genome Sculptor studio panel.
 * Lets users design custom marine lifeforms across all 3 continuous body plans
 * (Polychaete, Winged Pteropod, Pulsing Medusa) with a live 60 FPS animated darkfield preview,
 * or edit any wild organism captured from the simulation.
 */
export class GenomeLab {
  readonly root: HTMLElement;
  private previewCanvas!: HTMLCanvasElement;
  private summaryEl!: HTMLElement;
  private physEl!: HTMLElement;
  private hueSwatchEl!: HTMLElement;
  private controlsEl!: HTMLElement;

  private genome: Genome;
  private customLabel = 'Custom specimen';
  private isOpen = false;
  private rng = new PRNG(20260711);
  private callbacks: GenomeLabCallbacks;

  constructor(callbacks: GenomeLabCallbacks) {
    this.callbacks = callbacks;
    this.genome = createArchetypeGenome('pteropod', this.rng);

    this.root = document.createElement('div');
    this.root.className = 'genome-lab-backdrop hidden';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Genome sculptor');

    this.root.innerHTML = `
      <div class="genome-lab-card">
        <div class="gl-header">
          <div>
            <h2 class="gl-title">Genome sculptor</h2>
            <p class="gl-sub" data-ref="summary"></p>
          </div>
          <button class="icon-btn" data-act="close" title="Close genome sculptor" aria-label="Close genome sculptor">×</button>
        </div>

        <div class="gl-body">
          <div class="gl-stage-col">
            <canvas class="gl-preview" width="700" height="488"></canvas>
            <div class="gl-presets">
              <button class="mini-btn" data-preset="grazer">Polychaete</button>
              <button class="mini-btn" data-preset="pteropod">Winged ray</button>
              <button class="mini-btn" data-preset="medusa">Medusa bell</button>
              <button class="mini-btn" data-preset="thermophile">Thermophile</button>
              <button class="mini-btn" data-preset="predator">Predator</button>
              <button class="mini-btn" data-act="randomize">Randomize</button>
            </div>
            <div class="gl-phys-box" data-ref="phys"></div>
            <div class="gl-actions">
              <button class="action-btn primary" data-act="release-1">Release 1</button>
              <button class="action-btn primary" data-act="release-4">Release pod (4)</button>
              <button class="action-btn" data-act="save-jar">Save to jar</button>
              <button class="action-btn" data-act="copy-dna">Copy DNA</button>
            </div>
          </div>

          <div class="gl-sliders" data-ref="controls"></div>
        </div>
      </div>
    `;

    this.previewCanvas = this.root.querySelector('.gl-preview')!;
    this.summaryEl = this.root.querySelector('[data-ref="summary"]')!;
    this.physEl = this.root.querySelector('[data-ref="phys"]')!;
    this.controlsEl = this.root.querySelector('[data-ref="controls"]')!;

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.close();
    });
    this.root.querySelector('[data-act="close"]')!.addEventListener('click', () => this.close());

    this.root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const arch = btn.dataset.preset as ArchetypeId;
        this.genome = createArchetypeGenome(arch, this.rng);
        this.customLabel = `Sculpted ${arch}`;
        this.rebuildSliders();
      });
    });

    this.root.querySelector('[data-act="randomize"]')!.addEventListener('click', () => {
      const picks: ArchetypeId[] = ['grazer', 'pteropod', 'medusa', 'filter', 'thermophile', 'predator'];
      const g = createArchetypeGenome(this.rng.pick(picks), this.rng);
      g.bodyPlan = this.rng.range(0, 1);
      g.wingSpan = this.rng.range(0, 1);
      g.tentacleCount = this.rng.int(0, 6);
      g.hue = this.rng.range(0, 360);
      g.spineArmor = this.rng.range(0, 0.9);
      g.photophore = this.rng.range(0.3, 1.0);
      this.genome = g;
      this.customLabel = 'Random chimera';
      this.rebuildSliders();
    });

    this.root.querySelector('[data-act="release-1"]')!.addEventListener('click', () => {
      this.callbacks.onRelease(cloneGenome(this.genome), 1, this.customLabel);
      this.close();
    });
    this.root.querySelector('[data-act="release-4"]')!.addEventListener('click', () => {
      this.callbacks.onRelease(cloneGenome(this.genome), 4, this.customLabel);
      this.close();
    });
    this.root.querySelector('[data-act="save-jar"]')!.addEventListener('click', (e) => {
      this.callbacks.onSaveToJar(cloneGenome(this.genome), this.customLabel);
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Saved';
      window.setTimeout(() => {
        btn.textContent = 'Save to jar';
      }, 1100);
    });
    this.root.querySelector('[data-act="copy-dna"]')!.addEventListener('click', (e) => {
      const dna = encodeDNA(this.genome);
      void navigator.clipboard?.writeText(dna);
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Copied';
      window.setTimeout(() => {
        btn.textContent = 'Copy DNA';
      }, 1100);
    });

    this.rebuildSliders();
  }

  open(seedGenome?: Genome, label?: string): void {
    if (seedGenome) {
      this.genome = cloneGenome(seedGenome);
      this.customLabel = label ? `${label} variant` : 'Custom variant';
      this.rebuildSliders();
    }
    this.isOpen = true;
    this.root.classList.remove('hidden');
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.callbacks.onClose();
  }

  getOpen(): boolean {
    return this.isOpen;
  }

  render(timeSec: number): void {
    if (!this.isOpen) return;
    renderSpecimenPortrait(this.previewCanvas, this.genome, timeSec);
  }

  private rebuildSliders(): void {
    const g = this.genome;
    this.updateSummary();

    const rows: Array<{
      key: keyof Genome;
      label: string;
      min: number;
      max: number;
      step: number;
      value: number;
      fmt: (v: number) => string;
      swatch?: boolean;
    }> = [
      {
        key: 'bodyPlan',
        label: 'Body plan',
        min: 0,
        max: 1,
        step: 0.02,
        value: g.bodyPlan,
        fmt: (v) => (v < 0.36 ? 'Polychaete' : v < 0.68 ? 'Winged ray' : 'Medusa bell'),
      },
      {
        key: 'trophic',
        label: 'Trophic niche',
        min: 0.04,
        max: 0.96,
        step: 0.02,
        value: g.trophic,
        fmt: (v) => (v < 0.35 ? 'Phototroph' : v < 0.67 ? 'Omnivore' : 'Predator'),
      },
      {
        key: 'bodyScale',
        label: 'Body scale',
        min: 0.68,
        max: 1.75,
        step: 0.02,
        value: g.bodyScale,
        fmt: (v) => `${v.toFixed(2)}×`,
      },
      {
        key: 'segmentCount',
        label: 'Spine segments',
        min: 2,
        max: 7,
        step: 1,
        value: g.segmentCount,
        fmt: (v) => `${Math.round(v)}`,
      },
      {
        key: 'wingSpan',
        label: 'Pelagic wing span',
        min: 0,
        max: 1,
        step: 0.02,
        value: g.wingSpan,
        fmt: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'tentacleCount',
        label: 'Trailing tentacles',
        min: 0,
        max: 6,
        step: 1,
        value: g.tentacleCount,
        fmt: (v) => `${Math.round(v)}`,
      },
      {
        key: 'flagellumLength',
        label: 'Flagellum whip',
        min: 0.05,
        max: 1.5,
        step: 0.05,
        value: g.flagellumLength,
        fmt: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'ciliaDensity',
        label: 'Lateral cilia',
        min: 0,
        max: 1,
        step: 0.02,
        value: g.ciliaDensity,
        fmt: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'spineArmor',
        label: 'Defensive spines',
        min: 0,
        max: 1,
        step: 0.02,
        value: g.spineArmor,
        fmt: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'photophore',
        label: 'Bioluminescence',
        min: 0.05,
        max: 1,
        step: 0.02,
        value: g.photophore,
        fmt: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'preferredTemp',
        label: 'Thermal optimum',
        min: 0.08,
        max: 0.9,
        step: 0.02,
        value: g.preferredTemp,
        fmt: (v) => `${Math.round(4 + v * 44)} °C`,
      },
      {
        key: 'hue',
        label: 'Pigment hue',
        min: 0,
        max: 358,
        step: 2,
        value: Math.round(g.hue),
        fmt: (v) => `${Math.round(v)}°`,
        swatch: true,
      },
    ];

    this.controlsEl.innerHTML = rows
      .map(
        (r) => `
        <div class="slider-row">
          <div class="slider-meta">
            <label for="gl-${String(r.key)}">${r.label}</label>
            <span class="slider-val num">${
              r.swatch ? `<span class="hue-dot" data-ref="hue-dot"></span>` : ''
            }<span data-val="${String(r.key)}">${r.fmt(r.value)}</span></span>
          </div>
          <input id="gl-${String(r.key)}" name="gl_${String(r.key)}" type="range" data-gene="${String(r.key)}" min="${r.min}" max="${r.max}" step="${r.step}" value="${r.value}" />
        </div>
      `
      )
      .join('');

    this.hueSwatchEl = this.controlsEl.querySelector('[data-ref="hue-dot"]')!;
    this.syncHueSwatch();

    const fmtMap = new Map(rows.map((r) => [String(r.key), r.fmt]));
    this.controlsEl.querySelectorAll<HTMLInputElement>('input[data-gene]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.gene as keyof Genome;
        const val = Number(inp.value);
        if (key === 'segmentCount' || key === 'tentacleCount') {
          (this.genome[key] as number) = Math.round(val);
        } else {
          (this.genome[key] as number) = val;
        }
        // Re-align starter instincts smoothly if user shifts trophic guild strongly across threshold
        if (key === 'trophic') {
          const prevGuild = getTrophicGuild(val);
          const brainArchetype =
            prevGuild === 'predator' ? 'predator' : prevGuild === 'phototroph' ? 'grazer' : 'filter';
          this.genome.brain = createStarterBrain(brainArchetype, this.rng);
        }
        const outEl = this.controlsEl.querySelector(`[data-val="${String(key)}"]`);
        const fmt = fmtMap.get(String(key));
        if (outEl && fmt) outEl.textContent = fmt(val);
        if (key === 'hue') this.syncHueSwatch();
        this.updateSummary();
      });
    });
  }

  private syncHueSwatch(): void {
    if (this.hueSwatchEl) {
      this.hueSwatchEl.style.background = `hsl(${Math.round(this.genome.hue)}, 78%, 64%)`;
    }
  }

  private updateSummary(): void {
    const g = this.genome;
    const plan = getBodyPlanKind(g.bodyPlan);
    const planLabel =
      plan === 'medusa' ? 'Pulsing medusa' : plan === 'pteropod' ? 'Winged sea-angel' : 'Segmented polychaete';
    const guild = getTrophicGuild(g.trophic);
    const guildLabel =
      guild === 'predator' ? 'active predator' : guild === 'phototroph' ? 'phototroph grazer' : 'omnivore filter';
    this.summaryEl.textContent = `${planLabel}, ${guildLabel}, ${g.brain.hiddenCount} recurrent neurons`;

    // Real estimated physiology from actual simulation equations
    const mass = (0.65 + g.segmentCount * 0.22) * (g.bodyScale * g.bodyScale) * (1 + g.spineArmor * 0.42);
    const basal = 1.85 + mass * 0.72 + g.eyeRange * 0.0045 + g.spineArmor * 0.52 + g.brain.hiddenCount * 0.075;
    const thrust =
      plan === 'medusa'
        ? 22 + g.bodyScale * 26 + g.wingSpan * 18
        : plan === 'pteropod'
          ? 30 + g.wingSpan * 48 + g.flagellumLength * 22 + g.ciliaDensity * 18
          : 28 + g.flagellumLength * 52 + g.ciliaDensity * 22;
    const speedIndex = Math.round((thrust / (mass * (1 + g.spineArmor * 0.55))) * 1.65);
    const medusaSting = plan === 'medusa' ? Math.min(35, g.tentacleCount * 6) : 0;
    const defensePct = Math.min(92, Math.round(g.spineArmor * 54 + medusaSting));
    const minC = Math.round(4 + Math.max(0, g.preferredTemp - g.tempTolerance) * 44);
    const maxC = Math.round(4 + Math.min(1, g.preferredTemp + g.tempTolerance) * 44);

    if (this.physEl) {
      this.physEl.innerHTML = `
        <div class="gl-phys-head">Estimated physiology</div>
        <div class="gl-phys-grid">
          <div class="gl-phys-item"><span class="muted">Cruise agility</span><strong class="num">${speedIndex} μm/s</strong></div>
          <div class="gl-phys-item"><span class="muted">Metabolism</span><strong class="num">${basal.toFixed(1)} ATP/s</strong></div>
          <div class="gl-phys-item"><span class="muted">Defense</span><strong class="num">${defensePct}%</strong></div>
          <div class="gl-phys-item"><span class="muted">Thermal band</span><strong class="num">${minC}–${maxC} °C</strong></div>
        </div>
      `;
    }
  }
}
