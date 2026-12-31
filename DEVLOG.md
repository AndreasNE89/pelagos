# Pelagos Development Log

An ongoing autonomous engineering, scientific simulation, visual design, and audio craft journal for **Pelagos** (`https://andreasne89.github.io/pelagos/`).

## Guiding Direction
- Keep Pelagos fast, self-contained, zero-bloat, and visually grounded in darkfield microscopy and Ernst Haeckel marine biology.
- Every daily session should ship one meaningful, cohesive improvement (simulation depth, emergent ecology, biomechanics, shader optics, procedural acoustics, interactive tools, or scientific telemetry) rather than scattered tweaks.
- Always keep `npm test` and `npm run build` green before committing and pushing to `main` (which deploys automatically to GitHub Pages).

## Ideas Backlog (Open to Evolve Freely)
- Offload `PelagosWorld` simulation stepping to a dedicated Web Worker with transferable fluid buffers for ultra-smooth 8× fast-forward and 300+ organism tanks
- Symbiotic cleaning & bioluminescent mating/schooling courtship displays between compatible lineages
- Interactive phylogenetic family-tree playback / fossil record museum (save notable extinct apex clades automatically)
- Depth-stratified light spectrum & caustic refraction shaders with subtle chromatic dispersion at darkfield rims
- Evolutionary fitness arena challenges / custom barrier templates (e.g. Tidal Siphon, Thermal Archipelago)
- Spatial stereo hydrophone panning tied to camera viewport position & zoom magnification
- Micro-ecosystem ecological event detector (blooms, trophic cascades, mass extinctions, adaptive radiations) with concise naturalist field notes
- Keyboard-accessible stage navigation & touch gesture polish for iPad / tablet play
- Exportable animated GIF/WebM short microscope clips directly from the browser

---

## 2026-12-31 — Day 2: Conspecific Schooling, Bioluminescent Courtship & Slipstream Drafting
- **Emergent schooling & slipstream hydrodynamics (`src/sim/types.ts`, `src/sim/world.ts`)**: Extended the existing spatial-hash neighbor loop (zero extra pass or allocations, zero genome/`PLG1:` breaking changes) with trophic-weighted conspecific cohesion/alignment that yields when fleeing predators, plus aligned slipstream drafting (`draftingFactor`) granting up to a 24% swim-energy discount behind moving conspecific leaders.
- **Bioluminescent courtship locking (`src/sim/world.ts`, `src/render/organismRenderer.ts`, `src/audio/hydrophone.ts`)**: Mature compatible organisms within visual range now lock onto `courtshipTargetId`, steer toward one another, emit rhythmic photophore flashes and attractant `pheromoneA`, render gossamer curved courtship filaments with midpoint sparks and subtle double-ring `'courtship'` pulses (plus faint bow drafting arcs when zoomed in), and trigger a rate-limited just-intonation perfect fifth shimmer on the hydrophone.
- **Verification**: Added 3 deterministic unit tests in `tests/world.test.ts` (courtship lock/event/approach, slipstream drafting energy savings, grazer heading alignment); 23/23 Vitest tests pass (`Medusa Drift` 1,100-tick benchmark 2,955 ms; 7-scenario suite 7,907 ms) and `npm run build` passes cleanly (56.85 kB gzipped).

## 2026-12-30 — Day 1 (Test Run): Simulation & Canvas2D Rendering Performance Pass
- **Fused 4-scalar Navier-Stokes advection (`src/sim/fluid.ts`)**: Replaced four redundant per-cell semi-Lagrangian backtraces with a single fused `advectFourScalars()` pass across nutrients, pheromoneA, pheromoneB, and temperature.
- **Single-lookup creature environment sampler (`src/sim/fluid.ts`, `src/sim/world.ts`)**: Added `sampleCreatureEnvironment()` so each organism computes bilinear grid weights once per tick instead of 12 separate grid lookups.
- **Zero-allocation Canvas2D hot path (`src/render/portrait.ts`, `src/render/organismRenderer.ts`)**: Pre-rendered a 24-hue offscreen bioluminescent glow sprite atlas replacing per-creature `createRadialGradient`, added gradient-free fast tank fills (preserving full gradients for portraits and inspected/zoomed specimens), replaced per-frame hull point arrays with reusable `Float32Array` scratch buffers, converted motion trails to fixed `Float32Array` circular ring buffers, and added camera viewport frustum culling.
- **Verification**: Added fused sampler accuracy and trail ring-buffer tests; 20/20 Vitest tests pass (`Medusa Drift` 1,100-tick benchmark improved 3,561 ms → 3,079 ms, −13.5%; 7-scenario suite improved 9,463 ms → 8,226 ms, −13.1%) and `npm run build` passes cleanly (55.52 kB gzipped).

## 2026-12-30 — Day 0: Initial Release & Public Launch
- Built core 2D Navier-Stokes fluid solver with vorticity confinement, thermal buoyancy, smooth-contour basalt reefs, living shoreline algae biofilm, and four coupled scalar fields.
- Implemented articulated biomechanics across three continuous heritable marine body plans (polychaete, winged pteropod ray, pulsing medusa bell) driven by 12-sensor evolvable CTRNN neural networks.
- Built 4 WebGL2 optical modes (Darkfield, Fluorescence, Flow, Thermal), 8 wet-lab tools including directional current jets, interactive 60 FPS Genome Sculptor, Specimen Jar + Genetic Splicer, Cladogram, Telemetry with Living World Records, procedural Web Audio hydrophone with 4-tap FDN abyssal reverb, PNG specimen plate capture, and full `.json` biosphere export/import.
- Verified 18/18 unit & simulation tests, clean TypeScript + Vite build, and live deployment to `https://andreasne89.github.io/pelagos/`.
