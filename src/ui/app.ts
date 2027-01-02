import { SimClient } from '../sim/simClient';
import { SCENARIOS, getScenarioById } from '../sim/scenarios';
import { PUZZLES, getPuzzleById, getPuzzleIndex, isDailyPuzzleId } from '../sim/puzzles';
import { REEF_TEMPLATES } from '../sim/reefTemplates';
import {
  ArchetypeId,
  Clade,
  FLUID_COLS,
  FLUID_ROWS,
  Genome,
  OpticalMode,
  PuzzleStatePacket,
  ReefTemplateId,
  SavedSpecimen,
  ToolId,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  WorldSnapshotV1,
} from '../sim/types';
import { decodeDNA } from '../sim/genome';
import { Camera } from '../render/camera';
import { WebGLFluidRenderer } from '../render/webglFluid';
import { OrganismRenderer, OverlayState } from '../render/organismRenderer';
import { captureSpecimenPlate } from '../render/plateCapture';
import { ClipRecorder } from '../render/clipRecorder';
import { HydrophoneAudio } from '../audio/hydrophone';
import { downloadBinaryArtifact, synthesizeHydrophoneWav } from '../audio/wavRecorder';
import { SpecimenInspector } from './inspector';
import { ObservatoryDrawer } from './observatory';
import { GenomeLab } from './genomeLab';
import { PuzzleHud } from './puzzleHud';
import { createSavedSpecimen, loadSpecimenJar, saveSpecimenJar } from './jarStorage';
import {
  TrialProgressMap,
  getSolvedCount,
  loadTrialProgress,
  recordTrialVictory,
} from './puzzleStorage';
import {
  buildCladogramMonographSvg,
  buildTelemetryCsv,
  downloadTextArtifact,
} from './exporters';

/**
 * Top-level Pelagos interactive microscopy studio controller.
 * Coordinates off-thread Web Worker simulation stepping (with automatic main-thread fallback),
 * WebGL2 fluid optics, Canvas2D articulated organism overlay, wet-lab tools & reef blueprints,
 * Genome Sculptor, spatial hydrophone audio synthesis, and live observatory panels.
 */
export class PelagosApp {
  private sim: SimClient;
  private camera: Camera;
  private fluidRenderer: WebGLFluidRenderer;
  private organismRenderer: OrganismRenderer;
  private audio: HydrophoneAudio;
  private clipRecorder: ClipRecorder;
  private inspector: SpecimenInspector;
  private observatory: ObservatoryDrawer;
  private genomeLab: GenomeLab;
  private puzzleHud: PuzzleHud;

  private stageEl: HTMLElement;
  private fluidCanvas: HTMLCanvasElement;
  private organismCanvas: HTMLCanvasElement;

  private scenarioSelect!: HTMLSelectElement;
  private trialPickerBtn!: HTMLButtonElement;
  private modeSandboxBtn!: HTMLButtonElement;
  private modeTrialsBtn!: HTMLButtonElement;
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
  private toolButtons = new Map<ToolId, HTMLButtonElement>();

  private playMode: 'sandbox' | 'trials' = 'sandbox';
  private activePuzzleId: string = PUZZLES[0].id;
  private lastSandboxScenarioId: string = SCENARIOS[0].id;
  private trialProgress: TrialProgressMap = {};
  private lastPuzzleDockSig = '';
  private feedStrokeAllowed = false;
  private feedStrokeActive = false;
  private stirStrokeCounted = false;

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
  private scopeBuf = new Uint8Array(64);

  constructor(mount: HTMLElement) {
    this.sim = new SimClient(SCENARIOS[0].id, {
      onToast: (msg) => this.showToast(msg),
      onAutoSelectCreature: (id) => {
        this.selectedCreatureId = id;
      },
      onJumpComplete: () => {
        this.jumpBtn.classList.remove('active');
        this.jumpBtn.textContent = '+500 ticks';
        this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
      },
    });
    this.camera = new Camera();
    this.audio = new HydrophoneAudio();
    this.clipRecorder = new ClipRecorder();
    this.jar = loadSpecimenJar();
    this.trialProgress = loadTrialProgress();

    this.puzzleHud = new PuzzleHud(this.trialProgress, {
      onSelectPuzzle: (puzzleId) => this.startPuzzle(puzzleId),
      onRetryPuzzle: () => this.startPuzzle(this.activePuzzleId),
      onNextPuzzle: () => {
        if (isDailyPuzzleId(this.activePuzzleId)) {
          this.puzzleHud.openAtlas(this.trialPickerBtn);
          return;
        }
        const idx = getPuzzleIndex(this.activePuzzleId);
        const next = PUZZLES[(idx + 1) % PUZZLES.length];
        this.startPuzzle(next.id);
      },
      onExitToSandbox: () => this.enterSandbox(),
      onTriggerSonar: () => this.emitSonarPing(this.camera.x, this.camera.y),
      onVictoryRecorded: (puzzleId, stars, ticks, actions) => {
        this.trialProgress = recordTrialVictory(this.trialProgress, puzzleId, stars, ticks, actions);
        this.puzzleHud.setProgress(this.trialProgress);
        this.syncModeSwitchUI();
      },
    });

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

    this.fluidRenderer = new WebGLFluidRenderer(this.fluidCanvas, FLUID_COLS, FLUID_ROWS);
    this.organismRenderer = new OrganismRenderer(this.organismCanvas);

    // Interactive Genome Sculptor modal
    this.genomeLab = new GenomeLab({
      onRelease: (genome, count, label) => {
        this.sim.spawnGenome(genome, this.camera.x, this.camera.y, count, label);
      },
      onSaveToJar: (genome, label) => {
        this.collectGenome(genome, label, this.sim.getFrame().maxGeneration);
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
          const pos = this.sim.findCreaturePositionById(this.selectedCreatureId);
          if (pos) this.camera.focusOn(pos.x, pos.y, Math.max(this.camera.targetZoom, 1.9));
        }
      },
      onCollect: (genome, speciesName, generation) => this.collectGenome(genome, speciesName, generation),
      onClone: (c) => {
        this.sim.cloneCreature(c.id);
      },
      onReviveGenome: (genome, speciesName) => {
        this.sim.spawnGenome(genome, this.camera.x, this.camera.y, 1, `${speciesName} revival`);
      },
      onMutate: (c) => {
        this.sim.mutateCreature(c.id);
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
        const pos = this.sim.findCreaturePositionById(id);
        if (pos) {
          this.selectedCreatureId = id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(pos.x, pos.y, Math.max(1.85, this.camera.targetZoom));
        }
      },
      onFocusSpeciesMember: (speciesId) => {
        const member = this.sim.findSpeciesMember(speciesId);
        if (member) {
          this.selectedCreatureId = member.id;
          this.followSelected = true;
          this.inspector.setFollowState(true);
          this.camera.focusOn(member.x, member.y, Math.max(1.9, this.camera.targetZoom));
        }
      },
      onReviveClade: (cladeId) => {
        this.sim.reviveClade(cladeId, this.camera.x, this.camera.y);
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
      onExportWorld: () => void this.exportBiosphereFile(),
      onImportWorldFile: (file) => void this.importBiosphereFile(file),
      onCapturePlate: () => this.handleCapturePlate(),
      onExportCladogramSvg: () => this.exportCladogramSvg(),
      onExportTelemetryCsv: () => this.exportTelemetryCsv(),
      onSelectScenario: (id) => this.loadScenario(id),
      onSpawnSpecimen: (sp) => this.releaseFromJar(sp),
      onDeleteSpecimen: (id) => {
        this.jar = this.jar.filter((s) => s.id !== id);
        saveSpecimenJar(this.jar);
        this.observatory.markJarDirty();
        this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
      },
      onImportDNA: (code) => {
        try {
          const g = decodeDNA(code);
          const item = createSavedSpecimen(g, 'Imported specimen', 1, 'Imported');
          this.jar.unshift(item);
          saveSpecimenJar(this.jar);
          this.observatory.markJarDirty();
          this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : 'Invalid DNA' };
        }
      },
      onSpliceRelease: (genome, label) => {
        this.sim.spawnGenome(genome, this.camera.x, this.camera.y, 1, label);
      },
      onConfigPatch: (patch) => {
        if (this.playMode === 'trials') return;
        this.sim.updateConfig(patch);
      },
      onRestoreEpoch: (epochIndex) => {
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.inspector.clearPreserved();
        this.inspector.setFollowState(false);
        this.highlightSpeciesId = null;
        this.lastBulletinTick = -1;
        this.bulletinEl.classList.add('hidden');
        this.jumpBtn.classList.remove('active');
        this.jumpBtn.textContent = '+500 ticks';
        this.observatory.markLabDirty();
        this.sim.restoreEpoch(epochIndex);
      },
      onSonarPing: () => {
        this.emitSonarPing(this.camera.x, this.camera.y);
      },
      onExportWav: () => {
        void this.exportHydrophoneWav();
      },
    });

    this.buildChrome(mount);
    mount.append(
      this.puzzleHud.hudEl,
      this.inspector.root,
      this.observatory.root,
      this.genomeLab.root,
      this.puzzleHud.resultBackdropEl,
      this.puzzleHud.atlasBackdropEl
    );

    this.bindStageEvents();
    this.bindKeyboard();
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());

    this.syncModeSwitchUI();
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
      <div class="segmented-bar mode-switch" role="group" aria-label="Play mode">
        <button class="seg-btn active" data-playmode="sandbox">Sandbox</button>
        <button class="seg-btn" data-playmode="trials">Trials</button>
      </div>
      <select id="scenario-select" name="scenario" class="scenario-select" aria-label="Select wet-lab experiment">
        ${SCENARIOS.map((s) => `<option value="${s.id}">${s.name}</option>`).join('')}
      </select>
      <button class="trial-picker-btn hidden" data-act="open-atlas" title="Open Field Trials Atlas">Trial 1 ▾</button>
      <button class="subtle-btn" data-act="reset-scen" title="Restart scenario or trial (R)">Restart</button>
      <button class="subtle-btn" data-act="trails" title="Toggle swimming motion ribbons (T)">Trails</button>
      <button class="subtle-btn top-secondary" data-act="plate" title="Download specimen plate PNG (P)">Plate</button>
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
        <button class="seg-btn" data-mode="halocline">Salinity</button>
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
        const member = this.sim.findSpeciesMember(this.lastBulletinSpeciesId);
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
        <button class="dock-btn" data-tool="rock" title="Sculpt reef or stamp blueprint (4)">Reef</button>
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

    const topNotices = document.createElement('div');
    topNotices.className = 'top-notices';
    topNotices.append(this.bulletinEl, this.statusToastEl);

    bottomDock.append(this.toolSubbarEl, dockRow);
    mount.append(topBar, topNotices, this.guideBackdropEl, bottomDock);

    this.scenarioSelect = topBar.querySelector('.scenario-select')!;
    this.trialPickerBtn = topBar.querySelector('[data-act="open-atlas"]')!;
    this.modeSandboxBtn = topBar.querySelector('[data-playmode="sandbox"]')!;
    this.modeTrialsBtn = topBar.querySelector('[data-playmode="trials"]')!;
    this.censusEl = topBar.querySelector('[data-ref="census"]')!;
    this.trailsBtn = topBar.querySelector('[data-act="trails"]')!;
    this.clipBtn = topBar.querySelector('[data-act="clip"]');
    this.guideBtn = topBar.querySelector('[data-act="guide"]')!;
    this.pauseBtn = dockRow.querySelector('[data-act="pause"]')!;
    this.jumpBtn = dockRow.querySelector('[data-act="jump"]')!;
    this.audioBtn = dockRow.querySelector('[data-act="audio"]')!;
    this.audioScopeCanvas = dockRow.querySelector('.audio-scope')!;
    this.obsBtn = dockRow.querySelector('[data-act="observatory"]')!;

    this.modeSandboxBtn.addEventListener('click', () => this.enterSandbox());
    this.modeTrialsBtn.addEventListener('click', () => this.enterTrials());
    this.trialPickerBtn.addEventListener('click', (e) => {
      this.puzzleHud.openAtlas(e.currentTarget as HTMLElement);
    });

    this.scenarioSelect.addEventListener('change', () => {
      this.loadScenario(this.scenarioSelect.value);
    });
    topBar.querySelector('[data-act="reset-scen"]')!.addEventListener('click', () => {
      if (this.playMode === 'trials') {
        this.startPuzzle(this.activePuzzleId);
      } else {
        this.loadScenario(this.sim.getFrame().scenarioId);
      }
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
      const tool = btn.dataset.tool as ToolId;
      this.toolButtons.set(tool, btn);
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        this.setTool(tool);
      });
    });

    this.pauseBtn.addEventListener('click', () => this.togglePause());

    dockRow.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setSpeed(Number(btn.dataset.speed));
      });
    });

    this.jumpBtn.addEventListener('click', () => {
      if (this.jumpBtn.disabled || this.sim.isJumping()) return;
      this.sim.startJump(500);
      this.jumpBtn.classList.add('active');
      this.jumpBtn.textContent = 'Evolving…';
    });

    this.audioBtn.addEventListener('click', () => this.toggleAudio());

    this.obsBtn.addEventListener('click', () => {
      const next = !this.observatory.getOpen();
      this.observatory.setOpen(next);
      this.obsBtn.classList.toggle('active', next);
      if (next) {
        this.sim.requestObservatoryRefresh();
        this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
      }
    });
  }

  private setOpticalMode(mode: OpticalMode): void {
    this.mode = mode;
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
  }

  private emitSonarPing(wx: number, wy: number): void {
    const puzzle = this.sim.getFrame().puzzle;
    if (puzzle && !puzzle.allowSonar) {
      this.showToast('Active sonar is locked in this trial');
      return;
    }
    this.sim.sonarPing(wx, wy);
    this.showToast('Emitted active sonar ping');
  }

  private enterSandbox(): void {
    if (this.playMode === 'sandbox') return;
    this.playMode = 'sandbox';
    this.inspector.setTrialMode(false);
    this.observatory.setTrialMode(false);
    this.lastPuzzleDockSig = '';
    this.puzzleHud.update(null);
    this.loadScenario(this.lastSandboxScenarioId);
    this.syncModeSwitchUI();
    this.syncPuzzleDockState(null);
  }

  private enterTrials(): void {
    if (this.playMode === 'trials') {
      this.puzzleHud.openAtlas(this.modeTrialsBtn);
      return;
    }
    // Start at the first unsolved trial (or Trial 1 if all solved)
    const firstUnsolved = PUZZLES.find((p) => !this.trialProgress[p.id]?.stars);
    this.startPuzzle(firstUnsolved?.id ?? PUZZLES[0].id);
  }

  private startPuzzle(puzzleId: string): void {
    const puzzle = getPuzzleById(puzzleId);
    this.playMode = 'trials';
    this.activePuzzleId = puzzle.id;
    this.lastPuzzleDockSig = '';

    this.paused = false;
    this.pauseBtn.textContent = 'Pause';
    this.pauseBtn.classList.remove('active');
    this.setSpeed(1);

    this.selectedCreatureId = null;
    this.followSelected = false;
    this.inspector.clearPreserved();
    this.inspector.setFollowState(false);
    this.highlightSpeciesId = null;
    this.lastBulletinTick = -1;
    this.bulletinEl.classList.add('hidden');
    this.jumpBtn.classList.remove('active');
    this.jumpBtn.textContent = '+500 ticks';
    this.camera.resetView();

    // Auto-select the trial's recommended imaging mode and primary interactive tool
    this.setOpticalMode(puzzle.recommendedMode);
    const primaryTool = puzzle.allowedTools.find((t) => t !== 'observe') ?? 'observe';
    this.activeTool = primaryTool;
    this.rockEraseMode = puzzle.id === 'breach-barrier' || puzzle.id === 'nutrient-siphon';
    if (puzzle.defaultSpawnArchetype) {
      this.spawnArchetype = puzzle.defaultSpawnArchetype;
    }
    if (this.genomeLab.getOpen()) {
      this.genomeLab.close();
    }
    this.feedStrokeActive = false;
    this.feedStrokeAllowed = false;
    this.stirStrokeCounted = false;
    this.jetDragStart = null;

    const runId = this.sim.loadPuzzle(puzzle.id);
    this.inspector.setTrialMode(true);
    this.observatory.setTrialMode(true);
    if (this.observatory.getOpen()) {
      this.sim.requestObservatoryRefresh();
    }
    this.puzzleHud.resetForNewTrial(runId);
    this.syncModeSwitchUI();
    this.syncActiveToolUI();
  }

  private syncModeSwitchUI(): void {
    const inTrials = this.playMode === 'trials';
    this.modeSandboxBtn.classList.toggle('active', !inTrials);
    this.modeTrialsBtn.classList.toggle('active', inTrials);
    const solved = getSolvedCount(
      this.trialProgress,
      PUZZLES.map((p) => p.id)
    );
    this.modeTrialsBtn.textContent = solved > 0 ? `Trials ${solved}/${PUZZLES.length}` : 'Trials';

    this.scenarioSelect.classList.toggle('hidden', inTrials);
    this.trialPickerBtn.classList.toggle('hidden', !inTrials);
    if (inTrials) {
      const p = getPuzzleById(this.activePuzzleId);
      const label = document.createElement('span');
      label.className = 'picker-label';
      if (isDailyPuzzleId(this.activePuzzleId)) {
        label.textContent = `Daily: ${p.title}`;
      } else {
        const idx = getPuzzleIndex(this.activePuzzleId);
        label.textContent = `Trial ${idx + 1}: ${p.title}`;
      }
      const caret = document.createElement('span');
      caret.className = 'picker-caret';
      caret.setAttribute('aria-hidden', 'true');
      caret.textContent = '▾';
      this.trialPickerBtn.replaceChildren(label, caret);
    }
  }

  private syncPuzzleDockState(puzzle: PuzzleStatePacket | null): void {
    const labels: Record<ToolId, string> = {
      observe: 'Inspect',
      stir: 'Stir',
      feed: 'Feed',
      rock: 'Reef',
      vent: 'Vent',
      jet: 'Jet',
      mutagen: 'Mutagen',
      spawn: 'Spawn',
    };
    const sig = puzzle
      ? `${puzzle.puzzleId}:${puzzle.allowFastJump}:${puzzle.allowedTools.join(',')}:${JSON.stringify(puzzle.toolCharges)}`
      : 'sandbox';
    if (sig === this.lastPuzzleDockSig) return;
    this.lastPuzzleDockSig = sig;

    this.toolButtons.forEach((btn, tool) => {
      if (!puzzle) {
        btn.disabled = false;
        btn.classList.remove('locked');
        btn.textContent = labels[tool];
        return;
      }
      const allowed = puzzle.allowedTools.includes(tool);
      btn.disabled = !allowed;
      btn.classList.toggle('locked', !allowed);
      const charge = puzzle.toolCharges[tool];
      if (allowed && charge !== undefined && charge >= 0) {
        btn.innerHTML = `${labels[tool]} <span class="charge-pip ${charge === 0 ? 'empty' : ''}">${charge}</span>`;
      } else {
        btn.textContent = labels[tool];
      }
    });

    this.jumpBtn.disabled = puzzle ? !puzzle.allowFastJump : false;
    this.jumpBtn.classList.toggle('locked', puzzle ? !puzzle.allowFastJump : false);

    if (puzzle && !puzzle.allowedTools.includes(this.activeTool)) {
      this.activeTool = puzzle.allowedTools.find((t) => t !== 'observe') ?? 'observe';
      this.syncActiveToolUI();
    }
  }

  private toggleTrails(): void {
    this.showTrails = !this.showTrails;
    this.trailsBtn.classList.toggle('active', this.showTrails);
    this.showToast(this.showTrails ? 'Motion ribbons enabled' : 'Motion ribbons hidden');
  }

  private formatPuzzleTitle(puzzle: PuzzleStatePacket): string {
    return puzzle.isDaily
      ? `Daily (${puzzle.dateKey ?? 'Today'}): ${puzzle.title}`
      : `Trial ${puzzle.index + 1}: ${puzzle.title}`;
  }

  private formatPuzzleSlug(puzzle: PuzzleStatePacket): string {
    return puzzle.isDaily ? puzzle.puzzleId : `trial-${puzzle.index + 1}-${puzzle.puzzleId}`;
  }

  private handleCapturePlate(): void {
    const frame = this.sim.getFrame();
    this.fluidRenderer.renderPacked(
      frame.buffers.bufA,
      frame.buffers.bufB,
      frame.buffers.bufBio,
      this.camera,
      this.mode,
      performance.now() / 1000,
      frame.sunWest,
      frame.sunEast
    );

    const displayName = frame.puzzle
      ? this.formatPuzzleTitle(frame.puzzle)
      : getScenarioById(frame.scenarioId).name;
    captureSpecimenPlate(this.fluidCanvas, this.organismCanvas, {
      scenarioName: displayName,
      mode: this.mode,
      organisms: frame.creatureCount,
      species: frame.livingSpeciesCount,
      generation: frame.maxGeneration,
      magnification: this.camera.getMagnification(),
    });
    this.showToast('Saved darkfield specimen plate PNG');
  }

  private exportCladogramSvg(): void {
    const frame = this.sim.getFrame();
    const obs = this.sim.getObservatory();
    const title = frame.puzzle
      ? this.formatPuzzleTitle(frame.puzzle)
      : getScenarioById(frame.scenarioId).name;
    const slug = frame.puzzle ? this.formatPuzzleSlug(frame.puzzle) : frame.scenarioId;
    const svg = buildCladogramMonographSvg(obs, title);
    downloadTextArtifact(
      svg,
      `pelagos-cladogram-${slug}-gen${obs.maxGeneration}.svg`,
      'image/svg+xml;charset=utf-8'
    );
    this.showToast('Saved cladogram SVG monograph');
  }

  private async exportHydrophoneWav(): Promise<void> {
    const frame = this.sim.getFrame();
    const payload = await this.sim.exportWavPayloadAsync(8);
    const vis = this.camera.getVisibleHalfExtents();
    const viewport = {
      camX: this.camera.x,
      camY: this.camera.y,
      visHalfW: vis.halfW,
      visHalfH: vis.halfH,
      zoom: this.camera.zoom,
    };
    let ventProx = 0;
    for (let i = 0; i < payload.vents.length; i++) {
      const v = payload.vents[i];
      const d = Math.hypot(v.x - viewport.camX, v.y - viewport.camY);
      ventProx = Math.min(1, ventProx + (v.strength * payload.ventIntensity) / (1 + d / 420));
    }
    const wavBytes = synthesizeHydrophoneWav(payload.events, {
      durationSec: payload.durationSec,
      sampleRate: 22050,
      ventProximity: ventProx * 0.55,
      fluidEnergy: payload.fluidEnergy,
    });
    const slug = frame.puzzle ? this.formatPuzzleSlug(frame.puzzle) : frame.scenarioId;
    downloadBinaryArtifact(
      wavBytes,
      `pelagos-hydrophone-${slug}-t${frame.tick}.wav`,
      'audio/wav'
    );
    this.showToast(`Saved ${payload.durationSec}s WAV (${payload.events.length} calls)`);
  }

  private exportTelemetryCsv(): void {
    const frame = this.sim.getFrame();
    const obs = this.sim.getObservatory();
    const slug = frame.puzzle ? this.formatPuzzleSlug(frame.puzzle) : frame.scenarioId;
    const csv = buildTelemetryCsv(obs);
    downloadTextArtifact(
      csv,
      `pelagos-telemetry-${slug}-t${obs.tick}.csv`,
      'text/csv;charset=utf-8'
    );
    this.showToast('Saved telemetry CSV');
  }

  private async exportBiosphereFile(): Promise<void> {
    const snap = await this.sim.exportSnapshotAsync();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pelagos-${snap.scenarioId}-gen${snap.maxGeneration}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.showToast(`Saved biosphere (${snap.creatures.length} organisms)`);
  }

  private async importBiosphereFile(file: File): Promise<void> {
    if (this.playMode === 'trials') {
      this.showToast('Loading saved tanks is available in Sandbox mode');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WorldSnapshotV1;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.creatures)) {
        throw new Error('Invalid Pelagos biosphere snapshot');
      }
      if (this.playMode !== 'sandbox') {
        this.showToast('Loading saved tanks is available in Sandbox mode');
        return;
      }
      const scen = getScenarioById(parsed.scenarioId);
      this.sim.importSnapshot(parsed);
      this.lastSandboxScenarioId = scen.id;
      this.scenarioSelect.value = scen.id;
      this.selectedCreatureId = null;
      this.followSelected = false;
      this.inspector.clearPreserved();
      this.inspector.setFollowState(false);
      this.inspector.setTrialMode(false);
      this.observatory.setTrialMode(false);
      this.highlightSpeciesId = null;
      this.lastBulletinTick = -1;
      this.bulletinEl.classList.add('hidden');
      this.jumpBtn.classList.remove('active');
      this.jumpBtn.textContent = '+500 ticks';
      this.observatory.markLabDirty();
      this.syncModeSwitchUI();
      this.syncPuzzleDockState(null);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Could not load biosphere file');
    }
  }

  private setTool(tool: ToolId): void {
    const puzzle = this.sim.getFrame().puzzle;
    if (puzzle && !puzzle.allowedTools.includes(tool)) {
      this.showToast('Tool is locked in this trial');
      return;
    }
    if (this.feedStrokeActive) {
      this.sim.endFeedStroke();
      this.feedStrokeActive = false;
    }
    this.feedStrokeAllowed = false;
    this.stirStrokeCounted = false;
    this.activeTool = tool;
    this.jetDragStart = null;
    this.syncActiveToolUI();
  }

  private syncActiveToolUI(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === this.activeTool);
    });

    const inTrials = this.playMode === 'trials';
    const activePuzzle = inTrials ? getPuzzleById(this.activePuzzleId) : null;

    if (this.activeTool === 'rock') {
      this.toolSubbarEl.classList.remove('hidden');
      if (inTrials) {
        const sonarPill = activePuzzle?.allowSonar
          ? `<span class="subbar-sep"></span><button class="sub-pill accent-pill" data-act="sub-sonar">Ping sonar (E)</button>`
          : '';
        this.toolSubbarEl.innerHTML = `
          <button class="sub-pill ${!this.rockEraseMode ? 'active' : ''}" data-rock="paint">Build reef</button>
          <button class="sub-pill ${this.rockEraseMode ? 'active' : ''}" data-rock="erase">Carve</button>
          ${sonarPill}
        `;
      } else {
        const tplButtons = REEF_TEMPLATES.map(
          (t) =>
            `<button class="sub-pill" data-reef-tpl="${t.id}" title="${t.description}">${t.label}</button>`
        ).join('');
        this.toolSubbarEl.innerHTML = `
          <button class="sub-pill ${!this.rockEraseMode ? 'active' : ''}" data-rock="paint">Build reef</button>
          <button class="sub-pill ${this.rockEraseMode ? 'active' : ''}" data-rock="erase">Carve</button>
          <span class="subbar-sep"></span>
          <span class="subbar-hint">Stamp:</span>
          ${tplButtons}
        `;
      }
      this.toolSubbarEl.querySelectorAll<HTMLButtonElement>('[data-rock]').forEach((b) => {
        b.addEventListener('click', () => {
          this.rockEraseMode = b.dataset.rock === 'erase';
          this.syncActiveToolUI();
        });
      });
      this.toolSubbarEl.querySelectorAll<HTMLButtonElement>('[data-reef-tpl]').forEach((b) => {
        b.addEventListener('click', () => {
          const id = b.dataset.reefTpl as ReefTemplateId;
          this.sim.applyReefTemplate(id);
        });
      });
      this.toolSubbarEl.querySelector('[data-act="sub-sonar"]')?.addEventListener('click', () => {
        this.emitSonarPing(this.camera.x, this.camera.y);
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
      const sculptBtn = inTrials ? '' : `<button class="sub-pill accent-pill" data-act="open-sculpt">Sculpt custom</button>`;
      this.toolSubbarEl.innerHTML = `
        ${opts
          .map(
            (o) =>
              `<button class="sub-pill ${this.spawnArchetype === o.id ? 'active' : ''}" data-arch="${o.id}">${o.label}</button>`
          )
          .join('')}
        ${sculptBtn}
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
    this.playMode = 'sandbox';
    this.inspector.setTrialMode(false);
    this.observatory.setTrialMode(false);
    this.feedStrokeActive = false;
    this.feedStrokeAllowed = false;
    this.stirStrokeCounted = false;
    this.lastSandboxScenarioId = scenario.id;
    this.lastPuzzleDockSig = '';
    this.puzzleHud.update(null);
    this.sim.loadScenario(scenario.id);
    this.scenarioSelect.value = scenario.id;
    this.selectedCreatureId = null;
    this.followSelected = false;
    this.inspector.clearPreserved();
    this.inspector.setFollowState(false);
    this.highlightSpeciesId = null;
    this.lastBulletinTick = -1;
    this.bulletinEl.classList.add('hidden');
    this.jumpBtn.classList.remove('active');
    this.jumpBtn.textContent = '+500 ticks';
    this.camera.resetView();
    this.observatory.markLabDirty();
    if (this.observatory.getOpen()) {
      this.sim.requestObservatoryRefresh();
    }
    this.syncModeSwitchUI();
    this.syncPuzzleDockState(null);
    this.syncActiveToolUI();
  }

  private collectGenome(genome: Genome, spName: string, generation: number): void {
    const saved = createSavedSpecimen(genome, spName, generation);
    this.jar.unshift(saved);
    if (this.jar.length > 32) this.jar.length = 32;
    saveSpecimenJar(this.jar);
    this.observatory.markJarDirty();
    this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
    this.showToast(`Collected ${spName} to specimen jar`);
  }

  private releaseFromJar(sp: SavedSpecimen): void {
    this.sim.spawnGenome(sp.genome, this.camera.x, this.camera.y, 1, sp.speciesName);
  }

  private cycleSelectedSpecimen(dir: 1 | -1): void {
    const chosen = this.sim.cycleCreatureId(this.selectedCreatureId, dir);
    if (!chosen) return;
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
    const frame = this.sim.getFrame();
    const base = frame.puzzle
      ? `pelagos-${this.formatPuzzleSlug(frame.puzzle)}`
      : `pelagos-${frame.scenarioId}-gen${frame.maxGeneration}`;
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
            <div class="guide-row"><kbd>1 – 8</kbd><span>Switch wet-lab tools (Reef stamps in 4)</span></div>
            <div class="guide-row"><kbd>Space</kbd><span>Pause or resume time</span></div>
            <div class="guide-row"><kbd>T</kbd><span>Bioluminescent motion ribbons</span></div>
            <div class="guide-row"><kbd>M / E</kbd><span>Hydrophone audio / sonar ping</span></div>
            <div class="guide-row"><kbd>O</kbd><span>Observatory, Fossils &amp; Time Machine</span></div>
            <div class="guide-row"><kbd>P / V</kbd><span>Capture PNG plate / WebM clip</span></div>
            <div class="guide-row"><kbd>R / ?</kbd><span>Restart scenario / toggle guide</span></div>
          </div>
        </div>
        <p class="obs-caption" style="padding: 0 16px 14px;">
          Tip: Open <strong>Observatory → Telemetry</strong> to scrub the Biosphere Time Machine and watch live cross-species cleaning stations and food-web links emerge.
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

      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        this.lastPinchMidX = (pts[0].x + pts[1].x) * 0.5;
        this.lastPinchMidY = (pts[0].y + pts[1].y) * 0.5;
        if (this.feedStrokeActive) {
          this.sim.endFeedStroke();
          this.feedStrokeActive = false;
        }
        this.feedStrokeAllowed = false;
        this.stirStrokeCounted = false;
        this.jetDragStart = null;
        this.isPanning = false;
        this.isPointerDown = false;
        this.followSelected = false;
        this.inspector.setFollowState(false);
        return;
      }

      const w = this.camera.screenToWorld(sx, sy);

      this.isPointerDown = true;
      this.stirStrokeCounted = false;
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
        const hit = this.sim.findCreatureAt(w.x, w.y, hitPad);
        if (hit) {
          this.selectedCreatureId = hit.id;
        } else {
          this.isPanning = true;
          this.followSelected = false;
          this.inspector.setFollowState(false);
        }
      } else if (this.activeTool === 'feed') {
        const puzzle = this.sim.getFrame().puzzle;
        const charge = puzzle?.toolCharges.feed;
        this.feedStrokeAllowed = !puzzle || charge === undefined || charge !== 0;
        this.feedStrokeActive = true;
        this.sim.feed(w.x, w.y, 0.95, 64, 7, 36, 12, true);
      } else if (this.activeTool === 'rock') {
        if (this.playMode === 'trials') {
          this.sim.notifyPuzzleStroke('rock');
        }
        const erase = e.button === 2 || this.rockEraseMode;
        this.sim.drawRockLine(w.x, w.y, w.x, w.y, 28, !erase);
      } else if (this.activeTool === 'vent') {
        this.sim.toggleVent(w.x, w.y);
      } else if (this.activeTool === 'jet') {
        if (this.sim.removeJetNear(w.x, w.y, 34)) {
          this.jetDragStart = null;
        } else {
          this.jetDragStart = { x: w.x, y: w.y };
        }
      } else if (this.activeTool === 'mutagen') {
        this.sim.mutagen(w.x, w.y, 125);
      } else if (this.activeTool === 'spawn') {
        this.sim.spawnArchetype(this.spawnArchetype, w.x, w.y);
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
          if (this.playMode === 'trials' && !this.stirStrokeCounted) {
            this.stirStrokeCounted = true;
            this.sim.notifyPuzzleStroke('stir');
          }
          this.sim.stir(w.x, w.y, dx * 7.5, dy * 7.5, 56);
          this.audio.notifyStir(dist * 12);
        }
      } else if (this.activeTool === 'feed') {
        if (!this.feedStrokeAllowed) return;
        const moved = Math.hypot(w.x - this.lastWorldX, w.y - this.lastWorldY);
        this.sim.feed(w.x, w.y, 0.34, 58, moved > 14 ? 2 : 0, 24, 10, false);
      } else if (this.activeTool === 'rock') {
        const erase = (e.buttons & 2) !== 0 || this.rockEraseMode;
        this.sim.drawRockLine(this.lastWorldX, this.lastWorldY, w.x, w.y, 28, !erase);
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
        this.sim.addJet(this.jetDragStart.x, this.jetDragStart.y, angle, strength, 54);
        this.jetDragStart = null;
      }
      if (this.activePointers.size === 0) {
        if (this.feedStrokeActive) {
          this.sim.endFeedStroke();
          this.feedStrokeActive = false;
        }
        this.feedStrokeAllowed = false;
        this.stirStrokeCounted = false;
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
        if (this.feedStrokeActive) {
          this.sim.endFeedStroke();
          this.feedStrokeActive = false;
        }
        this.feedStrokeAllowed = false;
        this.stirStrokeCounted = false;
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
      const hit = this.sim.findCreatureAt(w.x, w.y, 32 / this.camera.zoom);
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

  private isAnyModalOpen(): boolean {
    return this.puzzleHud.isAnyModalOpen() || this.guideOpen || this.genomeLab.getOpen();
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      const isTextControl =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement;

      if (this.isAnyModalOpen()) {
        if (key === 'escape') {
          e.preventDefault();
          if (this.puzzleHud.closeModals()) return;
          if (this.guideOpen) {
            this.toggleFieldGuide(false);
            return;
          }
          if (this.genomeLab.getOpen()) {
            this.genomeLab.close();
            return;
          }
          return;
        }
        if (this.guideOpen && !isTextControl && (key === '?' || key === 'h')) {
          e.preventDefault();
          this.toggleFieldGuide(false);
        }
        return;
      }

      if (isTextControl) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) {
          this.spaceHeld = true;
          this.spaceUsedForPan = false;
        }
        return;
      }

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
        if (next) {
          this.sim.requestObservatoryRefresh();
          this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, true);
        }
      } else if (key === 'm') {
        this.toggleAudio();
      } else if (key === 'e') {
        this.emitSonarPing(this.camera.x, this.camera.y);
      } else if (key === 'f' && this.selectedCreatureId !== null) {
        this.followSelected = !this.followSelected;
        this.inspector.setFollowState(this.followSelected);
      } else if (key === 'r') {
        if (this.playMode === 'trials') {
          this.startPuzzle(this.activePuzzleId);
        } else {
          this.loadScenario(this.sim.getFrame().scenarioId);
        }
      } else if (key === '0') {
        this.followSelected = false;
        this.inspector.setFollowState(false);
        this.camera.resetView();
      } else if (key === 'escape') {
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.highlightSpeciesId = null;
        this.inspector.clearPreserved();
        this.inspector.setFollowState(false);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        const shouldToggle = this.spaceHeld && !this.spaceUsedForPan;
        this.spaceHeld = false;
        this.spaceUsedForPan = false;
        if (shouldToggle && !this.isAnyModalOpen()) {
          this.togglePause();
        }
        return;
      }
      this.navKeys.delete(e.key.toLowerCase());
    });

    window.addEventListener('blur', () => {
      this.navKeys.clear();
      this.spaceHeld = false;
      this.spaceUsedForPan = false;
      if (this.feedStrokeActive) {
        this.sim.endFeedStroke();
        this.feedStrokeActive = false;
      }
      this.feedStrokeAllowed = false;
      this.stirStrokeCounted = false;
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
    this.sim.recordFrameDelta(rawDt);

    // Compute simulation steps for this frame and dispatch to Web Worker (or fallback)
    // Pause simulation clock automatically while Atlas / Result / Field Guide / Genome Sculptor modal is open
    const modalPaused = this.isAnyModalOpen();
    if (modalPaused && this.navKeys.size > 0) {
      this.navKeys.clear();
    }
    let steps = 0;
    if (!this.paused && !modalPaused && !this.sim.isJumping()) {
      this.simAccumulator += rawDt * this.simSpeed;
      const stepDt = 1 / 30;
      const maxSteps = Math.max(2, this.simSpeed * 2);
      while (this.simAccumulator >= stepDt && steps < maxSteps) {
        this.simAccumulator -= stepDt;
        steps++;
      }
      if (steps === maxSteps) this.simAccumulator = 0;
    }

    this.sim.pump(steps, this.selectedCreatureId, this.showTrails, this.observatory.getOpen());
    const frame = this.sim.getFrame();

    // Sync selected specimen tracking smoothly across Worker frames
    const inspected =
      this.selectedCreatureId !== null &&
      frame.inspectedCreature &&
      frame.inspectedCreature.id === this.selectedCreatureId
        ? frame.inspectedCreature
        : null;

    if (this.selectedCreatureId !== null) {
      const pos = inspected
        ? { x: inspected.x, y: inspected.y }
        : this.sim.findCreaturePositionById(this.selectedCreatureId);
      if (!pos) {
        this.selectedCreatureId = null;
        this.followSelected = false;
        this.inspector.setFollowState(false);
      } else if (this.followSelected) {
        this.camera.focusOn(pos.x, pos.y);
      }
    }

    // Continuous keyboard stage panning (WASD / Arrow keys)
    if (this.navKeys.size > 0 && !modalPaused) {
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

    this.fluidRenderer.renderPacked(
      frame.buffers.bufA,
      frame.buffers.bufB,
      frame.buffers.bufBio,
      this.camera,
      this.mode,
      nowMs / 1000,
      frame.sunWest,
      frame.sunEast
    );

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
      observatoryOpen: this.observatory.getOpen(),
    };
    this.organismRenderer.render(frame, this.camera, overlay, this.paused ? 0 : rawDt);

    if (this.clipRecorder.isRecording()) {
      const displayName = frame.puzzle
        ? this.formatPuzzleTitle(frame.puzzle)
        : getScenarioById(frame.scenarioId).name;
      this.clipRecorder.captureFrame(
        this.fluidCanvas,
        this.organismCanvas,
        `Pelagos — ${displayName} · Gen ${frame.maxGeneration} · ${this.camera.getMagnification()}×`,
        nowMs
      );
      if (this.clipBtn && this.frameCounter % 10 === 0) {
        const sec = Math.floor(this.clipRecorder.getElapsedSec(nowMs));
        this.clipBtn.textContent = `Rec ${String(sec).padStart(2, '0')}s`;
      }
    }

    const events = this.sim.drainEvents();
    const vis = this.camera.getVisibleHalfExtents();
    this.audio.update(
      frame.meanFluidKE,
      events,
      inspected,
      {
        camX: this.camera.x,
        camY: this.camera.y,
        visHalfW: vis.halfW,
        visHalfH: vis.halfH,
        zoom: this.camera.zoom,
      },
      frame.vents,
      frame.ventIntensity
    );
    this.drawAudioScope();
    if (this.frameCounter % 2 === 0) {
      this.observatory.updateSpectrogram(
        frame,
        this.audio.isEnabled() ? (bins) => this.audio.getFrequencySpectrum(bins) : null,
        this.audio.getSampleRate()
      );
    }

    const bul = frame.latestBulletin;
    if (
      this.playMode === 'sandbox' &&
      bul &&
      bul.tick !== this.lastBulletinTick &&
      !this.sim.isJumping()
    ) {
      this.lastBulletinTick = bul.tick;
      this.showBulletin(bul.title, bul.detail, bul.speciesId);
    }

    if (this.genomeLab.getOpen()) {
      this.genomeLab.render(nowMs / 1000);
    }

    if (this.frameCounter % 3 === 0) {
      this.inspector.update(
        frame.inspectedSpeciesName,
        inspected,
        nowMs / 1000,
        frame.diurnalLight,
        frame.diurnalCycle
      );
      this.puzzleHud.setInspectorOpen(!this.inspector.root.classList.contains('hidden'));
      this.puzzleHud.update(frame.puzzle);
      this.syncPuzzleDockState(frame.puzzle);
    }
    if (this.frameCounter % 8 === 0) {
      this.censusEl.innerHTML = `<span class="num">${frame.creatureCount}</span> organisms &nbsp; <span class="num">${frame.livingSpeciesCount}</span> species &nbsp; Gen <span class="num">${frame.maxGeneration}</span>`;
      this.observatory.update(this.sim.getObservatory(), this.sim.getPerfStats(), this.jar, false);
    }

    requestAnimationFrame(this.loop);
  };
}
