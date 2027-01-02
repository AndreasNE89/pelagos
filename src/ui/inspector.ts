import { BRAIN_INPUTS, BRAIN_OUTPUTS, Creature, Genome } from '../sim/types';
import { MOTOR_LABELS, SENSOR_LABELS } from '../sim/brain';
import { formatCallLabel } from '../sim/acoustics';
import { computeOsmoticNiche } from '../sim/fluid';
import { cloneGenome, getBodyPlanKind, getTrophicGuild } from '../sim/genome';
import { renderSpecimenPortrait } from '../render/portrait';
import { clamp } from '../sim/prng';

export interface InspectorCallbacks {
  onClose: () => void;
  onToggleFollow: () => void;
  onCollect: (genome: Genome, speciesName: string, generation: number) => void;
  onClone: (creature: Creature) => void;
  onReviveGenome: (genome: Genome, speciesName: string) => void;
  onMutate: (creature: Creature) => void;
  onOpenSculptor: (genome: Genome, speciesName: string) => void;
}

interface PreservedSpecimen {
  speciesName: string;
  generation: number;
  genome: Genome;
  age: number;
  offspringCount: number;
}

/**
 * Floating optical Specimen Inspector card.
 * Displays real-time Retina magnified portrait, firing CTRNN neural connectome,
 * morphological phenotype readout, wet-lab interventions, and graceful perished-genome preservation.
 */
export class SpecimenInspector {
  readonly root: HTMLElement;

  private titleEl: HTMLElement;
  private subtitleEl: HTMLElement;
  private behaviorEl: HTMLElement;
  private perishedBannerEl: HTMLElement;
  private portraitCanvas: HTMLCanvasElement;
  private sensoryCanvas: HTMLCanvasElement;
  private brainCanvas: HTMLCanvasElement;
  private energyFill: HTMLElement;
  private energyText: HTMLElement;
  private healthFill: HTMLElement;
  private healthText: HTMLElement;
  private vitalsEl: HTMLElement;
  private traitsEl: HTMLElement;
  private voiceMetaEl: HTMLElement;
  private brainMetaEl: HTMLElement;
  private followBtn: HTMLButtonElement;
  private collectBtn: HTMLButtonElement;
  private cloneBtn: HTMLButtonElement;
  private mutateBtn: HTMLButtonElement;
  private sculptBtn: HTMLButtonElement;

  private currentCreature: Creature | null = null;
  private preserved: PreservedSpecimen | null = null;
  private lastRenderedGenome: Genome | null = null;
  private isFollowing = false;
  private inTrialMode = false;

  // Reusable zero buffers for perished specimen connectome (avoids per-frame allocation)
  private readonly zeroInputs = new Float32Array(BRAIN_INPUTS);
  private readonly zeroOutputs = new Float32Array(BRAIN_OUTPUTS);
  private readonly zeroHidden = new Float32Array(12);

  constructor(callbacks: InspectorCallbacks) {
    this.root = document.createElement('aside');
    this.root.className = 'inspector-card hidden';
    this.root.setAttribute('aria-label', 'Specimen inspector');

    this.root.innerHTML = `
      <div class="inspector-header">
        <div class="inspector-title-group">
          <h2 class="inspector-species"></h2>
          <p class="inspector-sub"></p>
        </div>
        <button class="icon-btn" data-act="close" title="Close inspector" aria-label="Close inspector">×</button>
      </div>
      <div class="behavior-pill hidden" data-ref="behavior"></div>
      <div class="perished-banner hidden" data-ref="perished">Specimen perished — genome preserved</div>
      <div class="inspector-hero">
        <canvas class="portrait-canvas" width="272" height="184"></canvas>
        <div class="inspector-bars">
          <div class="meter-row">
            <span class="meter-label">Energy</span>
            <span class="meter-val" data-ref="energy-val">0%</span>
          </div>
          <div class="meter-track"><div class="meter-fill energy" data-ref="energy-fill"></div></div>
          <div class="meter-row">
            <span class="meter-label">Integrity</span>
            <span class="meter-val" data-ref="health-val">100%</span>
          </div>
          <div class="meter-track"><div class="meter-fill health" data-ref="health-fill"></div></div>
          <div class="inspector-vitals" data-ref="vitals"></div>
        </div>
      </div>
      <div class="inspector-section">
        <div class="section-head">
          <span>Sensory horizon</span>
          <span class="section-hint">Left / right eyes, scent, thermal</span>
        </div>
        <canvas class="sensory-canvas" width="624" height="58"></canvas>
      </div>
      <div class="inspector-section">
        <div class="section-head">
          <span>Neural connectome</span>
          <span class="section-hint" data-ref="brain-meta"></span>
        </div>
        <canvas class="brain-canvas" width="624" height="328"></canvas>
      </div>
      <div class="inspector-section">
        <div class="section-head">
          <span>Morphology &amp; niche</span>
          <span class="section-hint" data-ref="voice-meta"></span>
        </div>
        <div class="trait-grid" data-ref="traits"></div>
      </div>
      <div class="inspector-actions">
        <button class="action-btn" data-act="follow">Follow</button>
        <button class="action-btn primary" data-act="collect">Collect</button>
        <button class="action-btn" data-act="clone">Clone</button>
        <button class="action-btn" data-act="mutate">Mutate</button>
        <button class="action-btn full-span" data-act="sculpt">Open in genome sculptor</button>
      </div>
    `;

    this.titleEl = this.root.querySelector('.inspector-species')!;
    this.subtitleEl = this.root.querySelector('.inspector-sub')!;
    this.behaviorEl = this.root.querySelector('[data-ref="behavior"]')!;
    this.perishedBannerEl = this.root.querySelector('[data-ref="perished"]')!;
    this.portraitCanvas = this.root.querySelector('.portrait-canvas')!;
    this.sensoryCanvas = this.root.querySelector('.sensory-canvas')!;
    this.brainCanvas = this.root.querySelector('.brain-canvas')!;
    this.energyFill = this.root.querySelector('[data-ref="energy-fill"]')!;
    this.energyText = this.root.querySelector('[data-ref="energy-val"]')!;
    this.healthFill = this.root.querySelector('[data-ref="health-fill"]')!;
    this.healthText = this.root.querySelector('[data-ref="health-val"]')!;
    this.vitalsEl = this.root.querySelector('[data-ref="vitals"]')!;
    this.traitsEl = this.root.querySelector('[data-ref="traits"]')!;
    this.voiceMetaEl = this.root.querySelector('[data-ref="voice-meta"]')!;
    this.brainMetaEl = this.root.querySelector('[data-ref="brain-meta"]')!;
    this.followBtn = this.root.querySelector('[data-act="follow"]')!;
    this.collectBtn = this.root.querySelector('[data-act="collect"]')!;
    this.cloneBtn = this.root.querySelector('[data-act="clone"]')!;
    this.mutateBtn = this.root.querySelector('[data-act="mutate"]')!;
    this.sculptBtn = this.root.querySelector('[data-act="sculpt"]')!;

    this.root.querySelector('[data-act="close"]')!.addEventListener('click', () => {
      this.preserved = null;
      callbacks.onClose();
    });
    this.followBtn.addEventListener('click', callbacks.onToggleFollow);
    this.collectBtn.addEventListener('click', () => {
      if (this.preserved) {
        callbacks.onCollect(this.preserved.genome, this.preserved.speciesName, this.preserved.generation);
        this.collectBtn.textContent = 'Collected';
        window.setTimeout(() => {
          this.collectBtn.textContent = 'Collect';
        }, 1200);
      }
    });
    this.cloneBtn.addEventListener('click', () => {
      if (this.currentCreature) {
        callbacks.onClone(this.currentCreature);
      } else if (this.preserved) {
        callbacks.onReviveGenome(this.preserved.genome, this.preserved.speciesName);
      }
    });
    this.mutateBtn.addEventListener('click', () => {
      if (this.currentCreature) callbacks.onMutate(this.currentCreature);
    });
    this.sculptBtn.addEventListener('click', () => {
      if (this.preserved && !this.inTrialMode) {
        callbacks.onOpenSculptor(this.preserved.genome, this.preserved.speciesName);
      }
    });
  }

  setTrialMode(inTrial: boolean): void {
    this.inTrialMode = inTrial;
    this.cloneBtn.disabled = inTrial;
    this.mutateBtn.disabled = inTrial || !this.currentCreature;
    this.sculptBtn.disabled = inTrial;
  }

  clearPreserved(): void {
    this.preserved = null;
    this.currentCreature = null;
    this.lastRenderedGenome = null;
    this.root.classList.add('hidden');
  }

  setFollowState(following: boolean): void {
    this.isFollowing = following;
    this.followBtn.classList.toggle('active', following);
    this.followBtn.textContent = following ? 'Following' : 'Follow';
  }

  update(
    speciesName: string,
    creature: Creature | null,
    timeSec: number,
    diurnalLight = 1,
    diurnalCycle = false
  ): void {
    this.currentCreature = creature;

    if (!creature && !this.preserved) {
      this.root.classList.add('hidden');
      return;
    }

    this.root.classList.remove('hidden');

    if (creature) {
      const spName = speciesName || 'Unknown species';
      this.preserved = {
        speciesName: spName,
        generation: creature.generation,
        genome: cloneGenome(creature.genome),
        age: creature.age,
        offspringCount: creature.offspringCount,
      };
      this.perishedBannerEl.classList.add('hidden');
      this.followBtn.disabled = false;
      this.cloneBtn.disabled = this.inTrialMode;
      this.mutateBtn.disabled = this.inTrialMode;
      this.sculptBtn.disabled = this.inTrialMode;
      this.cloneBtn.textContent = 'Clone';

      const g = creature.genome;
      const guild = getTrophicGuild(g.trophic);
      const plan = getBodyPlanKind(g.bodyPlan);
      const planName = plan === 'medusa' ? 'medusa' : plan === 'pteropod' ? 'winged ray' : 'polychaete';
      const guildName =
        guild === 'phototroph' ? 'Phototroph' : guild === 'predator' ? 'Predator' : 'Omnivore';

      this.titleEl.textContent = spName;
      this.subtitleEl.textContent = `Generation ${creature.generation}, ${guildName} ${planName}`;

      const energyPct = Math.round(clamp((creature.energy / Math.max(1, creature.maxEnergy)) * 100, 0, 100));
      const healthPct = Math.round(clamp((creature.health / Math.max(1, creature.maxHealth)) * 100, 0, 100));
      this.energyFill.style.width = `${energyPct}%`;
      this.energyText.textContent = `${energyPct}%`;
      this.healthFill.style.width = `${healthPct}%`;
      this.healthText.textContent = `${healthPct}%`;

      const symSuffix = creature.symbiosisCount > 0 ? `, ${creature.symbiosisCount} cleanings` : '';
      this.vitalsEl.textContent = `Age ${Math.round(creature.age)}s, ${creature.offspringCount} young, ${Math.round(
        Math.hypot(creature.vx, creature.vy)
      )} μm/s${symSuffix}`;

      const behav = describeBehavior(creature, diurnalLight, diurnalCycle);
      this.behaviorEl.textContent = behav.label;
      this.behaviorEl.className = `behavior-pill ${behav.tone}`;

      if (this.lastRenderedGenome !== g) {
        this.renderGenomeDetails(g);
        this.lastRenderedGenome = g;
      }
      renderSpecimenPortrait(this.portraitCanvas, g, timeSec);
      this.drawSensoryStrip(creature);
      this.drawConnectome(g, creature.brainState, creature.lastInputs, creature.lastOutputs);
      this.setFollowState(this.isFollowing);
    } else if (this.preserved) {
      // Preserved snapshot when an inspected specimen dies — keeps Collect & Revive accessible!
      const p = this.preserved;
      this.behaviorEl.classList.add('hidden');
      this.perishedBannerEl.classList.remove('hidden');
      this.followBtn.disabled = true;
      this.cloneBtn.disabled = this.inTrialMode;
      this.mutateBtn.disabled = true;
      this.sculptBtn.disabled = this.inTrialMode;
      this.cloneBtn.textContent = 'Revive';
      this.energyFill.style.width = '0%';
      this.energyText.textContent = '0%';
      this.healthFill.style.width = '0%';
      this.healthText.textContent = '0%';
      this.vitalsEl.textContent = `Lived ${Math.round(p.age)}s, offspring ${p.offspringCount}`;
      if (this.lastRenderedGenome !== p.genome) {
        this.renderGenomeDetails(p.genome);
        this.lastRenderedGenome = p.genome;
      }
      renderSpecimenPortrait(this.portraitCanvas, p.genome, 0);
      this.drawSensoryStrip(null);
      this.drawConnectome(
        p.genome,
        this.zeroHidden.subarray(0, p.genome.brain.hiddenCount),
        this.zeroInputs,
        this.zeroOutputs
      );
    }
  }

  private renderGenomeDetails(g: Genome): void {
    this.brainMetaEl.textContent = `${BRAIN_INPUTS} sensors, ${g.brain.hiddenCount} recurrent, ${BRAIN_OUTPUTS} motors`;
    const osmotic = computeOsmoticNiche(g);
    this.voiceMetaEl.textContent = `${osmotic.label} ${osmotic.optimalPsu} PSU · ${formatCallLabel(g)}`;
    const prefC = Math.round(4 + g.preferredTemp * 44);
    this.traitsEl.innerHTML = [
      this.renderTrait('Segments', `${g.segmentCount}`, (g.segmentCount - 2) / 5),
      this.renderTrait('Flagellum', `${Math.round(g.flagellumLength * 100)}%`, g.flagellumLength / 1.5),
      this.renderTrait('Cilia', `${Math.round(g.ciliaDensity * 100)}%`, g.ciliaDensity),
      this.renderTrait('Spine armor', `${Math.round(g.spineArmor * 100)}%`, g.spineArmor),
      this.renderTrait('Sight range', `${Math.round(g.eyeRange)} μm`, (g.eyeRange - 45) / 175),
      this.renderTrait('Thermal opt.', `${prefC} °C`, g.preferredTemp),
    ].join('');
  }

  private renderTrait(label: string, valText: string, frac: number): string {
    const pct = Math.round(clamp(frac, 0, 1) * 100);
    return `
      <div class="trait-item">
        <div class="trait-row">
          <span>${label}</span>
          <span class="num">${valText}</span>
        </div>
        <div class="trait-bar"><div class="trait-fill" style="width:${pct}%"></div></div>
      </div>
    `;
  }

  /** Live Creature's-Eye Sensory Horizon Strip (stereo visual cones, chemotaxis gradient, thermal comfort). */
  private drawSensoryStrip(c: Creature | null): void {
    const ctx = this.sensoryCanvas.getContext('2d');
    if (!ctx) return;
    const scale = 2;
    const w = this.sensoryCanvas.width / scale;
    const h = this.sensoryCanvas.height / scale;

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(6, 16, 24, 0.94)';
    ctx.fillRect(0, 0, w, h);

    if (!c) {
      ctx.fillStyle = 'rgba(233, 229, 218, 0.35)';
      ctx.font = '9.5px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No active sensory input', w * 0.5, h * 0.5);
      return;
    }

    // Left eye (0..82) | Center nose/scent (82..230) | Right eye (230..312)
    const drawEyeHalf = (x: number, width: number, food: number, threat: number, label: string) => {
      if (food > 0.02) {
        const g = ctx.createLinearGradient(x, 0, x + width, 0);
        g.addColorStop(0, `rgba(88, 201, 185, ${(food * 0.56).toFixed(3)})`);
        g.addColorStop(1, `rgba(88, 201, 185, ${(food * 0.16).toFixed(3)})`);
        ctx.fillStyle = g;
        ctx.fillRect(x, 0, width, h);
      }
      if (threat > 0.02) {
        ctx.fillStyle = `rgba(223, 108, 92, ${(threat * 0.58).toFixed(3)})`;
        ctx.fillRect(x, 0, width, h);
      }
      // Subtle baseline reticle tick so eyes always read as active optical fields
      ctx.strokeStyle = 'rgba(233, 229, 218, 0.12)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x + 8, h * 0.5);
      ctx.lineTo(x + 18, h * 0.5);
      ctx.moveTo(x + width - 18, h * 0.5);
      ctx.lineTo(x + width - 8, h * 0.5);
      ctx.stroke();

      ctx.fillStyle = 'rgba(233, 229, 218, 0.7)';
      ctx.font = '8.5px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + width * 0.5, h * 0.5);
    };

    drawEyeHalf(0, 80, c.visionLeftFood, c.visionLeftThreat, 'L eye');
    drawEyeHalf(w - 80, 80, c.visionRightFood, c.visionRightThreat, 'R eye');

    ctx.strokeStyle = 'rgba(233, 229, 218, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(80, 3);
    ctx.lineTo(80, h - 3);
    ctx.moveTo(w - 80, 3);
    ctx.lineTo(w - 80, h - 3);
    ctx.stroke();

    // Center telemetry: nutrient scent bar + balanced vertical temperature text
    const midX = w * 0.5;
    const gradN = c.lastInputs[5];
    const arrowDx = gradN * 28;
    ctx.strokeStyle = 'rgba(233, 229, 218, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(midX - 30, h * 0.3);
    ctx.lineTo(midX + 30, h * 0.3);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(88, 201, 185, 0.9)';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(midX, h * 0.3);
    ctx.lineTo(midX + arrowDx, h * 0.3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(88, 201, 185, 0.96)';
    ctx.beginPath();
    ctx.arc(midX + arrowDx, h * 0.3, 2.2, 0, Math.PI * 2);
    ctx.fill();

    const curC = Math.round(4 + c.localTemp * 44);
    const optC = Math.round(4 + c.genome.preferredTemp * 44);
    const comfort = c.lastInputs[9];
    ctx.fillStyle = comfort > 0.2 ? 'rgba(233, 229, 218, 0.82)' : 'rgba(229, 169, 76, 0.92)';
    ctx.font = '8.5px "SF Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Scent · ${curC}°C / ${optC}°C`, midX, h * 0.72);
  }

  /** Crisp 2x-Retina live firing CTRNN connectome graph with zero label clipping. */
  private drawConnectome(
    g: Genome,
    brainState: Float32Array,
    lastInputs: Float32Array,
    lastOutputs: Float32Array
  ): void {
    const ctx = this.brainCanvas.getContext('2d');
    if (!ctx) return;

    const scale = 2; // 624x328 backing rendered into 312x164 CSS pixels
    const w = this.brainCanvas.width / scale;
    const h = this.brainCanvas.height / scale;

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, 'rgba(6, 16, 24, 0.94)');
    bg.addColorStop(1, 'rgba(10, 24, 34, 0.94)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const brain = g.brain;
    const hCount = brain.hiddenCount;

    // Carefully proportioned columns so both left sensor labels & right motor labels fit cleanly
    const inX = 94;
    const hidX = 152;
    const outX = 208;

    const inPos: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < BRAIN_INPUTS; i++) {
      inPos.push({ x: inX, y: 11 + (i / (BRAIN_INPUTS - 1)) * (h - 22) });
    }
    const hidPos: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < hCount; i++) {
      hidPos.push({ x: hidX, y: 18 + (i / Math.max(1, hCount - 1)) * (h - 36) });
    }
    const outPos: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < BRAIN_OUTPUTS; i++) {
      outPos.push({ x: outX, y: 24 + (i / (BRAIN_OUTPUTS - 1)) * (h - 48) });
    }

    // Input -> hidden synapses
    ctx.lineWidth = 0.85;
    for (let hi = 0; hi < hCount; hi++) {
      for (let ji = 0; ji < BRAIN_INPUTS; ji++) {
        const wt = brain.wIn[hi * BRAIN_INPUTS + ji];
        if (Math.abs(wt) < 0.36) continue;
        const signal = Math.abs(lastInputs[ji] * wt);
        const alpha = clamp(0.08 + signal * 0.42, 0.08, 0.84);
        ctx.strokeStyle =
          wt > 0
            ? `rgba(88, 201, 185, ${alpha.toFixed(3)})`
            : `rgba(223, 108, 92, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(inPos[ji].x, inPos[ji].y);
        ctx.lineTo(hidPos[hi].x, hidPos[hi].y);
        ctx.stroke();
      }
    }

    // Recurrent arcs between hidden units
    for (let a = 0; a < hCount; a++) {
      for (let b = 0; b < hCount; b++) {
        const wt = brain.wRec[a * hCount + b];
        if (Math.abs(wt) < 0.34) continue;
        const alpha = clamp(0.12 + Math.abs(Math.tanh(brainState[b]) * wt) * 0.38, 0.1, 0.65);
        ctx.strokeStyle =
          wt > 0
            ? `rgba(229, 169, 76, ${alpha.toFixed(3)})`
            : `rgba(170, 130, 210, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        const midY = (hidPos[a].y + hidPos[b].y) * 0.5;
        ctx.moveTo(hidPos[a].x, hidPos[a].y);
        ctx.quadraticCurveTo(hidX + (a < b ? 15 : -15), midY, hidPos[b].x, hidPos[b].y);
        ctx.stroke();
      }
    }

    // Hidden -> motor output synapses
    for (let oi = 0; oi < BRAIN_OUTPUTS; oi++) {
      for (let hi = 0; hi < hCount; hi++) {
        const wt = brain.wOut[oi * hCount + hi];
        if (Math.abs(wt) < 0.28) continue;
        const act = Math.tanh(brainState[hi]);
        const alpha = clamp(0.12 + Math.abs(act * wt) * 0.55, 0.1, 0.9);
        ctx.strokeStyle =
          wt > 0
            ? `rgba(88, 201, 185, ${alpha.toFixed(3)})`
            : `rgba(223, 108, 92, ${alpha.toFixed(3)})`;
        ctx.lineWidth = clamp(Math.abs(wt) * 0.8, 0.65, 1.9);
        ctx.beginPath();
        ctx.moveTo(hidPos[hi].x, hidPos[hi].y);
        ctx.lineTo(outPos[oi].x, outPos[oi].y);
        ctx.stroke();
      }
    }

    const drawNode = (x: number, y: number, val: number, r: number) => {
      const mag = clamp(Math.abs(val), 0, 1);
      ctx.fillStyle =
        val >= 0
          ? `rgba(88, 201, 185, ${(0.25 + mag * 0.75).toFixed(3)})`
          : `rgba(223, 108, 92, ${(0.25 + mag * 0.75).toFixed(3)})`;
      ctx.strokeStyle = 'rgba(233, 229, 218, 0.58)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };

    ctx.font = '8.8px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (let i = 0; i < BRAIN_INPUTS; i++) {
      const v = lastInputs[i];
      drawNode(inPos[i].x, inPos[i].y, v, 3.0);
      ctx.fillStyle = Math.abs(v) > 0.2 ? 'rgba(233, 229, 218, 0.9)' : 'rgba(233, 229, 218, 0.52)';
      ctx.fillText(SENSOR_LABELS[i], inPos[i].x - 6, inPos[i].y);
    }

    for (let i = 0; i < hCount; i++) {
      const act = Math.tanh(brainState[i]);
      drawNode(hidPos[i].x, hidPos[i].y, act, 4.1);
    }

    ctx.textAlign = 'left';
    for (let i = 0; i < BRAIN_OUTPUTS; i++) {
      const v = lastOutputs[i];
      drawNode(outPos[i].x, outPos[i].y, v, 3.8);
      ctx.fillStyle = Math.abs(v) > 0.25 ? 'rgba(233, 229, 218, 0.94)' : 'rgba(233, 229, 218, 0.6)';
      ctx.fillText(MOTOR_LABELS[i], outPos[i].x + 7, outPos[i].y);
    }
  }
}

function describeBehavior(
  c: Creature,
  diurnalLight: number,
  diurnalCycle: boolean
): { label: string; tone: string } {
  if (c.symbiontPartnerId !== null && c.symbiosisGlow > 0.18) {
    return c.symbiontRole === 'cleaner'
      ? { label: 'Cleaning symbiosis (+energy)', tone: 'teal' }
      : { label: 'Receiving cleaning (+healing)', tone: 'amber' };
  }
  if (c.visionLeftThreat + c.visionRightThreat > 0.32) {
    return c.acousticState === 'alert' && c.acousticGlow > 0.25
      ? { label: 'Evading predator (sonar alert)', tone: 'warn' }
      : { label: 'Evading predator', tone: 'warn' };
  }
  if (c.courtshipTargetId !== null) {
    return { label: 'Bioluminescent courtship', tone: 'amber' };
  }
  if (c.acousticState === 'ping' && c.acousticGlow > 0.28) {
    return c.genome.trophic >= 0.62
      ? { label: 'Echolocating prey', tone: 'teal' }
      : { label: 'Emitting acoustic call', tone: 'teal' };
  }
  if (c.acousticState === 'chorus' && c.acousticGlow > 0.22) {
    return { label: 'Acoustic-bioluminescent chorus', tone: 'teal' };
  }
  if (c.visionLeftFood + c.visionRightFood > 0.25 && c.genome.trophic > 0.5) {
    return { label: 'Pursuing prey', tone: 'warn' };
  }
  if (c.draftingFactor > 0.26) {
    return {
      label: `Drafting slipstream (−${Math.round(c.draftingFactor * 24)}% drag)`,
      tone: 'teal',
    };
  }
  if (c.localTemp > 0.42 && c.genome.preferredTemp > 0.45) {
    return { label: 'Vent chemosynthesis', tone: 'amber' };
  }
  if (c.localNutrient > 0.5 && c.genome.trophic < 0.68) {
    return { label: 'Grazing nutrient plume', tone: 'teal' };
  }
  if (
    diurnalCycle &&
    c.genome.preferredTemp < 0.55 &&
    c.genome.trophic < 0.65 &&
    c.genome.photophore >= 0.42
  ) {
    if (diurnalLight >= 0.72 && c.y < 520) {
      return { label: 'Descending to twilight refuge', tone: 'teal' };
    }
    if (diurnalLight <= 0.58 && c.y > 320) {
      return { label: 'Ascending in dusk migration', tone: 'amber' };
    }
  }
  if (c.lastOutputs[2] > 0.35) {
    return { label: 'Burst propulsion', tone: 'neutral' };
  }
  return { label: 'Pelagic cruising', tone: 'neutral' };
}
