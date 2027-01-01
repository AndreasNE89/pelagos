import {
  CurrentProfile,
  FLUID_COLS,
  FLUID_ROWS,
  Genome,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from './types';
import { clamp } from './prng';

export interface Vec2Out {
  x: number;
  y: number;
}

export interface ScalarSampleOut {
  nutrients: number;
  pheromoneA: number;
  pheromoneB: number;
  temp: number;
  salinity?: number;
}

export interface CreatureFluidEnv {
  vx: number;
  vy: number;
  curl: number;
  nutrients: number;
  pheromoneA: number;
  pheromoneB: number;
  temp: number;
  salinity?: number;
  gradNx: number;
  gradNy: number;
  gradAx: number;
  gradAy: number;
}

export interface OsmoticNiche {
  optimalSalinity: number;
  tolerance: number;
  optimalPsu: number;
  label: 'Brackish' | 'Marine' | 'Halophile' | 'Euryhaline';
}

/** Zero-allocation helper computing heritable osmotic optimum (0.16..0.86) from existing genome genes. */
export function computeOsmoticOptimal(g: Genome): number {
  return clamp(
    0.24 + g.membraneAlpha * 0.32 + g.spineArmor * 0.22 + (g.preferredTemp - 0.3) * 0.18,
    0.16,
    0.86
  );
}

/** Zero-allocation helper computing heritable salinity tolerance bandwidth from existing genome genes. */
export function computeOsmoticTolerance(g: Genome): number {
  return 0.21 + (1 - g.iridescence * 0.35) * 0.14;
}

/**
 * Derive an organism's heritable osmotic niche purely from existing PLG1 genome traits
 * (100% backward-compatible with saved DNA strings and biosphere snapshots).
 */
export function computeOsmoticNiche(g: Genome): OsmoticNiche {
  const optimalSalinity = computeOsmoticOptimal(g);
  const tolerance = computeOsmoticTolerance(g);
  const optimalPsu = Math.round(5 + optimalSalinity * 60);
  const label: OsmoticNiche['label'] =
    tolerance >= 0.32
      ? 'Euryhaline'
      : optimalSalinity < 0.38
        ? 'Brackish'
        : optimalSalinity > 0.62
          ? 'Halophile'
          : 'Marine';
  return { optimalSalinity, tolerance, optimalPsu, label };
}

const NO_EROSION: Readonly<{ eroded: boolean; nutrientReleased: number }> = Object.freeze({
  eroded: false,
  nutrientReleased: 0,
});

/**
 * 2D Eulerian Navier-Stokes incompressible fluid solver with:
 * - Semi-Lagrangian advection (obstacle-aware ray clamping)
 * - Vorticity confinement for crisp swirling wakes & eddies
 * - Red-black Gauss-Seidel / Jacobi pressure projection (divergence-free velocity)
 * - Solid basalt reef obstacle boundaries (paintable at runtime)
 * - Boussinesq thermal buoyancy convection from hydrothermal vents
 * - 4 coupled scalar fields: nutrients, attractant pheromone, alarm pheromone, temperature
 */
export class FluidField {
  readonly cols: number;
  readonly rows: number;
  readonly size: number;
  readonly cellW: number;
  readonly cellH: number;

  // Velocity fields (world units / second)
  u: Float32Array;
  v: Float32Array;
  private u0: Float32Array;
  private v0: Float32Array;

  // Pressure projection & vorticity scratch buffers
  curl: Float32Array;
  private div: Float32Array;
  private p: Float32Array;

  // Coupled biochemical, thermal & thermohaline scalar fields
  nutrients: Float32Array;
  private nutrients0: Float32Array;
  pheromoneA: Float32Array;
  private pheromoneA0: Float32Array;
  pheromoneB: Float32Array;
  private pheromoneB0: Float32Array;
  temp: Float32Array;
  private temp0: Float32Array;
  salinity: Float32Array;
  private salinity0: Float32Array;

  // Solid obstacle mask (0 = fluid, 1 = solid rock) + smooth density field + living shoreline biofilm
  solid: Uint8Array;
  solidDensity: Float32Array;
  biofilm: Float32Array;
  private solidScratch: Float32Array;

  // Living biogeomorphology counters (accreted / bio-eroded reef cells)
  accretedCells = 0;
  erodedCells = 0;
  reefCoveragePct = 0;

  // Cached global stats
  meanKineticEnergy = 0;
  meanNutrients = 0;
  meanSalinity = 0.5;
  haloclineContrast = 0;

  constructor(cols = FLUID_COLS, rows = FLUID_ROWS) {
    this.cols = cols;
    this.rows = rows;
    this.size = cols * rows;
    this.cellW = WORLD_WIDTH / cols;
    this.cellH = WORLD_HEIGHT / rows;

    this.u = new Float32Array(this.size);
    this.v = new Float32Array(this.size);
    this.u0 = new Float32Array(this.size);
    this.v0 = new Float32Array(this.size);
    this.curl = new Float32Array(this.size);
    this.div = new Float32Array(this.size);
    this.p = new Float32Array(this.size);

    this.nutrients = new Float32Array(this.size);
    this.nutrients0 = new Float32Array(this.size);
    this.pheromoneA = new Float32Array(this.size);
    this.pheromoneA0 = new Float32Array(this.size);
    this.pheromoneB = new Float32Array(this.size);
    this.pheromoneB0 = new Float32Array(this.size);
    this.temp = new Float32Array(this.size);
    this.temp0 = new Float32Array(this.size);
    this.salinity = new Float32Array(this.size);
    this.salinity0 = new Float32Array(this.size);
    this.solid = new Uint8Array(this.size);
    this.solidDensity = new Float32Array(this.size);
    this.biofilm = new Float32Array(this.size);
    this.solidScratch = new Float32Array(this.size);

    this.reset(0.26, 0.5);
  }

  reset(ambientTemp = 0.26, ambientSalinity = 0.5): void {
    this.u.fill(0);
    this.v.fill(0);
    this.u0.fill(0);
    this.v0.fill(0);
    this.curl.fill(0);
    this.div.fill(0);
    this.p.fill(0);
    this.nutrients.fill(0.42);
    this.nutrients0.fill(0.42);
    this.pheromoneA.fill(0);
    this.pheromoneA0.fill(0);
    this.pheromoneB.fill(0);
    this.pheromoneB0.fill(0);
    this.temp.fill(ambientTemp);
    this.temp0.fill(ambientTemp);
    this.salinity.fill(ambientSalinity);
    this.salinity0.fill(ambientSalinity);
    this.solid.fill(0);
    this.solidDensity.fill(0);
    this.biofilm.fill(0);
    this.solidScratch.fill(0);
    this.accretedCells = 0;
    this.erodedCells = 0;
    this.reefCoveragePct = 0;
    this.meanKineticEnergy = 0;
    this.meanNutrients = 0.42;
    this.meanSalinity = ambientSalinity;
    this.haloclineContrast = 0;
  }

  idx(i: number, j: number): number {
    return j * this.cols + i;
  }

  worldToGridX(wx: number): number {
    return (wx / WORLD_WIDTH) * this.cols - 0.5;
  }

  worldToGridY(wy: number): number {
    return (wy / WORLD_HEIGHT) * this.rows - 0.5;
  }

  /** Advance fluid momentum, pressure projection, vorticity, thermohaline buoyancy, and scalar chemistry. */
  step(
    dt: number,
    viscosity: number,
    vorticityStrength: number,
    ambientTemp: number,
    currentProfile: CurrentProfile,
    sunlightWest: number,
    sunlightEast: number,
    nutrientRegen: number,
    simTime: number,
    ambientSalinity = 0.5,
    haloclineStrength = 0
  ): void {
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;

    // 1. Background oceanic currents + Boussinesq thermohaline buoyancy
    this.applyForcing(dt, ambientTemp, currentProfile, simTime, ambientSalinity);

    // 2. Vorticity confinement (preserves swirling wakes and counter-rotating eddies)
    if (vorticityStrength > 0.001) {
      this.applyVorticityConfinement(dt, vorticityStrength);
    }

    // 3. Mild viscous damping (keeps high-frequency grid noise clean without killing eddies)
    const damp = Math.exp(-viscosity * 8.0 * dt);
    const maxSpeed = 340;
    for (let k = 0; k < this.size; k++) {
      if (solid[k]) {
        this.u[k] = 0;
        this.v[k] = 0;
      } else {
        this.u[k] = clamp(this.u[k] * damp, -maxSpeed, maxSpeed);
        this.v[k] = clamp(this.v[k] * damp, -maxSpeed, maxSpeed);
      }
    }

    // 4. First divergence-free projection
    this.project(7);

    // 5. Semi-Lagrangian velocity self-advection
    this.u0.set(this.u);
    this.v0.set(this.v);
    this.advect(this.u, this.u0, this.u0, this.v0, dt, 1);
    this.advect(this.v, this.v0, this.u0, this.v0, dt, 2);

    // 6. Second divergence-free projection (Stable Fluids guarantee)
    this.project(9);

    // 7. Fused single-backtrace Semi-Lagrangian advection across all 5 biochemical, thermal & salinity fields
    this.nutrients0.set(this.nutrients);
    this.pheromoneA0.set(this.pheromoneA);
    this.pheromoneB0.set(this.pheromoneB);
    this.temp0.set(this.temp);
    this.salinity0.set(this.salinity);
    this.advectFiveScalars(dt);

    // 8. Diffuse + phototrophic nutrient regeneration + chemical decay + thermal & salinity dynamics
    const nDiff = 0.06 * dt;
    const pDiff = 0.14 * dt;
    const tDiff = 0.16 * dt;
    const sDiff = 0.025 * dt; // Salt diffuses much slower than heat (enables double-diffusive plumes & persistent brine pools)
    const decayA = Math.exp(-0.28 * dt);
    const decayB = Math.exp(-0.48 * dt);
    const tempRelax = 1 - Math.exp(-0.18 * dt);
    const haloReplenish = haloclineStrength > 0.001 ? clamp(haloclineStrength * 0.22 * dt, 0, 0.5) : 0;

    this.nutrients0.set(this.nutrients);
    this.pheromoneA0.set(this.pheromoneA);
    this.pheromoneB0.set(this.pheromoneB);
    this.temp0.set(this.temp);
    this.salinity0.set(this.salinity);

    let sumKE = 0;
    let sumNutrients = 0;
    let sumSalinity = 0;
    let openCells = 0;
    let topSalSum = 0;
    let topSalCount = 0;
    let botSalSum = 0;
    let botSalCount = 0;
    const halfCols = cols * 0.5;
    const thirdRows = Math.floor(rows / 3);
    const botThirdStart = rows - thirdRows;

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      // Subtle vertical illumination gradient (top water receives slightly more light)
      const depthFactor = 1.08 - 0.24 * (j / rows);
      const isSurfaceBand = j <= 3;
      const isFloorBand = j >= rows - 4;
      const inTopThird = j < thirdRows;
      const inBotThird = j >= botThirdStart;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) {
          this.nutrients[k] = 0;
          this.pheromoneA[k] = 0;
          this.pheromoneB[k] = 0;
          this.temp[k] = ambientTemp;
          this.salinity[k] = ambientSalinity;
          continue;
        }
        openCells++;

        // 4-neighbor Laplacian respecting solid boundaries
        let nSum = 0;
        let aSum = 0;
        let bSum = 0;
        let tSum = 0;
        let sSum = 0;
        let count = 0;

        const kL = k - 1;
        const kR = k + 1;
        const kU = k - cols;
        const kD = k + cols;

        if (!solid[kL]) {
          nSum += this.nutrients0[kL];
          aSum += this.pheromoneA0[kL];
          bSum += this.pheromoneB0[kL];
          tSum += this.temp0[kL];
          sSum += this.salinity0[kL];
          count++;
        }
        if (!solid[kR]) {
          nSum += this.nutrients0[kR];
          aSum += this.pheromoneA0[kR];
          bSum += this.pheromoneB0[kR];
          tSum += this.temp0[kR];
          sSum += this.salinity0[kR];
          count++;
        }
        if (!solid[kU]) {
          nSum += this.nutrients0[kU];
          aSum += this.pheromoneA0[kU];
          bSum += this.pheromoneB0[kU];
          tSum += this.temp0[kU];
          sSum += this.salinity0[kU];
          count++;
        }
        if (!solid[kD]) {
          nSum += this.nutrients0[kD];
          aSum += this.pheromoneA0[kD];
          bSum += this.pheromoneB0[kD];
          tSum += this.temp0[kD];
          sSum += this.salinity0[kD];
          count++;
        }

        const cN = this.nutrients0[k];
        const cA = this.pheromoneA0[k];
        const cB = this.pheromoneB0[k];
        const cT = this.temp0[k];
        const cS = this.salinity0[k];

        // Living algae biofilm grows organically along open water cells bordering basalt reefs!
        const touchesRock = solid[kL] || solid[kR] || solid[kU] || solid[kD];
        if (touchesRock) {
          const sunLocalRock = (i < halfCols ? sunlightWest : sunlightEast) * depthFactor;
          const nutrientFuel = Math.max(nutrientRegen, Math.min(1.8, cN * 1.25));
          const growth = (0.048 * sunLocalRock + 0.032 * Math.max(0, cT - 0.35)) * nutrientFuel * dt;
          this.biofilm[k] = clamp(this.biofilm[k] + growth * (1 - this.biofilm[k]), 0, 1.0);
          // Mature reef biofilm gently sheds trace dissolved nutrients into passing currents
          if (this.biofilm[k] > 0.35) {
            this.nutrients[k] = clamp(this.nutrients[k] + this.biofilm[k] * 0.015 * dt, 0, 2.4);
          }
        } else if (this.biofilm[k] > 0) {
          this.biofilm[k] = Math.max(0, this.biofilm[k] - 0.12 * dt);
        }

        let nextN = count > 0 ? cN + nDiff * (nSum - count * cN) : cN;
        const sunLocal = (i < halfCols ? sunlightWest : sunlightEast) * depthFactor;
        // Logistic phytoplankton bloom growth toward sunlit equilibrium (0.95)
        if (sunLocal > 0.01 && nutrientRegen > 0) {
          const target = Math.min(1.05, 0.72 * sunLocal);
          if (nextN < target) {
            nextN += (0.016 + 0.042 * nextN) * sunLocal * nutrientRegen * (1 - nextN / (target + 0.12)) * dt;
          }
        }
        // Very slow sedimentation of extreme nutrient spikes
        if (nextN > 1.35) {
          nextN *= Math.exp(-0.08 * dt);
        }
        nextN = clamp(nextN, 0, 2.4);
        this.nutrients[k] = nextN;

        const nextA = (count > 0 ? cA + pDiff * (aSum - count * cA) : cA) * decayA;
        const nextB = (count > 0 ? cB + pDiff * (bSum - count * cB) : cB) * decayB;
        this.pheromoneA[k] = clamp(nextA, 0, 1.8);
        this.pheromoneB[k] = clamp(nextB, 0, 1.8);

        let nextT = count > 0 ? cT + tDiff * (tSum - count * cT) : cT;
        nextT += (ambientTemp - nextT) * tempRelax;
        this.temp[k] = clamp(nextT, 0.02, 1.0);

        let nextS = count > 0 ? cS + sDiff * (sSum - count * cS) : cS;
        if (haloReplenish > 0) {
          if (isSurfaceBand) {
            nextS += (0.22 - nextS) * haloReplenish;
          } else if (isFloorBand) {
            nextS += (0.88 - nextS) * haloReplenish;
          }
        }
        nextS = clamp(nextS, 0.05, 0.98);
        this.salinity[k] = nextS;

        const ux = this.u[k];
        const vy = this.v[k];
        sumKE += 0.5 * (ux * ux + vy * vy);
        sumNutrients += nextN;
        sumSalinity += nextS;
        if (inTopThird) {
          topSalSum += nextS;
          topSalCount++;
        } else if (inBotThird) {
          botSalSum += nextS;
          botSalCount++;
        }
      }
    }

    this.applyScalarBoundaries(this.nutrients);
    this.applyScalarBoundaries(this.pheromoneA);
    this.applyScalarBoundaries(this.pheromoneB);
    this.applyScalarBoundaries(this.temp);
    this.applyScalarBoundaries(this.salinity);

    // Refresh vorticity array for hydrodynamic rendering & organism shear sensors
    this.computeCurl();

    this.meanKineticEnergy = openCells > 0 ? sumKE / openCells : 0;
    this.meanNutrients = openCells > 0 ? sumNutrients / openCells : 0;
    this.meanSalinity = openCells > 0 ? sumSalinity / openCells : ambientSalinity;
    const topMean = topSalCount > 0 ? topSalSum / topSalCount : this.meanSalinity;
    const botMean = botSalCount > 0 ? botSalSum / botSalCount : this.meanSalinity;
    this.haloclineContrast = botMean - topMean;
  }

  private applyForcing(
    dt: number,
    ambientTemp: number,
    profile: CurrentProfile,
    simTime: number,
    ambientSalinity = 0.5
  ): void {
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;
    const buoyancyGain = 95.0 * dt;
    const halineGain = 48.0 * dt;

    for (let j = 1; j < rows - 1; j++) {
      const ny = (j + 0.5) / rows - 0.5; // -0.5..0.5
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;

        // Thermal buoyancy: warmer water rises (-y), colder water sinks (+y)
        const dT = this.temp[k] - ambientTemp;
        if (Math.abs(dT) > 0.005) {
          this.v[k] -= dT * buoyancyGain;
        }

        // Haline buoyancy: denser salty water sinks (+y), fresher brackish water rises (-y)
        const dS = this.salinity[k] - ambientSalinity;
        if (Math.abs(dS) > 0.005) {
          this.v[k] += dS * halineGain;
        }

        // Background oceanic currents
        if (profile !== 'none') {
          const nx = (i + 0.5) / cols - 0.5; // -0.5..0.5
          if (profile === 'gentle-gyre') {
            const breathe = 0.78 + 0.22 * Math.sin(simTime * 0.16);
            this.u[k] += -ny * 14.0 * breathe * dt;
            this.v[k] += nx * 9.0 * breathe * dt;
          } else if (profile === 'twin-vortex') {
            // Two counter-rotating tidal eddies left & right of center
            const lx = nx + 0.24;
            const rx = nx - 0.24;
            const rL = Math.hypot(lx, ny) + 0.08;
            const rR = Math.hypot(rx, ny) + 0.08;
            const wL = Math.exp(-rL * rL * 14.0) * 52.0 * dt;
            const wR = Math.exp(-rR * rR * 14.0) * 52.0 * dt;
            this.u[k] += (-ny / rL) * wL + (ny / rR) * wR;
            this.v[k] += (lx / rL) * wL + (-rx / rR) * wR;
          } else if (profile === 'upwelling') {
            // Warm deep-sea convective sweep
            const wave = Math.sin(nx * Math.PI * 3.0 + simTime * 0.25);
            this.u[k] += wave * 12.0 * dt;
            this.v[k] -= Math.cos(nx * Math.PI * 2.0) * 8.0 * dt;
          }
        }
      }
    }
  }

  private computeCurl(): void {
    const cols = this.cols;
    const rows = this.rows;
    const inv2Dx = 0.5 / this.cellW;
    const inv2Dy = 0.5 / this.cellH;
    const u = this.u;
    const v = this.v;
    const curl = this.curl;
    const solid = this.solid;

    curl.fill(0);
    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;
        const dvdx = (v[k + 1] - v[k - 1]) * inv2Dx;
        const dudy = (u[k + cols] - u[k - cols]) * inv2Dy;
        curl[k] = dvdx - dudy;
      }
    }
  }

  private applyVorticityConfinement(dt: number, strength: number): void {
    this.computeCurl();
    const cols = this.cols;
    const rows = this.rows;
    const curl = this.curl;
    const solid = this.solid;
    const eps = strength * this.cellW * dt;

    for (let j = 2; j < rows - 2; j++) {
      const rowOff = j * cols;
      for (let i = 2; i < cols - 2; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;
        const gx = Math.abs(curl[k + 1]) - Math.abs(curl[k - 1]);
        const gy = Math.abs(curl[k + cols]) - Math.abs(curl[k - cols]);
        const mag = Math.hypot(gx, gy) + 1e-5;
        const nx = gx / mag;
        const ny = gy / mag;
        const w = curl[k];
        this.u[k] += ny * w * eps;
        this.v[k] -= nx * w * eps;
      }
    }
  }

  /**
   * Enforce ∇·u = 0 via Gauss-Seidel pressure Poisson solve with solid obstacle Neumann BCs.
   */
  private project(iterations: number): void {
    const cols = this.cols;
    const rows = this.rows;
    const u = this.u;
    const v = this.v;
    const div = this.div;
    const p = this.p;
    const solid = this.solid;

    this.applyVelocityBoundaries();
    div.fill(0);
    p.fill(0);

    const halfInvDx = 0.5 / this.cellW;
    const halfInvDy = 0.5 / this.cellH;
    const dx2 = this.cellW * this.cellW;

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;
        const uR = solid[k + 1] ? 0 : u[k + 1];
        const uL = solid[k - 1] ? 0 : u[k - 1];
        const vD = solid[k + cols] ? 0 : v[k + cols];
        const vU = solid[k - cols] ? 0 : v[k - cols];
        div[k] = -((uR - uL) * halfInvDx + (vD - vU) * halfInvDy) * dx2;
      }
    }

    // In-place Gauss-Seidel converges ~2x faster than Jacobi for smooth incompressible flow
    for (let iter = 0; iter < iterations; iter++) {
      for (let j = 1; j < rows - 1; j++) {
        const rowOff = j * cols;
        for (let i = 1; i < cols - 1; i++) {
          const k = rowOff + i;
          if (solid[k]) continue;
          let sum = div[k];
          let open = 0;
          if (!solid[k - 1]) {
            sum += p[k - 1];
            open++;
          }
          if (!solid[k + 1]) {
            sum += p[k + 1];
            open++;
          }
          if (!solid[k - cols]) {
            sum += p[k - cols];
            open++;
          }
          if (!solid[k + cols]) {
            sum += p[k + cols];
            open++;
          }
          if (open > 0) {
            p[k] = sum / open;
          }
        }
      }
      this.applyScalarBoundaries(p);
    }

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) {
          u[k] = 0;
          v[k] = 0;
          continue;
        }
        const pC = p[k];
        const pR = solid[k + 1] ? pC : p[k + 1];
        const pL = solid[k - 1] ? pC : p[k - 1];
        const pD = solid[k + cols] ? pC : p[k + cols];
        const pU = solid[k - cols] ? pC : p[k - cols];
        u[k] -= (pR - pL) * halfInvDx;
        v[k] -= (pD - pU) * halfInvDy;
      }
    }
    this.applyVelocityBoundaries();
  }

  private advect(
    dst: Float32Array,
    src: Float32Array,
    velU: Float32Array,
    velV: Float32Array,
    dt: number,
    boundaryType: 0 | 1 | 2
  ): void {
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;
    const dtX = dt / this.cellW;
    const dtY = dt / this.cellH;
    const maxI = cols - 1.501;
    const maxJ = rows - 1.501;

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) {
          dst[k] = 0;
          continue;
        }
        let x = i - velU[k] * dtX;
        let y = j - velV[k] * dtY;

        x = clamp(x, 0.5, maxI);
        y = clamp(y, 0.5, maxJ);

        // If backtrace enters a solid cell, pull halfway back to prevent leakage across rock walls
        const checkI = Math.round(x);
        const checkJ = Math.round(y);
        if (solid[checkJ * cols + checkI]) {
          x = i;
          y = j;
        }

        const i0 = Math.floor(x);
        const j0 = Math.floor(y);
        const i1 = Math.min(i0 + 1, cols - 1);
        const j1 = Math.min(j0 + 1, rows - 1);
        const sx = x - i0;
        const sy = y - j0;

        const k00 = j0 * cols + i0;
        const k10 = j0 * cols + i1;
        const k01 = j1 * cols + i0;
        const k11 = j1 * cols + i1;

        const v00 = solid[k00] ? src[k] : src[k00];
        const v10 = solid[k10] ? src[k] : src[k10];
        const v01 = solid[k01] ? src[k] : src[k01];
        const v11 = solid[k11] ? src[k] : src[k11];

        const top = v00 + (v10 - v00) * sx;
        const bot = v01 + (v11 - v01) * sx;
        dst[k] = top + (bot - top) * sy;
      }
    }

    if (boundaryType === 0) {
      this.applyScalarBoundaries(dst);
    } else if (boundaryType === 1) {
      this.applyVelocityUBoundaries(dst);
    } else {
      this.applyVelocityVBoundaries(dst);
    }
  }

  /**
   * Fused semi-Lagrangian advection computing the fluid backtrace ONCE per cell
   * and interpolating nutrients, pheromoneA, pheromoneB, temperature, and salinity together.
   */
  private advectFiveScalars(dt: number): void {
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;
    const velU = this.u;
    const velV = this.v;
    const nSrc = this.nutrients0;
    const aSrc = this.pheromoneA0;
    const bSrc = this.pheromoneB0;
    const tSrc = this.temp0;
    const sSrc = this.salinity0;
    const nDst = this.nutrients;
    const aDst = this.pheromoneA;
    const bDst = this.pheromoneB;
    const tDst = this.temp;
    const sDst = this.salinity;

    const dtX = dt / this.cellW;
    const dtY = dt / this.cellH;
    const maxI = cols - 1.501;
    const maxJ = rows - 1.501;

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) {
          nDst[k] = 0;
          aDst[k] = 0;
          bDst[k] = 0;
          tDst[k] = 0;
          sDst[k] = sSrc[k];
          continue;
        }
        let x = i - velU[k] * dtX;
        let y = j - velV[k] * dtY;

        x = clamp(x, 0.5, maxI);
        y = clamp(y, 0.5, maxJ);

        const checkI = Math.round(x);
        const checkJ = Math.round(y);
        if (solid[checkJ * cols + checkI]) {
          x = i;
          y = j;
        }

        const i0 = Math.floor(x);
        const j0 = Math.floor(y);
        const i1 = Math.min(i0 + 1, cols - 1);
        const j1 = Math.min(j0 + 1, rows - 1);
        const sx = x - i0;
        const sy = y - j0;

        const k00 = j0 * cols + i0;
        const k10 = j0 * cols + i1;
        const k01 = j1 * cols + i0;
        const k11 = j1 * cols + i1;

        const s00 = solid[k00];
        const s10 = solid[k10];
        const s01 = solid[k01];
        const s11 = solid[k11];

        const w00 = (1 - sx) * (1 - sy);
        const w10 = sx * (1 - sy);
        const w01 = (1 - sx) * sy;
        const w11 = sx * sy;

        nDst[k] =
          (s00 ? nSrc[k] : nSrc[k00]) * w00 +
          (s10 ? nSrc[k] : nSrc[k10]) * w10 +
          (s01 ? nSrc[k] : nSrc[k01]) * w01 +
          (s11 ? nSrc[k] : nSrc[k11]) * w11;

        aDst[k] =
          (s00 ? aSrc[k] : aSrc[k00]) * w00 +
          (s10 ? aSrc[k] : aSrc[k10]) * w10 +
          (s01 ? aSrc[k] : aSrc[k01]) * w01 +
          (s11 ? aSrc[k] : aSrc[k11]) * w11;

        bDst[k] =
          (s00 ? bSrc[k] : bSrc[k00]) * w00 +
          (s10 ? bSrc[k] : bSrc[k10]) * w10 +
          (s01 ? bSrc[k] : bSrc[k01]) * w01 +
          (s11 ? bSrc[k] : bSrc[k11]) * w11;

        tDst[k] =
          (s00 ? tSrc[k] : tSrc[k00]) * w00 +
          (s10 ? tSrc[k] : tSrc[k10]) * w10 +
          (s01 ? tSrc[k] : tSrc[k01]) * w01 +
          (s11 ? tSrc[k] : tSrc[k11]) * w11;

        sDst[k] =
          (s00 ? sSrc[k] : sSrc[k00]) * w00 +
          (s10 ? sSrc[k] : sSrc[k10]) * w10 +
          (s01 ? sSrc[k] : sSrc[k01]) * w01 +
          (s11 ? sSrc[k] : sSrc[k11]) * w11;
      }
    }

    this.applyScalarBoundaries(nDst);
    this.applyScalarBoundaries(aDst);
    this.applyScalarBoundaries(bDst);
    this.applyScalarBoundaries(tDst);
    this.applyScalarBoundaries(sDst);
  }

  private applyVelocityBoundaries(): void {
    this.applyVelocityUBoundaries(this.u);
    this.applyVelocityVBoundaries(this.v);
  }

  private applyVelocityUBoundaries(u: Float32Array): void {
    const cols = this.cols;
    const rows = this.rows;
    for (let j = 1; j < rows - 1; j++) {
      u[j * cols] = 0;
      u[j * cols + cols - 1] = 0;
    }
    for (let i = 0; i < cols; i++) {
      u[i] = u[cols + i];
      u[(rows - 1) * cols + i] = u[(rows - 2) * cols + i];
    }
  }

  private applyVelocityVBoundaries(v: Float32Array): void {
    const cols = this.cols;
    const rows = this.rows;
    for (let i = 1; i < cols - 1; i++) {
      v[i] = 0;
      v[(rows - 1) * cols + i] = 0;
    }
    for (let j = 0; j < rows; j++) {
      v[j * cols] = v[j * cols + 1];
      v[j * cols + cols - 1] = v[j * cols + cols - 2];
    }
  }

  private applyScalarBoundaries(field: Float32Array): void {
    const cols = this.cols;
    const rows = this.rows;
    for (let i = 1; i < cols - 1; i++) {
      field[i] = field[cols + i];
      field[(rows - 1) * cols + i] = field[(rows - 2) * cols + i];
    }
    for (let j = 0; j < rows; j++) {
      field[j * cols] = field[j * cols + 1];
      field[j * cols + cols - 1] = field[j * cols + cols - 2];
    }
  }

  /** Compute RMS velocity divergence across open interior fluid cells (for physics verification). */
  computeMaxDivergence(): number {
    const cols = this.cols;
    const rows = this.rows;
    const halfInvDx = 0.5 / this.cellW;
    const halfInvDy = 0.5 / this.cellH;
    let maxDiv = 0;
    for (let j = 2; j < rows - 2; j++) {
      const rowOff = j * cols;
      for (let i = 2; i < cols - 2; i++) {
        const k = rowOff + i;
        if (this.solid[k]) continue;
        if (this.solid[k - 1] || this.solid[k + 1] || this.solid[k - cols] || this.solid[k + cols]) {
          continue;
        }
        const d = Math.abs(
          (this.u[k + 1] - this.u[k - 1]) * halfInvDx +
            (this.v[k + cols] - this.v[k - cols]) * halfInvDy
        );
        if (d > maxDiv) maxDiv = d;
      }
    }
    return maxDiv;
  }

  /** Bilinear sample of a grid field at world coordinates (wx, wy). */
  private sampleBilinear(field: Float32Array, wx: number, wy: number): number {
    const gx = clamp(this.worldToGridX(wx), 0.5, this.cols - 1.501);
    const gy = clamp(this.worldToGridY(wy), 0.5, this.rows - 1.501);
    const i0 = Math.floor(gx);
    const j0 = Math.floor(gy);
    const sx = gx - i0;
    const sy = gy - j0;
    const k00 = j0 * this.cols + i0;
    const top = field[k00] + (field[k00 + 1] - field[k00]) * sx;
    const k01 = k00 + this.cols;
    const bot = field[k01] + (field[k01 + 1] - field[k01]) * sx;
    return top + (bot - top) * sy;
  }

  sampleVelocity(wx: number, wy: number, out: Vec2Out): void {
    out.x = this.sampleBilinear(this.u, wx, wy);
    out.y = this.sampleBilinear(this.v, wx, wy);
  }

  sampleCurl(wx: number, wy: number): number {
    return this.sampleBilinear(this.curl, wx, wy);
  }

  sampleScalars(wx: number, wy: number, out: ScalarSampleOut): void {
    out.nutrients = this.sampleBilinear(this.nutrients, wx, wy);
    out.pheromoneA = this.sampleBilinear(this.pheromoneA, wx, wy);
    out.pheromoneB = this.sampleBilinear(this.pheromoneB, wx, wy);
    out.temp = this.sampleBilinear(this.temp, wx, wy);
    out.salinity = this.sampleBilinear(this.salinity, wx, wy);
  }

  sampleSalinity(wx: number, wy: number): number {
    return this.sampleBilinear(this.salinity, wx, wy);
  }

  sampleFieldGradient(field: Float32Array, wx: number, wy: number, out: Vec2Out): void {
    const step = this.cellW;
    const r = this.sampleBilinear(field, wx + step, wy);
    const l = this.sampleBilinear(field, wx - step, wy);
    const d = this.sampleBilinear(field, wx, wy + step);
    const u = this.sampleBilinear(field, wx, wy - step);
    out.x = (r - l) / (2 * step);
    out.y = (d - u) / (2 * step);
  }

  /**
   * Fused single-lookup creature sensory sampler: computes grid coordinates & bilinear weights once
   * for velocity, curl, scalars, and chemical gradients (replaces 12 separate grid lookups per creature).
   */
  sampleCreatureEnvironment(wx: number, wy: number, out: CreatureFluidEnv): void {
    const cols = this.cols;
    const gx = clamp(this.worldToGridX(wx), 0.5, cols - 1.501);
    const gy = clamp(this.worldToGridY(wy), 0.5, this.rows - 1.501);
    const i0 = Math.floor(gx);
    const j0 = Math.floor(gy);
    const sx = gx - i0;
    const sy = gy - j0;
    const w00 = (1 - sx) * (1 - sy);
    const w10 = sx * (1 - sy);
    const w01 = (1 - sx) * sy;
    const w11 = sx * sy;

    const k00 = j0 * cols + i0;
    const k10 = k00 + 1;
    const k01 = k00 + cols;
    const k11 = k01 + 1;

    out.vx = this.u[k00] * w00 + this.u[k10] * w10 + this.u[k01] * w01 + this.u[k11] * w11;
    out.vy = this.v[k00] * w00 + this.v[k10] * w10 + this.v[k01] * w01 + this.v[k11] * w11;
    out.curl = this.curl[k00] * w00 + this.curl[k10] * w10 + this.curl[k01] * w01 + this.curl[k11] * w11;
    out.nutrients =
      this.nutrients[k00] * w00 +
      this.nutrients[k10] * w10 +
      this.nutrients[k01] * w01 +
      this.nutrients[k11] * w11;
    out.pheromoneA =
      this.pheromoneA[k00] * w00 +
      this.pheromoneA[k10] * w10 +
      this.pheromoneA[k01] * w01 +
      this.pheromoneA[k11] * w11;
    out.pheromoneB =
      this.pheromoneB[k00] * w00 +
      this.pheromoneB[k10] * w10 +
      this.pheromoneB[k01] * w01 +
      this.pheromoneB[k11] * w11;
    out.temp =
      this.temp[k00] * w00 + this.temp[k10] * w10 + this.temp[k01] * w01 + this.temp[k11] * w11;
    out.salinity =
      this.salinity[k00] * w00 +
      this.salinity[k10] * w10 +
      this.salinity[k01] * w01 +
      this.salinity[k11] * w11;

    // Central differences directly on cell neighbors around (i0, j0) -> zero extra worldToGrid calls
    const ci = clamp(Math.round(gx), 1, cols - 2);
    const cj = clamp(Math.round(gy), 1, this.rows - 2);
    const ck = cj * cols + ci;
    const inv2Dx = 0.5 / this.cellW;
    const inv2Dy = 0.5 / this.cellH;

    out.gradNx = (this.nutrients[ck + 1] - this.nutrients[ck - 1]) * inv2Dx;
    out.gradNy = (this.nutrients[ck + cols] - this.nutrients[ck - cols]) * inv2Dy;
    out.gradAx = (this.pheromoneA[ck + 1] - this.pheromoneA[ck - 1]) * inv2Dx;
    out.gradAy = (this.pheromoneA[ck + cols] - this.pheromoneA[ck - cols]) * inv2Dy;
  }

  /** Inject localized momentum impulse (used by swimming creatures' flagella & user Stirrer tool). */
  addVelocityImpulse(wx: number, wy: number, du: number, dv: number, radius: number): void {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const radCells = Math.max(1, radius / this.cellW);
    const rCeil = Math.ceil(radCells);
    const iMin = Math.max(1, Math.floor(cx - rCeil));
    const iMax = Math.min(this.cols - 2, Math.ceil(cx + rCeil));
    const jMin = Math.max(1, Math.floor(cy - rCeil));
    const jMax = Math.min(this.rows - 2, Math.ceil(cy + rCeil));
    const inv2Sigma2 = 1 / (2 * Math.max(0.4, radCells * 0.55) ** 2);

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const rowOff = j * this.cols;
      for (let i = iMin; i <= iMax; i++) {
        const k = rowOff + i;
        if (this.solid[k]) continue;
        const dx = i - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > radCells * radCells * 1.44) continue;
        const w = Math.exp(-d2 * inv2Sigma2);
        this.u[k] += du * w;
        this.v[k] += dv * w;
      }
    }
  }

  addScalar(field: Float32Array, wx: number, wy: number, amount: number, radius: number, maxVal: number): void {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const radCells = Math.max(0.9, radius / this.cellW);
    const rCeil = Math.ceil(radCells);
    const iMin = Math.max(1, Math.floor(cx - rCeil));
    const iMax = Math.min(this.cols - 2, Math.ceil(cx + rCeil));
    const jMin = Math.max(1, Math.floor(cy - rCeil));
    const jMax = Math.min(this.rows - 2, Math.ceil(cy + rCeil));
    const inv2Sigma2 = 1 / (2 * Math.max(0.35, radCells * 0.55) ** 2);

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const rowOff = j * this.cols;
      for (let i = iMin; i <= iMax; i++) {
        const k = rowOff + i;
        if (this.solid[k]) continue;
        const dx = i - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > radCells * radCells * 1.44) continue;
        const w = Math.exp(-d2 * inv2Sigma2);
        field[k] = clamp(field[k] + amount * w, 0, maxVal);
      }
    }
  }

  addNutrient(wx: number, wy: number, amount: number, radius: number): void {
    this.addScalar(this.nutrients, wx, wy, amount, radius, 2.4);
  }

  addPheromoneA(wx: number, wy: number, amount: number, radius: number): void {
    this.addScalar(this.pheromoneA, wx, wy, amount, radius, 1.8);
  }

  addPheromoneB(wx: number, wy: number, amount: number, radius: number): void {
    this.addScalar(this.pheromoneB, wx, wy, amount, radius, 1.8);
  }

  /** Inject a localized salinity perturbation (+delta = hypersaline brine, -delta = brackish freshwater). */
  addSalinity(wx: number, wy: number, delta: number, radius: number): void {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const radCells = Math.max(0.9, radius / this.cellW);
    const rCeil = Math.ceil(radCells);
    const iMin = Math.max(1, Math.floor(cx - rCeil));
    const iMax = Math.min(this.cols - 2, Math.ceil(cx + rCeil));
    const jMin = Math.max(1, Math.floor(cy - rCeil));
    const jMax = Math.min(this.rows - 2, Math.ceil(cy + rCeil));
    const inv2Sigma2 = 1 / (2 * Math.max(0.35, radCells * 0.55) ** 2);

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const rowOff = j * this.cols;
      for (let i = iMin; i <= iMax; i++) {
        const k = rowOff + i;
        if (this.solid[k]) continue;
        const dx = i - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > radCells * radCells * 1.44) continue;
        const w = Math.exp(-d2 * inv2Sigma2);
        this.salinity[k] = clamp(this.salinity[k] + delta * w, 0.05, 0.98);
      }
    }
  }

  /** Establish a smooth vertical halocline transition between brackish surface water and deep hypersaline brine. */
  setSalinityStratification(surfaceSal: number, deepSal: number, haloclineYNorm = 0.56): void {
    const cols = this.cols;
    const rows = this.rows;
    const sTop = clamp(surfaceSal, 0.05, 0.98);
    const sBot = clamp(deepSal, 0.05, 0.98);
    for (let j = 0; j < rows; j++) {
      const ny = (j + 0.5) / rows;
      const blend = 0.5 * (1 + Math.tanh((ny - haloclineYNorm) / 0.075));
      const val = clamp(sTop + (sBot - sTop) * blend, 0.05, 0.98);
      const rowOff = j * cols;
      for (let i = 0; i < cols; i++) {
        const k = rowOff + i;
        this.salinity[k] = val;
        this.salinity0[k] = val;
      }
    }
    this.updateSalinityStats();
  }

  /** Recompute global mean salinity and bottom-vs-top third halocline contrast. */
  updateSalinityStats(): void {
    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;
    const sal = this.salinity;
    const thirdRows = Math.floor(rows / 3);
    const botThirdStart = rows - thirdRows;

    let sum = 0;
    let open = 0;
    let topSum = 0;
    let topN = 0;
    let botSum = 0;
    let botN = 0;

    for (let j = 1; j < rows - 1; j++) {
      const rowOff = j * cols;
      const inTop = j < thirdRows;
      const inBot = j >= botThirdStart;
      for (let i = 1; i < cols - 1; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;
        const s = sal[k];
        sum += s;
        open++;
        if (inTop) {
          topSum += s;
          topN++;
        } else if (inBot) {
          botSum += s;
          botN++;
        }
      }
    }
    this.meanSalinity = open > 0 ? sum / open : 0.5;
    const topMean = topN > 0 ? topSum / topN : this.meanSalinity;
    const botMean = botN > 0 ? botSum / botN : this.meanSalinity;
    this.haloclineContrast = botMean - topMean;
  }

  addHeat(wx: number, wy: number, targetTemp: number, strength: number, radius: number): void {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const radCells = Math.max(1, radius / this.cellW);
    const rCeil = Math.ceil(radCells);
    const iMin = Math.max(1, Math.floor(cx - rCeil));
    const iMax = Math.min(this.cols - 2, Math.ceil(cx + rCeil));
    const jMin = Math.max(1, Math.floor(cy - rCeil));
    const jMax = Math.min(this.rows - 2, Math.ceil(cy + rCeil));
    const inv2Sigma2 = 1 / (2 * Math.max(0.45, radCells * 0.55) ** 2);

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const rowOff = j * this.cols;
      for (let i = iMin; i <= iMax; i++) {
        const k = rowOff + i;
        if (this.solid[k]) continue;
        const dx = i - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > radCells * radCells * 1.44) continue;
        const w = Math.exp(-d2 * inv2Sigma2) * clamp(strength, 0, 1);
        this.temp[k] = clamp(this.temp[k] + (targetTemp - this.temp[k]) * w, 0.02, 1.0);
      }
    }
  }

  /** Consume dissolved nutrients + reef algae biofilm locally; returns actual energy-proportional mass taken. */
  consumeNutrient(wx: number, wy: number, desired: number): number {
    const i = clamp(Math.round(this.worldToGridX(wx)), 1, this.cols - 2);
    const j = clamp(Math.round(this.worldToGridY(wy)), 1, this.rows - 2);
    const k = j * this.cols + i;
    if (this.solid[k]) return 0;
    const avail = this.nutrients[k];
    let taken = Math.min(avail, desired);
    this.nutrients[k] = avail - taken;
    // Grazers scraping near reefs also harvest rich algae biofilm!
    const rem = desired - taken;
    if (rem > 0 && this.biofilm[k] > 0.02) {
      const bioTaken = Math.min(this.biofilm[k], rem * 1.4);
      this.biofilm[k] -= bioTaken;
      taken += bioTaken * 0.85;
    }
    return taken;
  }

  sampleBiofilm(wx: number, wy: number): number {
    return this.sampleBilinear(this.biofilm, wx, wy);
  }

  sampleSolidDensity(wx: number, wy: number): number {
    return this.sampleBilinear(this.solidDensity, wx, wy);
  }

  /** Paint or erase circular basalt reef obstacles into the boundary mask & smooth shoreline density field. */
  setSolidDisk(wx: number, wy: number, radius: number, isSolid: boolean): void {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const radCells = Math.max(0.9, radius / this.cellW);
    const featherCells = radCells + 1.45;
    const rCeil = Math.ceil(featherCells);
    const iMin = Math.max(1, Math.floor(cx - rCeil));
    const iMax = Math.min(this.cols - 2, Math.ceil(cx + rCeil));
    const jMin = Math.max(1, Math.floor(cy - rCeil));
    const jMax = Math.min(this.rows - 2, Math.ceil(cy + rCeil));

    for (let j = jMin; j <= jMax; j++) {
      const dy = j - cy;
      const rowOff = j * this.cols;
      for (let i = iMin; i <= iMax; i++) {
        const dx = i - cx;
        const d = Math.hypot(dx, dy);
        if (d <= featherCells) {
          const k = rowOff + i;
          // Smooth radial density ramp (1 inside radius, 0.5 at exact boundary, 0 outside feather)
          const t = clamp((radCells + 0.65 - d) / 1.35, 0, 1);
          const smooth = t * t * (3 - 2 * t);
          if (isSolid) {
            if (smooth > this.solidDensity[k]) {
              this.solidDensity[k] = smooth;
            }
          } else {
            this.solidDensity[k] = Math.min(this.solidDensity[k], 1 - smooth);
          }
          const solidNow = this.solidDensity[k] >= 0.5;
          this.solid[k] = solidNow ? 1 : 0;
          if (solidNow) {
            this.u[k] = 0;
            this.v[k] = 0;
            this.nutrients[k] = 0;
            this.pheromoneA[k] = 0;
            this.pheromoneB[k] = 0;
          }
        }
      }
    }
  }

  isSolidWorld(wx: number, wy: number): boolean {
    if (wx < this.cellW || wx > WORLD_WIDTH - this.cellW || wy < this.cellH || wy > WORLD_HEIGHT - this.cellH) {
      return true;
    }
    const i = clamp(Math.floor((wx / WORLD_WIDTH) * this.cols), 0, this.cols - 1);
    const j = clamp(Math.floor((wy / WORLD_HEIGHT) * this.rows), 0, this.rows - 1);
    return this.solid[j * this.cols + i] === 1;
  }

  /** Compute current percentage (0..100) of fluid grid cells occupied by solid basalt/coral reef. */
  computeReefCoveragePct(): number {
    let solidCount = 0;
    const solid = this.solid;
    const size = this.size;
    for (let k = 0; k < size; k++) {
      if (solid[k]) solidCount++;
    }
    const pct = size > 0 ? (solidCount / size) * 100 : 0;
    this.reefCoveragePct = pct;
    return pct;
  }

  /**
   * Living biogeomorphology pass: sunlit, nutrient-rich biofilms bordering basalt reefs
   * gradually precipitate calcareous coral crust into new solid reef cells (capped at 36% tank coverage).
   * Uses pre-allocated `solidScratch` for isotropic, zero-GC stepping.
   */
  stepBiogeomorphology(
    dt: number,
    growthRate: number,
    sunWest: number,
    sunEast: number
  ): { accreted: number; lastAccreteX: number; lastAccreteY: number } {
    const cols = this.cols;
    const rows = this.rows;
    const size = this.size;
    const solid = this.solid;
    const solidDensity = this.solidDensity;
    const scratch = this.solidScratch;
    const biofilm = this.biofilm;
    const nutrients = this.nutrients;
    const u = this.u;
    const v = this.v;

    let solidCount = 0;
    for (let k = 0; k < size; k++) {
      if (solid[k]) solidCount++;
    }
    const maxSolidCells = Math.floor(0.36 * size);
    this.reefCoveragePct = size > 0 ? (solidCount / size) * 100 : 0;

    if (growthRate <= 0 || dt <= 0 || solidCount === 0 || solidCount >= maxSolidCells) {
      return { accreted: 0, lastAccreteX: 0, lastAccreteY: 0 };
    }

    scratch.set(solidDensity);
    const halfCols = cols * 0.5;
    const speedLimSq = 150 * 150;
    let accreted = 0;
    let lastAccreteX = 0;
    let lastAccreteY = 0;

    // Pass 1: accumulate calcareous crust against pre-step solid topology
    for (let j = 2; j < rows - 2; j++) {
      const rowOff = j * cols;
      const depthFactor = 1.08 - 0.24 * (j / rows);
      for (let i = 2; i < cols - 2; i++) {
        const k = rowOff + i;
        if (solid[k]) continue;
        if (!solid[k - 1] && !solid[k + 1] && !solid[k - cols] && !solid[k + cols]) continue;

        const localSun = (i < halfCols ? sunWest : sunEast) * depthFactor;
        if (localSun <= 0.25) continue;

        const bio = biofilm[k];
        const nut = nutrients[k];
        if (bio <= 0.28 || nut <= 0.22) continue;

        const spdSq = u[k] * u[k] + v[k] * v[k];
        if (spdSq >= speedLimSq) continue;

        const delta = dt * growthRate * (0.04 + 0.08 * bio * Math.min(1.5, nut));
        scratch[k] = clamp(solidDensity[k] + delta, 0, 1);
        biofilm[k] = clamp(bio + delta * 0.35, 0, 1);
      }
    }

    // Pass 2: commit scratch densities and promote cells crossing >= 0.5 (honoring 36% cap)
    for (let j = 2; j < rows - 2; j++) {
      const rowOff = j * cols;
      for (let i = 2; i < cols - 2; i++) {
        const k = rowOff + i;
        const nextD = scratch[k];
        if (nextD === solidDensity[k]) continue;

        if (!solid[k] && nextD >= 0.5) {
          if (solidCount >= maxSolidCells) {
            solidDensity[k] = Math.min(solidDensity[k], 0.49);
            continue;
          }
          solidDensity[k] = nextD;
          solid[k] = 1;
          u[k] = 0;
          v[k] = 0;
          nutrients[k] = 0;
          this.pheromoneA[k] = 0;
          this.pheromoneB[k] = 0;
          solidCount++;
          accreted++;
          this.accretedCells++;
          lastAccreteX = (i + 0.5) * this.cellW;
          lastAccreteY = (j + 0.5) * this.cellH;
        } else {
          solidDensity[k] = nextD;
        }
      }
    }

    this.reefCoveragePct = size > 0 ? (solidCount / size) * 100 : 0;
    return { accreted, lastAccreteX, lastAccreteY };
  }

  /**
   * Armored benthic grazers & filter feeders scrape calcareous reef edges, gradually
   * bio-eroding solid margin cells back into open water while liberating dissolved mineral nutrients.
   */
  bioErodeAt(
    wx: number,
    wy: number,
    strength: number,
    growthRate = 1.0
  ): { eroded: boolean; nutrientReleased: number } {
    const rate = strength * growthRate;
    if (rate <= 0) return NO_EROSION;

    const cols = this.cols;
    const rows = this.rows;
    const solid = this.solid;
    const ci = clamp(Math.floor((wx / WORLD_WIDTH) * cols), 1, cols - 2);
    const cj = clamp(Math.floor((wy / WORLD_HEIGHT) * rows), 1, rows - 2);

    // Search center cell then 4-connected neighbors for an interior solid edge cell
    let targetK = -1;
    let targetI = -1;
    let targetJ = -1;
    for (let dir = 0; dir < 5; dir++) {
      const i = dir === 1 ? ci - 1 : dir === 2 ? ci + 1 : ci;
      const j = dir === 3 ? cj - 1 : dir === 4 ? cj + 1 : cj;
      // Never carve outer border margin
      if (i <= 1 || i >= cols - 2 || j <= 1 || j >= rows - 2) continue;
      const k = j * cols + i;
      if (!solid[k]) continue;
      // Must be a solid margin cell bordering at least one open water neighbor
      if (!solid[k - 1] || !solid[k + 1] || !solid[k - cols] || !solid[k + cols]) {
        targetK = k;
        targetI = i;
        targetJ = j;
        break;
      }
    }

    if (targetK < 0) return NO_EROSION;

    const dec = rate * 0.45;
    const nextD = Math.max(0, this.solidDensity[targetK] - dec);
    this.solidDensity[targetK] = nextD;

    let eroded = false;
    if (nextD < 0.5) {
      solid[targetK] = 0;
      this.erodedCells++;
      eroded = true;
    }

    const nutrientReleased = clamp(dec * 0.55 + (eroded ? 0.18 : 0.03), 0.02, 0.45);
    this.addNutrient(wx, wy, nutrientReleased, 28);
    if (eroded) {
      const tx = (targetI + 0.5) * this.cellW;
      const ty = (targetJ + 0.5) * this.cellH;
      this.nutrients[targetK] = clamp(this.nutrients[targetK] + nutrientReleased * 0.7, 0, 2.4);
      this.addNutrient(tx, ty, nutrientReleased * 0.6, 26);
      this.computeReefCoveragePct();
    }

    return { eroded, nutrientReleased };
  }

  /** Smooth repulsion vector pushing away from nearby basalt obstacles so organisms glide organically along reefs. */
  sampleObstacleRepulsion(wx: number, wy: number, out: Vec2Out): void {
    const ci = clamp(Math.floor((wx / WORLD_WIDTH) * this.cols), 1, this.cols - 2);
    const cj = clamp(Math.floor((wy / WORLD_HEIGHT) * this.rows), 1, this.rows - 2);
    let rx = 0;
    let ry = 0;
    for (let dj = -2; dj <= 2; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= this.rows) continue;
      for (let di = -2; di <= 2; di++) {
        if (di === 0 && dj === 0) continue;
        const i = ci + di;
        if (i < 0 || i >= this.cols) continue;
        if (this.solid[j * this.cols + i]) {
          const cellCenterX = (i + 0.5) * this.cellW;
          const cellCenterY = (j + 0.5) * this.cellH;
          const dx = wx - cellCenterX;
          const dy = wy - cellCenterY;
          const d2 = dx * dx + dy * dy + 8.0;
          const inv = 1 / d2;
          rx += dx * inv;
          ry += dy * inv;
        }
      }
    }
    out.x = rx;
    out.y = ry;
  }
}
