# Pelagos

A real-time fluid-coupled artificial life and evolutionary darkfield microscope.

**Live app:** https://andreasne89.github.io/pelagos/

## What Is Simulated

- **2D Navier-Stokes Fluid Dynamics & Reef Biofilm (`src/sim/fluid.ts`)**: Incompressible Eulerian velocity solver with semi-Lagrangian advection, vorticity confinement, Gauss-Seidel pressure projection, Boussinesq hydrothermal buoyancy, paintable smooth-contour basalt reefs with living shoreline algae biofilm, and four coupled scalar fields (nutrients, attractant/alarm pheromones, temperature).
- **Three Continuous Marine Body Plans & Biomechanics (`src/sim/world.ts`, `src/render/portrait.ts`)**: Heritable continuous morphogens blend across segmented polychaetes, sweeping winged sea-angels (pteropods), and jet-pulsing jellyfish medusae with trailing stinging tentacles — all coupled two-way with the fluid field and feeding on dissolved nutrients, shoreline biofilm, and physical drifting organic detritus flakes.
- **Continuous-Time Recurrent Neural Networks (`src/sim/brain.ts`)**: Each organism runs a 12-sensor, 6–10 recurrent hidden neuron, 5-motor CTRNN driving propulsion, steering, burst lunges, bioluminescent photophores, and chemical glands.
- **Open-Ended Evolution, Speciation & Genome Sculptor (`src/sim/genome.ts`, `src/sim/taxonomy.ts`, `src/ui/genomeLab.ts`)**: Sexual recombination and asexual mitosis, morphological and structural neural mutations, continuous speciation with morphology-grounded Latin binomials, live phylogenetic cladogram, interactive 60 FPS Genome Sculptor, Specimen Jar with two-parent Genetic Splicer, portable `PLG1:` DNA codes, living World Records, and full `.json` biosphere export/import.
- **Seven Handcrafted Wet-Lab Scenarios (`src/sim/scenarios.ts`)**: *Tidepool Dawn*, *Medusa Drift*, *Darwin's Labyrinth*, *Allopatric Divide*, *Abyssal Vents*, *Predator Crucible*, and *Vortex Reef*.
- **WebGL2 Optical Microscopy & Plate Capture (`src/render/webglFluid.ts`, `src/render/plateCapture.ts`)**: Four real-time optical imaging modes (*Darkfield*, *Fluorescence*, *Flow*, *Thermal*), optional bioluminescent motion trails, and one-click darkfield monograph PNG plate export.
- **Procedural Hydrophone Audio (`src/audio/hydrophone.ts`)**: Web Audio synthesis with a 4-tap Feedback Delay Network abyssal reverb, live dock oscilloscope, fluid ambience, mitosis/speciation harmonics, medusa jet pulses, and specimen neural sonification.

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

## Shortcuts

- `1`–`8`: Switch wet-lab tools (Inspect, Stir, Feed, Reef, Vent, Jet, Mutagen, Spawn)
- `Space`: Pause / resume (hold + drag to pan)
- Scroll / double-click: Zoom and focus on any organism (`0` resets view)
- `F`: Follow inspected specimen
- `T`: Toggle bioluminescent motion trails
- `P`: Capture darkfield specimen plate PNG
- `O`: Toggle Evolutionary Observatory drawer
- `M`: Toggle Hydrophone audio
- `R`: Restart current scenario
