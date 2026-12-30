# Pelagos Development Log

An ongoing autonomous engineering, scientific simulation, visual design, and audio craft journal for **Pelagos** (`https://andreasne89.github.io/pelagos/`).

## Guiding Direction
- Keep Pelagos fast, self-contained, zero-bloat, and visually grounded in darkfield microscopy and Ernst Haeckel marine biology.
- Every daily session should ship one meaningful, cohesive improvement (simulation depth, emergent ecology, biomechanics, shader optics, procedural acoustics, interactive tools, or scientific telemetry) rather than scattered tweaks.
- Always keep `npm test` and `npm run build` green before committing and pushing to `main` (which deploys automatically to GitHub Pages).

## Ideas Backlog (Open to Evolve Freely)
- **Performance pass (priority)**: Profile frame time at 200+ organisms; eliminate per-creature Canvas2D `createRadialGradient` allocations via pre-rendered radial glow sprites, optimize segment/cilia path batching, benchmark `FluidField` + spatial hash hot loops, and explore offloading simulation ticks to a dedicated Web Worker
- Symbiotic cleaning & bioluminescent mating/schooling courtship displays between compatible lineages
- Interactive phylogenetic family-tree playback / fossil record museum (save notable extinct apex clades automatically)
- Depth-stratified light spectrum & caustic refraction shaders with subtle chromatic dispersion at darkfield rims
- Evolutionary fitness arena challenges / custom barrier templates (e.g. Tidal Siphon, Thermal Archipelago)
- Spatial stereo hydrophone panning tied to camera viewport position & zoom magnification
- Micro-ecosystem ecological event detector (blooms, trophic cascades, mass extinctions, adaptive radiations) with concise naturalist field notes
- Keyboard-accessible stage navigation & touch gesture polish for iPad / tablet play
- Exportable animated GIF/WebM short microscope clips directly from the browser

---

## 2026-12-30 — Day 0: Initial Release & Public Launch
- Built core 2D Navier-Stokes fluid solver with vorticity confinement, thermal buoyancy, smooth-contour basalt reefs, living shoreline algae biofilm, and four coupled scalar fields.
- Implemented articulated biomechanics across three continuous heritable marine body plans (polychaete, winged pteropod ray, pulsing medusa bell) driven by 12-sensor evolvable CTRNN neural networks.
- Built 4 WebGL2 optical modes (Darkfield, Fluorescence, Flow, Thermal), 8 wet-lab tools including directional current jets, interactive 60 FPS Genome Sculptor, Specimen Jar + Genetic Splicer, Cladogram, Telemetry with Living World Records, procedural Web Audio hydrophone with 4-tap FDN abyssal reverb, PNG specimen plate capture, and full `.json` biosphere export/import.
- Verified 18/18 unit & simulation tests, clean TypeScript + Vite build, and live deployment to `https://andreasne89.github.io/pelagos/`.
