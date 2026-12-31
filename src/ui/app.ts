import { PelagosWorld } from '../sim/world';
import { SCENARIOS, getScenarioById } from '../sim/scenarios';
import {
  ArchetypeId,
  Clade,
  Creature,
  Genome,
  OpticalMode,
  SavedSpecimen,
  ToolId,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  WorldSnapshotV1,
} from '../sim/types';
import { createArchetypeGenome, decodeDNA } from '../sim/genome';
import { PRNG } from '../sim/prng';
import { Camera } from '../render/camera';
import { WebGLFluidRenderer } from '../render/webglFluid';
import { OrganismRenderer, OverlayState } from '../render/organismRenderer';
import { captureSpecimenPlate } from '../render/plateCapture';
import { ClipRecorder } from '../render/clipRecorder';
import { HydrophoneAudio } from '../audio/hydrophone';
import { SpecimenInspector } from './inspector';
import { ObservatoryDrawer } from './observatory';
import { GenomeLab } from './genomeLab';
import { createSavedSpecimen, loadSpecimenJar, saveSpecimenJar } from './jarStorage';

/**
 * Top-level Pelagos interactive microscopy studio controller.
 * Coordinates simulation stepping, chunked fast-forward leaps, WebGL2 fluid optics,
 * Canvas2D articulated organism overlay, wet-lab tools, Genome Sculptor, audio synthesis, and UI panels.
 */
export class PelagosApp {
  private world: PelagosWorld;
  private camera: Camera;
  private fluidRenderer: WebGLFluidRenderer;
  private organismRenderer: OrganismRenderer;
  private audio: HydrophoneAudio;
  private clipRecorder: ClipRecorder;
  private inspector: SpecimenInspector;
  private observatory: ObservatoryDrawer;
  private genomeLab: GenomeLab;

  private stageEl: HTMLElement;
  private fluidCanvas: HTMLCanvasElement;
  private organismCanvas: HTMLCanvasElement;

  private scenarioSelect!: HTMLSelectElement;
  private censusEl!: HTMLElement;
  private statusToastEl!: HTMLElement;
  private bulletinEl!: HTMLButtonElement;
  private guideBackdropEl!: HTMLElement;
  private toolSubbarEl!: HTMLElement;
  private pauseBtn!: HTMLButtonElement;
  private jumpBtn!: HTMLButtonElement;
  private audioBtn!: HTMLButtonElement;
  private audioScopeCanvas!: HTMLCanvasElement;
  private trailsBtn!: HTMLButtonElement;
  private clipBtn: HTMLButtonElement | null = null;
  private guideBtn!: HTMLButtonElement;
  private obsBtn!: HTMLButtonElement;

  private mode: OpticalMode = 'darkfield';
  private activeTool: ToolId = 'observe';
  private rockEraseMode = false;
  private showTrails = false;
  private spawnArchetype: ArchetypeId = 'grazer';

  private selectedCreatureId: number | null = null;
  private followSelected = false;
  private highlightSpeciesId: number | null = null;

  private paused = false;
  private simSpeed = 1;
  private jumpingTicksRemaining = 0;

  private isPointerDown = false;
  private isPanning = false;
  private spaceHeld = false;
  private spaceUsedForPan = false;
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private navKeys = new Set<string>();
  private jetDragStart: { x: number; y: number } | null = null;
  private lastScreenX = 0;
  private lastScreenY = 0;
  private lastWorldX = 0;
  private lastWorldY = 0;
  private cursorWorldX = WORLD_WIDTH * 0.5;
  private cursorWorldY = WORLD_HEIGHT * 0.5;
  private cursorInCanvas = false;

  private jar: SavedSpecimen[] = [];
  private toastTimer: number | null = null;
  private bulletinTimer: number | null = null;
  private lastBulletinTick = -1;
  private lastBulletinSpeciesId: number | null = null;
  private guideOpen = false;
  private lastFrameMs = performance.now();
  private simAccumulator = 0;
  private frameCounter = 0;
  private uiRng = new PRNG(987654321);
  private scopeBuf = new Uint8Array(64);

  constructor(mount: HTMLElement) {
    this.world = new PelagosWorld();
    this.world.loadScenario(SCENARIOS[0]);
    this.camera = new Camera();
    this.audio = new HydrophoneAudio();
    this.clipRecorder = new ClipRecorder();
    this.jar = loadSpecimenJar();

    mount.innerHTML = '';
    mount.className = 'pelagos-root';

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'stage';

    this.fluidCanvas = document.createElement('canvas');
    this.fluidCanvas.className = 'fluid-canvas';

    this.organismCanvas = document.createElement('canvas');
    this.organismCanvas.className = 'organism-canvas';
    this.organismCanvas.setAttribute('role', 'img');
    this.organismCanvas.setAttribute(
      'aria-label',
      'Pelagos living fluid ecosystem specimen tank. Click any organism to inspect its neural network.'
    );

    this.stageEl.append(this.fluidCanvas, this.organismCanvas);
    mount.append(this.stageEl);

    this.fluidRenderer = new WebGLFluidRenderer(
      this.fluidCanvas,
      this.world.fluid.cols,
      this.world.fluid.rows
    );
    this.organismRenderer = new OrganismRenderer(this.organismCanvas);

    // Interactive Genome Sculptor modal
    this.genomeLab = new GenomeLab({
      onRelease: (genome, count, label) => {
        let lastCreated: Creature | null = null;
        for (let i = 0; i < count; i++) {
          const x = this.camera.x + this.uiRng.range(-85, 85);
          const y = this.camera.y + this.uiRng.range(-65, 65);
          const c = this.world.spawnGenome(genome, x, y, i === 0 ? label : undefined);
          if (c) lastCreated = c;
        }
        if (lastCreated) {
          this.selectedCreatureId = lastCreated.id;
          this.showToast(`Released ${count} × ${label}`);
        } else {
          this.showToast('Move camera over open water to release specimen');
        }
      },
      onSaveToJar: (genome, label) => {
        this.collectGenome(genome, label, this.world.maxGeneration);
      },
      onClose: () => {},
    });

    // Floating Specimen Inspector
    this.inspector = new SpecimenInspector({
      onClose: () => {
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.inspector.setFollowState(false);
      },
      onToggleFollow: () => {
        this.followSelected = !this.followSelected;
        this.inspector.setFollowState(this.followSelected);
        if (this.followSelected && this.selectedCreatureId !== null) {
          const c = this.world.getCreatureById(this.selectedCreatureId);
          if (c) this.camera.focusOn(c.x, c.y, Math.max(this.camera.targetZoom, 1.9));
        }
      },
      onCollect: (genome, speciesName, generation) => this.collectGenome(genome, speciesName, generation),
      onClone: (c) => {
        const clone = this.world.cloneCreature(c.id);
        if (clone) this.showToast(`Cloned ${this.world.taxonomy.getSpeciesName(clone.speciesId)}`);
      },
      onReviveGenome: (genome, speciesName) => {
        const x = this.camera.x + this.uiRng.range(-70, 70);
        const y = this.camera.y + this.uiRng.range(-50, 50);
        const revived = this.world.spawnGenome(genome, x, y, `${speciesName} revival`);
        if (revived) {
          this.selectedCreatureId = revived.id;
          this.showToast(`Revived ${speciesName}`);
        }
      },
      onMutate: (c) => {
        if (this.world.mutateCreatureById(c.id)) {
          this.showToast(`Induced mutation in ${this.world.taxonomy.getSpeciesName(c.speciesId)}`);
        }
      },
      onOpenSculptor: (genome, speciesName) => {
        this.genomeLab.open(genome, speciesName);
      },
    });

    // Collapsible Evolutionary Observatory Drawer
    this.observatory = new ObservatoryDrawer({
      onClose: () => {
        this.obsBtn.classList.remove('active');
      },
      onHighlightSpecies: (spId) => {
        this.highlightSpeciesId = spId;
      },
      onFocusCreature: (id) => {
        const c = this.world.getCreatureById(id);
        if (c) {
          this.selectedCreatureId = c.id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(c.x, c.y, Math.max(1.85, this.camera.targetZoom));
        }
      },
      onFocusSpeciesMember: (speciesId) => {
        const member = this.world.creatures.find((c) => c.speciesId === speciesId);
        if (member) {
          this.selectedCreatureId = member.id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(member.x, member.y, Math.max(1.9, this.camera.targetZoom));
        }
      },
      onReviveClade: (cladeId) => {
        const pt = this.findOpenWaterNear(this.camera.x, this.camera.y);
        if (!pt) {
          this.showToast('Pan camera over open water to revive fossil');
          return;
        }
        const revived = this.world.reviveClade(cladeId, pt.x, pt.y);
        if (revived) {
          this.selectedCreatureId = revived.id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(revived.x, revived.y, Math.max(1.8, this.camera.targetZoom));
          this.showToast(`Revived ${this.world.taxonomy.getSpeciesName(cladeId)}`);
        }
      },
      onCollectClade: (clade: Clade) => {
        this.collectGenome(clade.founderGenome, clade.name, clade.peakGeneration);
      },
      onSculptClade: (clade: Clade) => {
        this.genomeLab.open(clade.founderGenome, clade.name);
      },
      onOpenSculptor: () => {
        this.genomeLab.open();
      },
      onExportWorld: () => this.exportBiosphereFile(),
      onImportWorldFile: (file) => void this.importBiosphereFile(file),
      onCapturePlate: () => this.handleCapturePlate(),
      onSelectScenario: (id) => this.loadScenario(id),
      onSpawnSpecimen: (sp) => this.releaseFromJar(sp),
      onDeleteSpecimen: (id) => {
        this.jar = this.jar.filter((s) => s.id !== id);
        saveSpecimenJar(this.jar);
        this.observatory.markJarDirty();
        this.observatory.update(this.world, this.jar, true);
      },
      onImportDNA: (code) => {
        try {
          const g = decodeDNA(code);
          const item = createSavedSpecimen(g, 'Imported specimen', 1, 'Imported');
          this.jar.unshift(item);
          saveSpecimenJar(this.jar);
          this.observatory.markJarDirty();
          this.observatory.update(this.world, this.jar, true);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : 'Invalid DNA' };
        }
      },
      onSpliceRelease: (genome, label) => {
        const cx = this.camera.x + this.uiRng.range(-70, 70);
        const cy = this.camera.y + this.uiRng.range(-50, 50);
        const created = this.world.spawnGenome(genome, cx, cy, label);
        if (created) {
          this.selectedCreatureId = created.id;
          this.showToast(`Released ${label}`);
        }
      },
      onConfigChanged: () => {},
    });

    this.buildChrome(mount);
    mount.append(this.inspector.root, this.observatory.root, this.genomeLab.root);

    this.bindStageEvents();
    this.bindKeyboard();
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());

    this.syncActiveToolUI();
    this.loop(performance.now());
  }

  private buildChrome(mount: HTMLElement): void {
    const topBar = document.createElement('header');
    topBar.className = 'top-bar';

    const leftCluster = document.createElement('div');
    leftCluster.className = 'top-cluster left';
    const clipBtnHtml = ClipRecorder.isSupported()
      ? `<button class="subtle-btn rec-btn" data-act="clip" title="Record WebM microscope clip (V)">Clip</button>`
      : '';
    leftCluster.innerHTML = `
      <div class="brand-lockup">
        <span class="brand-name">Pelagos</span>
      </div>
      <div class="hairline-v"></div>
      <select id="scenario-select" name="scenario" class="scenario-select" aria-label="Select wet-lab experiment">
        ${SCENARIOS.map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}
      </select>
      <button class="subtle-btn" data-act="reset-scen" title="Restart scenario (R)">Restart</button>
      <button class="subtle-btn" data-act="trails" title="Toggle swimming motion ribbons (T)">Trails</button>
      <button class="subtle-btn" data-act="plate" title="Download specimen plate PNG (P)">Plate</button>
      ${clipBtnHtml}
      <button class="subtle-btn guide-btn" data-act="guide" title="Field guide and keyboard shortcuts (?)" aria-label="Field guide and shortcuts">?</button>
    `;

    const rightCluster = document.createElement('div');
    rightCluster.className = 'top-cluster right';
    rightCluster.innerHTML = `
      <div class="census-pill" data-ref="census"></div>
      <div class="segmented-bar" role="group" aria-label="Optical imaging mode">
        <button class="seg-btn active" data-mode="darkfield">Darkfield</button>
        <button class="seg-btn" data-mode="fluorescence">Fluorescence</button>
        <button class="seg-btn" data-mode="hydrodynamics">Flow</button>
        <button class="seg-btn" data-mode="thermal">Thermal</button>
      </div>
    `;

    topBar.append(leftCluster, rightCluster);

    this.statusToastEl = document.createElement('div');
    this.statusToastEl.className = 'toast hidden';

    this.bulletinEl = document.createElement('button');
    this.bulletinEl.className = 'bulletin-banner hidden';
    this.bulletinEl.type = 'button';
    this.bulletinEl.setAttribute('aria-live', 'polite');
    this.bulletinEl.addEventListener('click', () => {
      if (this.lastBulletinSpeciesId !== null) {
        const member = this.world.creatures.find((c) => c.speciesId === this.lastBulletinSpeciesId);
        if (member) {
          this.selectedCreatureId = member.id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(member.x, member.y, Math.max(1.85, this.camera.targetZoom));
        }
      }
      this.bulletinEl.classList.add('hidden');
    });

    this.guideBackdropEl = this.buildFieldGuideModal();

    const bottomDock = document.createElement('footer');
    bottomDock.className = 'bottom-dock';

    this.toolSubbarEl = document.createElement('div');
    this.toolSubbarEl.className = 'tool-subbar hidden';

    const dockRow = document.createElement('div');
    dockRow.className = 'dock-row';
    dockRow.innerHTML = `
      <div class="dock-group tools" role="group" aria-label="Wet-lab tools">
        <button class="dock-btn active" data-tool="observe" title="Inspect organism (1)">Inspect</button>
        <button class="dock-btn" data-tool="stir" title="Stir fluid currents (2)">Stir</button>
        <button class="dock-btn" data-tool="feed" title="Drop phytoplankton nutrients (3)">Feed</button>
        <button class="dock-btn" data-tool="rock" title="Sculpt or carve basalt reef (4)">Reef</button>
        <button class="dock-btn" data-tool="vent" title="Place or remove hydrothermal vent (5)">Vent</button>
        <button class="dock-btn" data-tool="jet" title="Drag to aim a persistent current jet (6)">Jet</button>
        <button class="dock-btn" data-tool="mutagen" title="Emit UV mutagenesis wave (7)">Mutagen</button>
        <button class="dock-btn" data-tool="spawn" title="Introduce or sculpt organism (8)">Spawn</button>
      </div>
      <div class="hairline-v"></div>
      <div class="dock-group time" role="group" aria-label="Time controls">
        <button class="dock-btn" data-act="pause" title="Pause or resume (Space)">Pause</button>
        <button class="dock-btn speed active" data-speed="1">1×</button>
        <button class="dock-btn speed" data-speed="2">2×</button>
        <button class="dock-btn speed" data-speed="4">4×</button>
        <button class="dock-btn speed" data-speed="8">8×</button>
        <button class="dock-btn accent" data-act="jump" title="Fast-forward 500 simulation ticks">+500 ticks</button>
      </div>
      <div class="hairline-v"></div>
      <div class="dock-group panels">
        <button class="dock-btn audio-btn" data-act="audio" title="Toggle underwater hydrophone audio (M)">
          <span data-ref="audio-label">Sound off</span>
          <canvas class="audio-scope hidden" width="38" height="14"></canvas>
        </button>
        <button class="dock-btn" data-act="observatory" title="Open evolutionary observatory (O)">Observatory</button>
      </div>
    `;

    bottomDock.append(this.toolSubbarEl, dockRow);
    mount.append(topBar, this.statusToastEl, this.bulletinEl, this.guideBackdropEl, bottomDock);

    this.scenarioSelect = topBar.querySelector('.scenario-select')!;
    this.censusEl = topBar.querySelector('[data-ref="census"]')!;
    this.trailsBtn = topBar.querySelector('[data-act="trails"]')!;
    this.clipBtn = topBar.querySelector('[data-act="clip"]');
    this.guideBtn = topBar.querySelector('[data-act="guide"]')!;
    this.pauseBtn = dockRow.querySelector('[data-act="pause"]')!;
    this.jumpBtn = dockRow.querySelector('[data-act="jump"]')!;
    this.audioBtn = dockRow.querySelector('[data-act="audio"]')!;
    this.audioScopeCanvas = dockRow.querySelector('.audio-scope')!;
    this.obsBtn = dockRow.querySelector('[data-act="observatory"]')!;

    this.scenarioSelect.addEventListener('change', () => {
      this.loadScenario(this.scenarioSelect.value);
    });
    topBar.querySelector('[data-act="reset-scen"]')!.addEventListener('click', () => {
      this.loadScenario(this.world.scenarioId);
    });
    this.trailsBtn.addEventListener('click', () => this.toggleTrails());
    topBar.querySelector('[data-act="plate"]')!.addEventListener('click', () => this.handleCapturePlate());
    this.clipBtn?.addEventListener('click', () => this.toggleClipRecording());
    topBar.querySelector('[data-act="guide"]')!.addEventListener('click', () => this.toggleFieldGuide());

    topBar.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setOpticalMode(btn.dataset.mode as OpticalMode);
      });
    });

    dockRow.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setTool(btn.dataset.tool as ToolId);
      });
    });

    this.pauseBtn.addEventListener('click', () => this.togglePause());

    dockRow.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setSpeed(Number(btn.dataset.speed));
      });
    });

    this.jumpBtn.addEventListener('click', () => {
      if (this.jumpingTicksRemaining > 0) return;
      this.jumpingTicksRemaining = 500;
      this.jumpBtn.classList.add('active');
      this.jumpBtn.textContent = 'Evolving…';
    });

    this.audioBtn.addEventListener('click', () => this.toggleAudio());

    this.obsBtn.addEventListener('click', () => {
      const next = !this.observatory.getOpen();
      this.observatory.setOpen(next);
      this.obsBtn.classList.toggle('active', next);
      if (next) this.observatory.update(this.world, this.jar, true);
    });
  }

  private setOpticalMode(mode: OpticalMode): void {
    this.mode = mode;
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
  }

  private toggleTrails(): void {
    this.showTrails = !this.showTrails;
    this.trailsBtn.classList.toggle('active', this.showTrails);
    this.showToast(this.showTrails ? 'Motion ribbons enabled' : 'Motion ribbons hidden');
  }

  private handleCapturePlate(): void {
    // Perform synchronous WebGL2 render so the drawing buffer is guaranteed fresh before compositing
    const dLight = this.world.getDiurnalLight();
    const sunW = this.world.config.sunlight * this.world.config.westSunlightMultiplier * dLight;
    const sunE = this.world.config.sunlight * this.world.config.eastSunlightMultiplier * dLight;
    this.fluidRenderer.render(this.world.fluid, this.camera, this.mode, performance.now() / 1000, sunW, sunE);

    const scen = getScenarioById(this.world.scenarioId);
    captureSpecimenPlate(this.fluidCanvas, this.organismCanvas, {
      scenarioName: scen.name,
      mode: this.mode,
      organisms: this.world.creatures.length,
      species: this.world.taxonomy.getLivingClades().length,
      generation: this.world.maxGeneration,
      magnification: this.camera.getMagnification(),
    });
    this.showToast('Saved darkfield specimen plate PNG');
  }

  private exportBiosphereFile(): void {
    const snap = this.world.exportSnapshot();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pelagos-${this.world.scenarioId}-gen${this.world.maxGeneration}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.showToast(`Saved biosphere (${snap.creatures.length} organisms)`);
  }

  private async importBiosphereFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WorldSnapshotV1;
      this.world.importSnapshot(parsed);
      this.scenarioSelect.value = getScenarioById(this.world.scenarioId).id;
      this.selectedCreatureId = null;
      this.followSelected = false;
      this.inspector.clearPreserved();
      this.observatory.markLabDirty();
      this.observatory.update(this.world, this.jar, true);
      this.showToast(`Loaded biosphere (${this.world.creatures.length} organisms, Gen ${this.world.maxGeneration})`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Could not load biosphere file');
    }
  }

  private setTool(tool: ToolId): void {
    this.activeTool = tool;
    this.jetDragStart = null;
    this.syncActiveToolUI();
  }

  private syncActiveToolUI(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === this.activeTool);
    });

    if (this.activeTool === 'rock') {
      this.toolSubbarEl.classList.remove('hidden');
      this.toolSubbarEl.innerHTML = `
        <span class="subbar-hint">Drag across the tank</span>
        <button class="sub-pill ${!this.rockEraseMode ? 'active' : ''}" data-rock="paint">Build basalt reef</button>
        <button class="sub-pill ${this.rockEraseMode ? 'active' : ''}" data-rock="erase">Carve channel</button>
      `;
      this.toolSubbarEl.querySelectorAll<HTMLButtonElement>('[data-rock]').forEach((b) => {
        b.addEventListener('click', () => {
          this.rockEraseMode = b.dataset.rock === 'erase';
          this.syncActiveToolUI();
        });
      });
    } else if (this.activeTool === 'spawn') {
      this.toolSubbarEl.classList.remove('hidden');
      const opts: Array<{ id: ArchetypeId; label: string }> = [
        { id: 'grazer', label: 'Polychaete' },
        { id: 'pteropod', label: 'Winged ray' },
        { id: 'medusa', label: 'Medusa' },
        { id: 'thermophile', label: 'Thermophile' },
        { id: 'predator', label: 'Predator' },
      ];
      this.toolSubbarEl.innerHTML = `
        ${opts
          .map(
            (o) =>
              `<button class="sub-pill ${this.spawnArchetype === o.id ? 'active' : ''}" data-arch="${o.id}">${o.label}</button>`
          )
          .join('')}
        <button class="sub-pill accent-pill" data-act="open-sculpt">Sculpt custom</button>
      `;
      this.toolSubbarEl.querySelectorAll<HTMLButtonElement>('[data-arch]').forEach((b) => {
        b.addEventListener('click', () => {
          this.spawnArchetype = b.dataset.arch as ArchetypeId;
          this.syncActiveToolUI();
        });
      });
      this.toolSubbarEl.querySelector('[data-act="open-sculpt"]')?.addEventListener('click', () => {
        this.genomeLab.open();
      });
    } else if (this.activeTool === 'vent') {
      this.toolSubbarEl.classList.remove('hidden');
      this.toolSubbarEl.innerHTML = `<span class="subbar-hint">Click open water to place a hydrothermal chimney, or click an existing vent to remove it</span>`;
    } else if (this.activeTool === 'jet') {
      this.toolSubbarEl.classList.remove('hidden');
      this.toolSubbarEl.innerHTML = `<span class="subbar-hint">Drag to place and aim a directional current jet, or click an existing jet to remove it</span>`;
    } else if (this.activeTool === 'stir') {
      this.toolSubbarEl.classList.remove('hidden');
      this.toolSubbarEl.innerHTML = `<span class="subbar-hint">Drag to inject vortices and eddies into the Navier-Stokes fluid</span>`;
    } else if (this.activeTool === 'mutagen') {
      this.toolSubbarEl.classList.remove('hidden');
      this.toolSubbarEl.innerHTML = `<span class="subbar-hint">Click anywhere to trigger a localized UV mutagenesis burst</span>`;
    } else {
      this.toolSubbarEl.classList.add('hidden');
      this.toolSubbarEl.innerHTML = '';
    }

    this.organismCanvas.style.cursor =
      this.activeTool === 'observe' ? 'default' : this.activeTool === 'stir' ? 'grab' : 'crosshair';
  }

  private setSpeed(speed: number): void {
    this.simSpeed = speed;
    if (this.paused) {
      this.paused = false;
      this.pauseBtn.textContent = 'Pause';
      this.pauseBtn.classList.remove('active');
    }
    document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.speed) === speed);
    });
  }

  private togglePause(): void {
    this.paused = !this.paused;
    this.pauseBtn.textContent = this.paused ? 'Resume' : 'Pause';
    this.pauseBtn.classList.toggle('active', this.paused);
  }

  private toggleAudio(): void {
    const on = this.audio.toggle();
    this.audioBtn.classList.toggle('active', on);
    const label = this.audioBtn.querySelector('[data-ref="audio-label"]');
    if (label) label.textContent = on ? 'Hydrophone' : 'Sound off';
    this.audioScopeCanvas.classList.toggle('hidden', !on);
    this.showToast(on ? 'Underwater hydrophone active' : 'Audio muted');
  }

  private loadScenario(id: string): void {
    const scenario = getScenarioById(id);
    this.world.loadScenario(scenario);
    this.scenarioSelect.value = scenario.id;
    this.selectedCreatureId = null;
    this.followSelected = false;
    this.inspector.clearPreserved();
    this.highlightSpeciesId = null;
    this.lastBulletinTick = -1;
    this.bulletinEl.classList.add('hidden');
    this.jumpingTicksRemaining = 0;
    this.jumpBtn.classList.remove('active');
    this.jumpBtn.textContent = '+500 ticks';
    this.camera.resetView();
    this.observatory.markLabDirty();
    this.observatory.update(this.world, this.jar, true);
    this.showToast(`Loaded ${scenario.name}`);
  }

  private collectGenome(genome: Genome, spName: string, generation: number): void {
    const saved = createSavedSpecimen(genome, spName, generation);
    this.jar.unshift(saved);
    if (this.jar.length > 32) this.jar.length = 32;
    saveSpecimenJar(this.jar);
    this.observatory.markJarDirty();
    this.observatory.update(this.world, this.jar, true);
    this.showToast(`Collected ${spName} to specimen jar`);
  }

  private releaseFromJar(sp: SavedSpecimen): void {
    const x = this.camera.x + this.uiRng.range(-75, 75);
    const y = this.camera.y + this.uiRng.range(-55, 55);
    const created = this.world.spawnGenome(sp.genome, x, y, sp.speciesName);
    if (created) {
      this.selectedCreatureId = created.id;
      this.showToast(`Released ${sp.speciesName} into tank`);
    } else {
      this.showToast('Move camera over open water to release specimen');
    }
  }

  private findOpenWaterNear(wx: number, wy: number): { x: number; y: number } | null {
    for (let attempt = 0; attempt < 28; attempt++) {
      const r = attempt === 0 ? 0 : 18 + attempt * 8;
      const ang = this.uiRng.range(0, Math.PI * 2);
      const x = Math.max(40, Math.min(WORLD_WIDTH - 40, wx + Math.cos(ang) * r));
      const y = Math.max(40, Math.min(WORLD_HEIGHT - 40, wy + Math.sin(ang) * r));
      if (!this.world.fluid.isSolidWorld(x, y)) return { x, y };
    }
    return null;
  }

  private cycleSelectedSpecimen(dir: 1 | -1): void {
    const list = this.world.creatures;
    if (list.length === 0) return;
    const sorted = list.slice().sort((a, b) => a.id - b.id);
    const curIdx = sorted.findIndex((c) => c.id === this.selectedCreatureId);
    const nextIdx = curIdx < 0 ? 0 : (curIdx + dir + sorted.length) % sorted.length;
    const chosen = sorted[nextIdx];
    this.selectedCreatureId = chosen.id;
    this.followSelected = true;
    this.inspector.setFollowState(true);
    this.camera.focusOn(chosen.x, chosen.y, Math.max(1.85, this.camera.targetZoom));
  }

  private toggleClipRecording(): void {
    if (!ClipRecorder.isSupported()) {
      this.showToast('Video clip recording is not supported in this browser');
      return;
    }
    if (this.clipRecorder.isRecording()) {
      this.clipRecorder.stop();
      return;
    }
    const base = `pelagos-${this.world.scenarioId}-gen${this.world.maxGeneration}`;
    const ok = this.clipRecorder.start(
      this.organismCanvas.width,
      this.organismCanvas.height,
      base,
      (saved) => {
        if (this.clipBtn) {
          this.clipBtn.classList.remove('recording');
          this.clipBtn.textContent = 'Clip';
        }
        this.showToast(saved ? 'Saved darkfield WebM clip' : 'Recording stopped');
      }
    );
    if (ok && this.clipBtn) {
      this.clipBtn.classList.add('recording');
      this.clipBtn.textContent = 'Rec 00s';
      this.showToast('Recording microscope clip (up to 12s)…');
    }
  }

  private toggleFieldGuide(force?: boolean): void {
    const next = force ?? !this.guideOpen;
    if (next === this.guideOpen) return;
    this.guideOpen = next;
    this.guideBackdropEl.classList.toggle('hidden', !this.guideOpen);
    if (this.guideOpen) {
      this.guideBackdropEl.querySelector<HTMLButtonElement>('[data-act="close-guide"]')?.focus();
    } else {
      this.guideBtn?.focus();
    }
  }

  private buildFieldGuideModal(): HTMLElement {
    const backdrop = document.createElement('div');
    backdrop.className = 'guide-backdrop hidden';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Pelagos field guide and shortcuts');
    backdrop.innerHTML = `
      <div class="guide-card">
        <div class="gl-header">
          <div>
            <h2 class="gl-title">Microscope field guide</h2>
            <p class="gl-sub">Keyboard navigation, touch gestures, and wet-lab optics</p>
          </div>
          <button class="icon-btn" data-act="close-guide" aria-label="Close field guide">×</button>
        </div>
        <div class="guide-grid">
          <div class="guide-col">
            <div class="guide-head">Stage and camera</div>
            <div class="guide-row"><kbd>Drag / WASD / Arrows</kbd><span>Pan optical stage</span></div>
            <div class="guide-row"><kbd>Scroll / + / −</kbd><span>Zoom objective (8×–46×)</span></div>
            <div class="guide-row"><kbd>Pinch (2 fingers)</kbd><span>Touch zoom and pan</span></div>
            <div class="guide-row"><kbd>Hold Space + Drag</kbd><span>Pan with any tool active</span></div>
            <div class="guide-row"><kbd>Double-click</kbd><span>Focus specimen or reset view</span></div>
            <div class="guide-row"><kbd>[ / ]</kbd><span>Cycle living specimens</span></div>
            <div class="guide-row"><kbd>F / 0</kbd><span>Follow specimen / reset view</span></div>
          </div>
          <div class="guide-col">
            <div class="guide-head">Instruments and lab</div>
            <div class="guide-row"><kbd>1 – 8</kbd><span>Switch wet-lab tools</span></div>
            <div class="guide-row"><kbd>Space</kbd><span>Pause or resume time</span></div>
            <div class="guide-row"><kbd>T</kbd><span>Bioluminescent motion ribbons</span></div>
            <div class="guide-row"><kbd>M</kbd><span>Spatial underwater hydrophone</span></div>
            <div class="guide-row"><kbd>O</kbd><span>Evolutionary observatory &amp; fossils</span></div>
            <div class="guide-row"><kbd>P / V</kbd><span>Capture PNG plate / WebM clip</span></div>
            <div class="guide-row"><kbd>R / ?</kbd><span>Restart scenario / toggle guide</span></div>
          </div>
        </div>
        <p class="obs-caption" style="padding: 0 16px 14px;">
          Tip: Open <strong>Observatory → Cladogram</strong> and click any living or extinct clade to view its Ernst Haeckel monograph and revive fossil DNA.
        </p>
      </div>
    `;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.toggleFieldGuide(false);
    });
    backdrop.querySelector('[data-act="close-guide"]')!.addEventListener('click', () => {
      this.toggleFieldGuide(false);
    });
    return backdrop;
  }

  private showBulletin(title: string, detail: string, speciesId?: number): void {
    this.lastBulletinSpeciesId = speciesId ?? null;
    this.bulletinEl.replaceChildren();
    const tag = document.createElement('span');
    tag.className = 'bulletin-tag';
    tag.textContent = title;
    const desc = document.createElement('span');
    desc.className = 'bulletin-detail';
    desc.textContent = detail;
    this.bulletinEl.append(tag, desc);
    this.bulletinEl.classList.remove('hidden');
    if (this.bulletinTimer !== null) window.clearTimeout(this.bulletinTimer);
    this.bulletinTimer = window.setTimeout(() => {
      this.bulletinEl.classList.add('hidden');
    }, 4800);
  }

  private showToast(msg: string): void {
    this.statusToastEl.textContent = msg;
    this.statusToastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.statusToastEl.classList.add('hidden');
    }, 2200);
  }

  private bindStageEvents(): void {
    const el = this.organismCanvas;

    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.activePointers.set(e.pointerId, { x: sx, y: sy });

      // Multi-touch pinch-zoom & two-finger pan (iPad & trackpad touch support)
      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        this.lastPinchMidX = (pts[0].x + pts[1].x) * 0.5;
        this.lastPinchMidY = (pts[0].y + pts[1].y) * 0.5;
        this.jetDragStart = null;
        this.isPanning = false;
        this.isPointerDown = false;
        this.followSelected = false;
        this.inspector.setFollowState(false);
        return;
      }

      const w = this.camera.screenToWorld(sx, sy);

      this.isPointerDown = true;
      this.lastScreenX = sx;
      this.lastScreenY = sy;
      this.lastWorldX = w.x;
      this.lastWorldY = w.y;
      this.cursorWorldX = w.x;
      this.cursorWorldY = w.y;

      if (e.button === 1 || this.spaceHeld || (e.button === 2 && this.activeTool !== 'rock')) {
        if (this.spaceHeld) this.spaceUsedForPan = true;
        this.isPanning = true;
        this.followSelected = false;
        this.inspector.setFollowState(false);
        el.style.cursor = 'grabbing';
        return;
      }

      if (this.activeTool === 'observe') {
        const hitPad = (e.pointerType === 'touch' ? 44 : 34) / this.camera.zoom;
        const hit = this.world.findCreatureAt(w.x, w.y, hitPad);
        if (hit) {
          this.selectedCreatureId = hit.id;
        } else {
          this.isPanning = true;
          this.followSelected = false;
          this.inspector.setFollowState(false);
        }
      } else if (this.activeTool === 'feed') {
        this.world.fluid.addNutrient(w.x, w.y, 0.95, 64);
        this.world.spawnDetritusCluster(w.x, w.y, 7, 36, 158, 12);
      } else if (this.activeTool === 'rock') {
        const erase = e.button === 2 || this.rockEraseMode;
        this.world.fluid.setSolidDisk(w.x, w.y, 28, !erase);
      } else if (this.activeTool === 'vent') {
        if (this.world.removeVentNear(w.x, w.y, 38)) {
          this.showToast('Removed hydrothermal vent');
        } else {
          this.world.addVent(w.x, w.y, 1.25, 54);
          this.showToast('Placed hydrothermal vent');
        }
      } else if (this.activeTool === 'jet') {
        if (this.world.removeJetNear(w.x, w.y, 34)) {
          this.jetDragStart = null;
          this.showToast('Removed current jet');
        } else {
          this.jetDragStart = { x: w.x, y: w.y };
        }
      } else if (this.activeTool === 'mutagen') {
        const n = this.world.applyMutagenPulse(w.x, w.y, 125);
        this.showToast(n > 0 ? `Mutated ${n} organism${n === 1 ? '' : 's'}` : 'UV pulse emitted');
      } else if (this.activeTool === 'spawn') {
        const g: Genome = createArchetypeGenome(this.spawnArchetype, this.uiRng);
        const created = this.world.spawnGenome(g, w.x, w.y);
        if (created) {
          this.selectedCreatureId = created.id;
        } else {
          this.showToast('Cannot spawn inside solid reef');
        }
      }
    });

    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: sx, y: sy });
      }

      if (this.activePointers.size >= 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        if (this.lastPinchDist > 0) {
          this.camera.panByScreen(midX - this.lastPinchMidX, midY - this.lastPinchMidY);
          const ratio = dist / this.lastPinchDist;
          if (Math.abs(ratio - 1) > 0.002) {
            this.camera.zoomAtScreen(ratio, midX, midY);
          }
        }
        this.lastPinchDist = dist;
        this.lastPinchMidX = midX;
        this.lastPinchMidY = midY;
        return;
      }

      const w = this.camera.screenToWorld(sx, sy);

      this.cursorInCanvas = e.pointerType !== 'touch';
      this.cursorWorldX = w.x;
      this.cursorWorldY = w.y;

      if (!this.isPointerDown) return;

      if (this.isPanning) {
        this.camera.panByScreen(sx - this.lastScreenX, sy - this.lastScreenY);
      } else if (this.activeTool === 'stir') {
        const dx = w.x - this.lastWorldX;
        const dy = w.y - this.lastWorldY;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.5) {
          this.world.fluid.addVelocityImpulse(w.x, w.y, dx * 7.5, dy * 7.5, 56);
          this.audio.notifyStir(dist * 12);
        }
      } else if (this.activeTool === 'feed') {
        this.world.fluid.addNutrient(w.x, w.y, 0.34, 58);
        if (Math.hypot(w.x - this.lastWorldX, w.y - this.lastWorldY) > 14) {
          this.world.spawnDetritusCluster(w.x, w.y, 2, 24, 158, 10);
        }
      } else if (this.activeTool === 'rock') {
        const erase = (e.buttons & 2) !== 0 || this.rockEraseMode;
        const dist = Math.hypot(w.x - this.lastWorldX, w.y - this.lastWorldY);
        const steps = Math.max(1, Math.ceil(dist / 10));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          this.world.fluid.setSolidDisk(
            this.lastWorldX + (w.x - this.lastWorldX) * t,
            this.lastWorldY + (w.y - this.lastWorldY) * t,
            28,
            !erase
          );
        }
      }

      this.lastScreenX = sx;
      this.lastScreenY = sy;
      this.lastWorldX = w.x;
      this.lastWorldY = w.y;
    });

    const endPointer = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.lastPinchDist = 0;
      }
      if (this.activeTool === 'jet' && this.jetDragStart && this.activePointers.size === 0) {
        const dx = this.cursorWorldX - this.jetDragStart.x;
        const dy = this.cursorWorldY - this.jetDragStart.y;
        const dist = Math.hypot(dx, dy);
        const angle = dist > 8 ? Math.atan2(dy, dx) : 0;
        const strength = dist > 8 ? Math.min(1.8, Math.max(0.65, dist / 65)) : 1.0;
        this.world.addJet(this.jetDragStart.x, this.jetDragStart.y, angle, strength, 54);
        this.jetDragStart = null;
        this.showToast('Placed directional current jet');
      }
      if (this.activePointers.size === 0) {
        this.isPointerDown = false;
        this.isPanning = false;
        this.syncActiveToolUI();
      }
    };
    el.addEventListener('pointerup', endPointer);
    el.addEventListener('pointercancel', endPointer);
    el.addEventListener('pointerleave', () => {
      this.cursorInCanvas = false;
      if (this.activePointers.size === 0) {
        this.jetDragStart = null;
        this.isPointerDown = false;
        this.isPanning = false;
      }
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0014);
        this.camera.zoomAtScreen(factor, sx, sy);
      },
      { passive: false }
    );

    el.addEventListener('dblclick', (e) => {
      if (this.activeTool !== 'observe') return;
      const rect = el.getBoundingClientRect();
      const w = this.camera.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = this.world.findCreatureAt(w.x, w.y, 32 / this.camera.zoom);
      if (hit) {
        this.selectedCreatureId = hit.id;
        this.followSelected = true;
        this.inspector.setFollowState(true);
        this.camera.focusOn(hit.x, hit.y, 2.3);
      } else {
        this.followSelected = false;
        this.inspector.setFollowState(false);
        this.camera.resetView();
      }
    });
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) {
          this.spaceHeld = true;
          this.spaceUsedForPan = false;
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (
        key === 'arrowup' ||
        key === 'arrowdown' ||
        key === 'arrowleft' ||
        key === 'arrowright' ||
        key === 'w' ||
        key === 'a' ||
        key === 's' ||
        key === 'd'
      ) {
        this.navKeys.add(key);
        this.followSelected = false;
        this.inspector.setFollowState(false);
        return;
      }

      if (key === '=' || key === '+') {
        this.camera.zoomAtScreen(1.22, this.camera.viewWidth * 0.5, this.camera.viewHeight * 0.5);
        return;
      }
      if (key === '-' || key === '_') {
        this.camera.zoomAtScreen(1 / 1.22, this.camera.viewWidth * 0.5, this.camera.viewHeight * 0.5);
        return;
      }
      if (key === ']') {
        this.cycleSelectedSpecimen(1);
        return;
      }
      if (key === '[') {
        this.cycleSelectedSpecimen(-1);
        return;
      }

      if (key === '1') this.setTool('observe');
      else if (key === '2') this.setTool('stir');
      else if (key === '3') this.setTool('feed');
      else if (key === '4') this.setTool('rock');
      else if (key === '5') this.setTool('vent');
      else if (key === '6') this.setTool('jet');
      else if (key === '7') this.setTool('mutagen');
      else if (key === '8') this.setTool('spawn');
      else if (key === 't') this.toggleTrails();
      else if (key === 'p') this.handleCapturePlate();
      else if (key === 'v') this.toggleClipRecording();
      else if (key === '?' || key === 'h') this.toggleFieldGuide();
      else if (key === 'o') {
        const next = !this.observatory.getOpen();
        this.observatory.setOpen(next);
        this.obsBtn.classList.toggle('active', next);
        if (next) this.observatory.update(this.world, this.jar, true);
      } else if (key === 'm') {
        this.toggleAudio();
      } else if (key === 'f' && this.selectedCreatureId !== null) {
        this.followSelected = !this.followSelected;
        this.inspector.setFollowState(this.followSelected);
      } else if (key === 'r') {
        this.loadScenario(this.world.scenarioId);
      } else if (key === '0') {
        this.followSelected = false;
        this.inspector.setFollowState(false);
        this.camera.resetView();
      } else if (key === 'escape') {
        if (this.guideOpen) {
          this.toggleFieldGuide(false);
          return;
        }
        if (this.genomeLab.getOpen()) {
          this.genomeLab.close();
          return;
        }
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.highlightSpeciesId = null;
        this.inspector.clearPreserved();
        this.inspector.setFollowState(false);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        if (this.spaceHeld && !this.spaceUsedForPan) {
          this.togglePause();
        }
        this.spaceHeld = false;
        this.spaceUsedForPan = false;
        return;
      }
      this.navKeys.delete(e.key.toLowerCase());
    });

    window.addEventListener('blur', () => {
      this.navKeys.clear();
      this.spaceHeld = false;
      this.spaceUsedForPan = false;
    });
  }

  private drawAudioScope(): void {
    if (!this.audio.isEnabled()) return;
    if (!this.audio.getWaveform(this.scopeBuf)) return;
    const ctx = this.audioScopeCanvas.getContext('2d');
    if (!ctx) return;
    const w = this.audioScopeCanvas.width;
    const h = this.audioScopeCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#58c9b9';
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    const n = this.scopeBuf.length;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const dev = Math.max(-1, Math.min(1, ((this.scopeBuf[i] - 128) / 128) * 6.5));
      const y = dev * (h * 0.44) + h * 0.5;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private handleResize(): void {
    const w = this.stageEl.clientWidth || window.innerWidth;
    const h = this.stageEl.clientHeight || window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    this.camera.resize(w, h);
    this.fluidRenderer.resize(w, h, dpr);
    this.organismRenderer.resize(w, h, dpr);
  }

  private loop = (nowMs: number): void => {
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.frameCounter++;

    if (this.jumpingTicksRemaining > 0) {
      const budget = Math.min(18, this.jumpingTicksRemaining);
      for (let i = 0; i < budget; i++) {
        this.world.step();
      }
      this.jumpingTicksRemaining -= budget;
      this.world.drainEvents();
      if (this.jumpingTicksRemaining <= 0) {
        this.jumpBtn.classList.remove('active');
        this.jumpBtn.textContent = '+500 ticks';
        this.observatory.update(this.world, this.jar, true);
        this.showToast(`Advanced to generation ${this.world.maxGeneration}`);
      }
    } else if (!this.paused) {
      this.simAccumulator += rawDt * this.simSpeed;
      const stepDt = 1 / 30;
      let steps = 0;
      const maxSteps = Math.max(2, this.simSpeed * 2);
      while (this.simAccumulator >= stepDt && steps < maxSteps) {
        this.world.step(stepDt);
        this.simAccumulator -= stepDt;
        steps++;
      }
      if (steps === maxSteps) this.simAccumulator = 0;
    }

    let inspected: Creature | null = null;
    if (this.selectedCreatureId !== null) {
      inspected = this.world.getCreatureById(this.selectedCreatureId);
      if (!inspected) {
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.inspector.setFollowState(false);
      } else if (this.followSelected) {
        this.camera.focusOn(inspected.x, inspected.y);
      }
    }

    // Continuous keyboard stage panning (WASD / Arrow keys)
    if (this.navKeys.size > 0 && !this.guideOpen && !this.genomeLab.getOpen()) {
      let kx = 0;
      let ky = 0;
      if (this.navKeys.has('arrowleft') || this.navKeys.has('a')) kx += 1;
      if (this.navKeys.has('arrowright') || this.navKeys.has('d')) kx -= 1;
      if (this.navKeys.has('arrowup') || this.navKeys.has('w')) ky += 1;
      if (this.navKeys.has('arrowdown') || this.navKeys.has('s')) ky -= 1;
      if (kx !== 0 || ky !== 0) {
        const panPx = 460 * rawDt;
        this.camera.panByScreen(kx * panPx, ky * panPx);
      }
    }

    this.camera.update(rawDt);

    const dLight = this.world.getDiurnalLight();
    const sunW = this.world.config.sunlight * this.world.config.westSunlightMultiplier * dLight;
    const sunE = this.world.config.sunlight * this.world.config.eastSunlightMultiplier * dLight;
    this.fluidRenderer.render(this.world.fluid, this.camera, this.mode, nowMs / 1000, sunW, sunE);

    const overlay: OverlayState = {
      selectedCreatureId: this.selectedCreatureId,
      highlightSpeciesId: this.highlightSpeciesId,
      activeTool: this.activeTool,
      rockEraseMode: this.rockEraseMode,
      showTrails: this.showTrails,
      jetDragStart: this.jetDragStart,
      cursorWorldX: this.cursorWorldX,
      cursorWorldY: this.cursorWorldY,
      cursorInCanvas: this.cursorInCanvas,
      mode: this.mode,
    };
    this.organismRenderer.render(this.world, this.camera, overlay, this.paused ? 0 : rawDt);

    if (this.clipRecorder.isRecording()) {
      const scen = getScenarioById(this.world.scenarioId);
      this.clipRecorder.captureFrame(
        this.fluidCanvas,
        this.organismCanvas,
        `Pelagos — ${scen.name} · Gen ${this.world.maxGeneration} · ${this.camera.getMagnification()}×`,
        nowMs
      );
      if (this.clipBtn && this.frameCounter % 10 === 0) {
        const sec = Math.floor(this.clipRecorder.getElapsedSec(nowMs));
        this.clipBtn.textContent = `Rec ${String(sec).padStart(2, '0')}s`;
      }
    }

    const events = this.world.drainEvents();
    const vis = this.camera.getVisibleHalfExtents();
    this.audio.update(
      this.world.fluid.meanKineticEnergy,
      events,
      inspected,
      {
        camX: this.camera.x,
        camY: this.camera.y,
        visHalfW: vis.halfW,
        visHalfH: vis.halfH,
        zoom: this.camera.zoom,
      },
      this.world.vents,
      this.world.config.ventIntensity
    );
    this.drawAudioScope();

    // Surface newly detected macro-ecological naturalist bulletins unobtrusively
    const bul = this.world.latestBulletin;
    if (bul && bul.tick !== this.lastBulletinTick && this.jumpingTicksRemaining === 0) {
      this.lastBulletinTick = bul.tick;
      this.showBulletin(bul.title, bul.detail, bul.speciesId);
    }

    if (this.genomeLab.getOpen()) {
      this.genomeLab.render(nowMs / 1000);
    }

    if (this.frameCounter % 3 === 0) {
      this.inspector.update(this.world, inspected, nowMs / 1000);
    }
    if (this.frameCounter % 8 === 0) {
      const livingSpecies = this.world.taxonomy.getLivingClades().length;
      this.censusEl.innerHTML = `<span class="num">${this.world.creatures.length}</span> organisms &nbsp; <span class="num">${livingSpecies}</span> species &nbsp; Gen <span class="num">${this.world.maxGeneration}</span>`;
      this.observatory.update(this.world, this.jar, false);
    }

    requestAnimationFrame(this.loop);
  };
}
