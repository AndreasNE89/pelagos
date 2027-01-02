# Pelagos

A real-time fluid-coupled artificial life and evolutionary darkfield microscope.

**Live app:** https://andreasne89.github.io/pelagos/

## What Is Simulated

- **Field Trials Campaign & Daily Procedural Trials (`src/sim/puzzles.ts`, `src/ui/puzzleHud.ts`)**: Switch between open-ended **Sandbox** and **Trials** mode in the top bar to solve 12 physics- and biology-driven wet-lab puzzles (*Current Shepherd*, *Breach the Barrier*, *Abyssal Hearth*, *Predator Lockdown*, *Nutrient Siphon*, *Cleaning Station*, *Echoes in the Canyon*, *Darwin's Crucible*, *Calcifying Reef*, *Pelagic Capstone*, *Halocline Crossing*, and *Scattering Layer*) plus a deterministic **Daily Field Trial** rotating across 4 procedural archetypes with consecutive-day streak tracking, live on-canvas optical target rings, tool locks & refundable charges, optional hints, 1–3 Par Medallion scoring (36 campaign medallions), and sanitized local progress.
- **Zero-Copy Web Worker Engine (`src/sim/simWorker.ts`, `src/sim/simClient.ts`, `src/sim/framePacker.ts`)**: Runs Navier-Stokes physics, neural inference, and ecological dynamics off the UI thread with ping-pong transferable fluid and organism typed buffers (plus automatic main-thread fallback) and a live `FPS` / `Sim ms/tick` / `Web Worker` performance readout, keeping `8×` fast-forward and `+500 ticks` jumps locked at smooth frame rates.
- **2D Thermohaline Navier-Stokes Fluid Dynamics, Living Biogeomorphology & Blueprint Stamps (`src/sim/fluid.ts`, `src/sim/reefTemplates.ts`)**: Incompressible Eulerian velocity solver with fused 5-scalar semi-Lagrangian advection (nutrients, attractant/alarm pheromones, temperature, and **salinity**), vorticity confinement, Gauss-Seidel pressure projection, Boussinesq thermal & haline buoyancy with double-diffusive halocline stratification and osmoregulatory selection, paintable smooth-contour basalt reefs with sunlit calcareous **coral accretion** and armored benthic **bio-erosion** feedback, and one-click hydrodynamic Reef Blueprint Stamps (*Atoll*, *Venturi*, *Islands*, *Clear*).
- **Three Continuous Marine Body Plans, Mutualism & Biomechanics (`src/sim/world.ts`, `src/render/portrait.ts`)**: Heritable continuous morphogens blend across segmented polychaetes, sweeping winged sea-angels (pteropods), and jet-pulsing jellyfish medusae with trailing stinging tentacles and oriented vortex-ring wakes — coupled two-way with the fluid field, forming conspecific schools with slipstream drafting, bioluminescent courtship displays, and cross-species **symbiotic cleaning stations** where agile cleaners groom larger hosts for energy while healing wounds under a predation truce.
- **Continuous-Time Recurrent Neural Networks (`src/sim/brain.ts`)**: Each organism runs a 12-sensor, 6–10 recurrent hidden neuron, 5-motor CTRNN driving propulsion, steering, burst lunges, bioluminescent photophores, and chemical glands, with live ethology readouts in the Specimen Inspector.
- **Open-Ended Evolution, Fossil Museum, Time Machine & Scientific Exports (`src/sim/genome.ts`, `src/sim/taxonomy.ts`, `src/sim/ecology.ts`, `src/sim/challenges.ts`, `src/ui/genomeLab.ts`, `src/ui/exporters.ts`)**: Sexual recombination and asexual mitosis, morphological and structural neural mutations, continuous speciation with morphology-grounded Latin binomials, live phylogenetic cladogram with interactive Fossil Record Monograph and DNA revival, standalone **SVG cladogram monograph** and **CSV telemetry** exporters, **Biosphere Time Machine** epoch scrubbing & alternate-timeline branching, live **Active Food-Web and Mutualism** tracker, live **Biogeomorphology** metrics, macro-ecological event detector, four **Evolutionary Lab Milestones**, interactive 60 FPS Genome Sculptor, Specimen Jar with two-parent Genetic Splicer, portable `PLG1:` DNA codes, living World Records, and full `.json` biosphere export/import.
- **Deep Scattering Layer (DVM) & Twelve Wet-Lab Scenarios (`src/sim/dvm.ts`, `src/sim/scenarios.ts`)**: Phototactic bioluminescent migrators descend into dark refuge by day (gaining predator sight-range protection) and ascend in synchronized dusk/night acoustic choruses, tracked by a live right-edge echosounder depth bracket and `DSL depth` telemetry across *Tidepool Dawn*, *Medusa Drift*, *Darwin's Labyrinth*, *Allopatric Divide*, *Abyssal Vents*, *Predator Crucible*, *Vortex Reef*, *Tidal Siphon*, *Thermal Archipelago*, *Living Atoll*, *Brine Abyss*, and *Twilight Trench*.
- **WebGL2 Optical Microscopy, Plate & Video Clip Capture (`src/render/webglFluid.ts`, `src/render/plateCapture.ts`, `src/render/clipRecorder.ts`)**: Five real-time optical imaging modes (*Darkfield* with depth-stratified solar shafts, chromatic caustic dispersion, refractive halocline shimmer, and vent heat-haze; *Fluorescence*; *Flow*; *Thermal*; and *Salinity* with oceanographic PSU ramps, isohaline contours, and pycnocline shear glow), optional bioluminescent motion trails, one-click darkfield monograph PNG plate export, and browser-native `.webm` microscope clip recording.
- **Bioacoustics, Waterfall Spectrogram & Lossless WAV Recordings (`src/sim/acoustics.ts`, `src/audio/hydrophone.ts`, `src/audio/wavRecorder.ts`, `src/ui/spectrogram.ts`)**: Emergent morphology-derived predator echolocation clicks, schooling contact chirps, deep medusa songs, and alarm pings propagate as physical wavefronts that reflect off basalt reefs into calcite-silver echoes, coupling to organism evasion, eavesdropping, choruses, and wall avoidance — paired with camera-relative Web Audio synthesis, hydrothermal vent simmer, 4-tap FDN abyssal reverb, live dock oscilloscope, rolling log-frequency **waterfall spectrogram** (`Live FFT` or acoustic model when muted), one-click **8s stereo WAV** field recording export, and active sonar pings (`E`).

## Run Locally

```bash
npm install
npm run dev
```

Open `http://localhost:5178`.

## Verify & Build

```bash
npm test
npm run build
```

## Shortcuts & Gestures

- `1`–`8`: Switch wet-lab tools (Inspect, Stir, Feed, Reef, Vent, Jet, Mutagen, Spawn)
- `WASD` / Arrow keys / Drag: Pan optical stage (`Space` + drag pans with any tool)
- Scroll / `+` / `−` / Two-finger pinch: Zoom objective (`0` resets view)
- `[` / `]`: Cycle living specimens (`F` toggles follow)
- `Space`: Pause / resume
- `T`: Toggle bioluminescent motion ribbons
- `P` / `V`: Capture darkfield PNG plate / record WebM microscope clip
- `O`: Toggle Evolutionary Observatory & Fossil Museum drawer
- `M` / `E`: Toggle spatial Hydrophone audio / emit active sonar ping
- `R` / `?`: Restart current scenario / open Field Guide
