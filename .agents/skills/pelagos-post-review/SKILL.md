---
name: pelagos-post-review
description: >-
  Runs a mandatory post-implementation code, test, build, and live-browser QA
  review for Pelagos before committing or claiming completion. Use automatically
  after any code, simulation, shader, audio, scenario, or UI change in Pelagos.
---

# Pelagos Post-Change Review

Run this review after completing any implementation change in Pelagos and before committing, pushing, or reporting the task complete.

## 1. Diff & Engineering Hygiene Review
Run `git status --short && git diff --stat` and inspect changed files for:
- **Hot-loop & GC discipline (`src/sim/`, `src/render/`)**: No per-tick or per-frame object/array/CanvasGradient allocations in organism or fluid loops; verify typed scratch buffers and ring buffers stay bounded.
- **Backward compatibility**: Ensure `PLG1:` DNA codec (`src/sim/genome.ts`) and `WorldSnapshotV1` (`src/sim/world.ts`) remain lossless and backward-compatible.
- **UI & DOM stability (`src/ui/`)**: Live panels (`ObservatoryDrawer`, `SpecimenInspector`) must update in place or use keyed DOM reconciliation so live ticks never drop clicks or reset scroll/focus; escape or use `textContent` for dynamic labels.
- **Scope & bloat**: Remove unused imports, dead code, debug logs, or redundant CSS.

## 2. Automated Tests & Production Build Gate
Run:
```bash
npm test && npm run build
```
Confirm:
- Every Vitest suite passes with zero skipped or flaky assertions.
- New or changed behavior has targeted unit tests under `tests/`.
- `tsc --noEmit && vite build` succeeds with zero TypeScript or bundler errors.

## 3. Live Browser Visual, Interaction & Responsive QA
When changes touch rendering, shaders, audio, UI, controls, or scenarios:
1. Start `npm run dev` as a background daemon and note the local port Vite binds to.
2. Dispatch the `browser` subagent against that exact `http://localhost:<port>/` URL to audit:
   - **Console cleanliness**: 0 console errors, 0 warnings, 0 WebGL2 shader errors.
   - **Desktop (`~1360×820`)**: Top bar, bottom dock, calibrated scale bar padding/clearance, Specimen Inspector fit above the fold, all 4 optical modes (`Darkfield`, `Fluorescence`, `Flow`, `Thermal`), and every newly added/modified feature or scenario.
   - **Live unpaused interactions**: Click Cladogram filters/rows, Specimen Inspector controls, modals (`?` Field Guide, Genome Sculptor), and `Space` pause/resume while the simulation is running.
   - **Tablet (`~880×768`)**: Bottom dock wraps without clipping `Sound off` or `Observatory`, and the calibrated scale bar stays clear of the dock.
   - **Accessibility**: Modals carry `role="dialog"` / `aria-modal="true"`, move focus on open, and restore focus on `Escape`.
3. Stop the `npm run dev` background daemon once browser QA finishes.

## 4. Fix & Re-Verify Loop
If step 1, 2, or 3 uncovers any defect:
1. Fix every reported defect cleanly.
2. Add or expand unit tests in `tests/` covering the bug or behavior.
3. Re-verify the failed check in Chrome (if UI/visual) and re-run `npm test && npm run build` after the final edit.

## 5. Ship & CI Confirmation
1. Update `DEVLOG.md` (and `README.md` if features, scenarios, or shortcuts changed).
2. Commit cleanly on `main` and `git push`.
3. Confirm the GitHub Pages workflow passes via `gh run list -R AndreasNE89/pelagos -L 3`.
