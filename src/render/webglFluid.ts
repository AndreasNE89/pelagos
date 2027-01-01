import { FluidField } from '../sim/fluid';
import { packFluidBuffers } from '../sim/framePacker';
import { OpticalMode } from '../sim/types';
import { Camera } from './camera';
import { clamp } from '../sim/prng';

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vScreenUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vScreenUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vScreenUv;
out vec4 fragColor;

uniform sampler2D uFieldA; // R: nutrients, G: pherA, B: pherB, A: temp
uniform sampler2D uFieldB; // R: uVel, G: vVel, B: curl, A: solidMask
uniform sampler2D uBiofilm; // R: shoreline algae biofilm (0..1), G: salinity (0..1)
uniform vec4 uWorldRect;   // u0, v0, u1, v1 in [0..1] world space
uniform vec2 uGridSize;
uniform float uTime;
uniform int uMode;         // 0 darkfield, 1 fluorescence, 2 hydrodynamics, 3 thermal, 4 halocline
uniform float uSunWest;
uniform float uSunEast;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = rot * p * 2.03 + vec2(11.3, 7.1);
    a *= 0.5;
  }
  return v;
}

/** Smooth Catmull-like cubic texture interpolation so the 96x54 fluid looks silky at Retina DPI. */
vec4 sampleSmooth(sampler2D tex, vec2 uv) {
  vec2 texPos = uv * uGridSize - 0.5;
  vec2 f = fract(texPos);
  vec2 smoothF = f * f * (3.0 - 2.0 * f);
  vec2 sampleUv = (floor(texPos) + smoothF + 0.5) / uGridSize;
  return texture(tex, clamp(sampleUv, 0.002, 0.998));
}

/** Organic underwater light caustic shimmer warped by live Navier-Stokes velocity. */
float causticPattern(vec2 uv, vec2 vel, float t) {
  vec2 p = uv * vec2(11.5, 6.5) - vel * 0.35;
  float n1 = fbm(p + vec2(t * 0.14, -t * 0.09));
  float n2 = fbm(p * 1.45 - vec2(t * 0.11, t * 0.13) + n1 * 1.25);
  float ridge = 1.0 - abs(n2 * 2.0 - 1.0);
  return pow(clamp(ridge, 0.0, 1.0), 3.6);
}

/** Subtle slanted epipelagic sunbeams gently bent by fluid shear and attenuated with depth. */
float sunShafts(vec2 uv, vec2 vel, float t) {
  float slanted = uv.x * 7.2 + uv.y * 2.1 - vel.x * 0.16;
  float s1 = sin(slanted * 3.1 + t * 0.19) * 0.5 + 0.5;
  float s2 = sin(slanted * 5.7 - t * 0.13 + 1.4) * 0.5 + 0.5;
  float ray = pow(s1 * 0.62 + s2 * 0.38, 2.8);
  float depthFalloff = exp(-uv.y * 2.15);
  return ray * depthFalloff;
}

vec3 thermalRamp(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.03, 0.06, 0.14);
  vec3 c1 = vec3(0.07, 0.25, 0.42);
  vec3 c2 = vec3(0.16, 0.58, 0.56);
  vec3 c3 = vec3(0.84, 0.62, 0.24);
  vec3 c4 = vec3(0.92, 0.28, 0.18);
  vec3 c5 = vec3(0.99, 0.92, 0.78);
  if (t < 0.22) return mix(c0, c1, t / 0.22);
  if (t < 0.44) return mix(c1, c2, (t - 0.22) / 0.22);
  if (t < 0.68) return mix(c2, c3, (t - 0.44) / 0.24);
  if (t < 0.88) return mix(c3, c4, (t - 0.68) / 0.20);
  return mix(c4, c5, (t - 0.88) / 0.12);
}

vec3 haloclineRamp(float s) {
  s = clamp(s, 0.0, 1.0);
  vec3 c0 = vec3(0.24, 0.78, 0.80); // glacial brackish aqua
  vec3 c1 = vec3(0.10, 0.44, 0.56); // coastal teal
  vec3 c2 = vec3(0.06, 0.18, 0.36); // pelagic marine sapphire
  vec3 c3 = vec3(0.32, 0.16, 0.48); // deep pycnocline amethyst
  vec3 c4 = vec3(0.84, 0.54, 0.30); // hypersaline brine amber
  vec3 c5 = vec3(0.98, 0.84, 0.58); // saturated brine shimmer
  if (s < 0.26) return mix(c0, c1, s / 0.26);
  if (s < 0.50) return mix(c1, c2, (s - 0.26) / 0.24);
  if (s < 0.72) return mix(c2, c3, (s - 0.50) / 0.22);
  if (s < 0.90) return mix(c3, c4, (s - 0.72) / 0.18);
  return mix(c4, c5, (s - 0.90) / 0.10);
}

void main() {
  vec2 uv = mix(uWorldRect.xy, uWorldRect.zw, vScreenUv);

  // Subtle dark slate outside tank margins when zoomed out
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    fragColor = vec4(0.015, 0.032, 0.052, 1.0);
    return;
  }

  vec4 fa = sampleSmooth(uFieldA, uv);
  vec4 fb = sampleSmooth(uFieldB, uv);

  float nutrients = fa.r * 2.2;
  float pherA = fa.g * 1.6;
  float pherB = fa.b * 1.6;
  float temp = fa.a;

  vec2 vel = (fb.rg * 2.0 - 1.0) * 1.8;
  float curl = (fb.b * 2.0 - 1.0) * 2.4;
  float solid = fb.a;
  float speed = length(vel);

  // Smooth east/west solar illumination blend (reveals Allopatric Divide light/dark basins naturally)
  float sideBlend = smoothstep(0.46, 0.54, uv.x);
  float localSun = mix(uSunWest, uSunEast, sideBlend);
  float depthShade = 1.0 - uv.y * 0.34;

  vec3 col = vec3(0.0);

  if (uMode == 0) {
    // DARKFIELD OPTICAL MICROSCOPY — depth-stratified pelagic spectrum + subtle chromatic dispersion
    float heatWarp = smoothstep(0.46, 0.96, temp);
    vec2 opticalUv = uv;
    if (heatWarp > 0.01) {
      float shimmer = sin(uv.y * 85.0 - uTime * 5.2 + uv.x * 24.0) * 0.0024 * heatWarp;
      opticalUv += vec2(shimmer, -shimmer * 0.45);
    }

    vec3 abyssDeep = vec3(0.014, 0.036, 0.064);
    vec3 mesopelagic = vec3(0.022, 0.064, 0.098);
    vec3 sunlitShallow = vec3(0.044, 0.122, 0.156);
    float sunAmt = clamp(localSun, 0.0, 1.35);
    float epipelagic = clamp((1.0 - uv.y * 1.15) * sunAmt, 0.0, 1.0);
    col = mix(abyssDeep, mesopelagic, clamp(sunAmt * depthShade * 0.65, 0.0, 1.0));
    col = mix(col, sunlitShallow, epipelagic * epipelagic * 0.72);

    // Subtle refracted depth shafts in sunlit surface water (vanish smoothly at twilight/abyss)
    if (sunAmt > 0.06) {
      float rays = sunShafts(opticalUv, vel, uTime);
      col += vec3(0.055, 0.155, 0.185) * rays * sunAmt * 0.34;
    }

    // Chromatically dispersed underwater caustics (subtle R/G/B refractive split on peak filaments)
    vec2 disp = vec2(0.0022, -0.0014) * (0.65 + clamp(speed * 0.6, 0.0, 0.9));
    float cR = causticPattern(opticalUv + disp, vel, uTime);
    float cG = causticPattern(opticalUv, vel, uTime);
    float cB = causticPattern(opticalUv - disp, vel, uTime);
    vec3 caustCol = vec3(cR * 0.085, cG * 0.175, cB * 0.215);
    col += caustCol * (0.12 + 0.46 * sunAmt) * depthShade;

    // Fine mineral cloud texture inside nutrient blooms
    float grain = fbm(opticalUv * vec2(26.0, 15.0) - vel * 0.45 + vec2(0.0, uTime * 0.05));
    float nutCloud = smoothstep(0.06, 1.25, nutrients) * (0.68 + 0.48 * grain);
    vec3 sporeTint = mix(vec3(0.11, 0.42, 0.38), vec3(0.68, 0.56, 0.24), smoothstep(0.65, 1.65, nutrients));
    col += sporeTint * nutCloud * 0.38;

    // Soft bioluminescent attractant & alarm wisps
    col += vec3(0.18, 0.52, 0.62) * smoothstep(0.04, 0.9, pherA) * 0.26;
    col += vec3(0.72, 0.26, 0.24) * smoothstep(0.04, 0.85, pherB) * 0.28;

    // Hydrothermal warm shimmer glow
    float heat = smoothstep(0.38, 0.94, temp);
    col += mix(vec3(0.38, 0.14, 0.06), vec3(0.95, 0.56, 0.24), heat) * heat * heat * 0.54;

    // Subtle velvety current filaments with faint oblique-condenser darkfield dispersion
    float eddyGlow = smoothstep(0.08, 0.9, abs(curl) * 0.5 + speed * 0.45);
    float fil = fbm(opticalUv * vec2(22.0, 13.0) - vel * 0.9 + vec2(uTime * 0.18, -uTime * 0.12));
    vec3 shearTint = mix(vec3(0.08, 0.21, 0.28), vec3(0.16, 0.25, 0.30), smoothstep(0.25, 1.2, abs(curl)));
    col += shearTint * eddyGlow * smoothstep(0.45, 0.82, fil) * 0.23;

    // Delicate refractive halocline interface shimmer & deep hypersaline brine density tint
    float sal = sampleSmooth(uBiofilm, opticalUv).g;
    vec2 hPx = vec2(0.0, 1.35 / uGridSize.y);
    float dSalY = abs(sampleSmooth(uBiofilm, opticalUv + hPx).g - sampleSmooth(uBiofilm, opticalUv - hPx).g);
    float haloShimmer = smoothstep(0.028, 0.15, dSalY);
    if (haloShimmer > 0.005) {
      float wave = 0.7 + 0.3 * sin(uv.x * 54.0 - uTime * 2.1 + vel.x * 3.0);
      col += vec3(0.38, 0.64, 0.78) * haloShimmer * wave * 0.44;
    }
    float brinePool = smoothstep(0.64, 0.92, sal);
    col = mix(col, col + vec3(0.09, 0.04, 0.14), brinePool * 0.45);
  } else if (uMode == 1) {
    // FLUORESCENCE SPECTROSCOPY (vivid chemical & metabolic assay)
    col = vec3(0.015, 0.022, 0.055);
    float grain = fbm(uv * vec2(28.0, 16.0) - vel * 0.35);
    col += vec3(0.14, 0.78, 0.56) * pow(clamp(nutrients * 0.68, 0.0, 1.2), 1.15) * (0.7 + 0.4 * grain);
    col += vec3(0.44, 0.36, 0.95) * pow(clamp(pherA * 1.15, 0.0, 1.2), 0.9) * 0.85;
    col += vec3(0.95, 0.34, 0.28) * pow(clamp(pherB * 1.3, 0.0, 1.2), 0.9) * 0.92;
    float heat = smoothstep(0.42, 0.95, temp);
    col += vec3(0.92, 0.58, 0.18) * heat * 0.5;
  } else if (uMode == 2) {
    // HYDRODYNAMICS (silky PIV flow filaments + 9-tap Gaussian-smoothed counter-rotating vorticity eddies)
    col = vec3(0.015, 0.034, 0.056);

    // 9-tap Gaussian blur of curl & velocity in UV space to eliminate grid-cell stepping on vortex lobes
    vec2 px = 1.15 / uGridSize;
    vec3 blurVelCurl =
        sampleSmooth(uFieldB, uv).rgb * 0.25 +
        (sampleSmooth(uFieldB, uv + vec2(px.x, 0.0)).rgb +
         sampleSmooth(uFieldB, uv - vec2(px.x, 0.0)).rgb +
         sampleSmooth(uFieldB, uv + vec2(0.0, px.y)).rgb +
         sampleSmooth(uFieldB, uv - vec2(0.0, px.y)).rgb) * 0.125 +
        (sampleSmooth(uFieldB, uv + vec2(px.x, px.y)).rgb +
         sampleSmooth(uFieldB, uv + vec2(-px.x, px.y)).rgb +
         sampleSmooth(uFieldB, uv + vec2(px.x, -px.y)).rgb +
         sampleSmooth(uFieldB, uv + vec2(-px.x, -px.y)).rgb) * 0.0625;

    vec2 smoothVel = (blurVelCurl.rg * 2.0 - 1.0) * 1.8;
    float smoothCurl = (blurVelCurl.b * 2.0 - 1.0) * 2.4;
    float smoothSpd = length(smoothVel);

    // Multi-octave flow-advected PIV filaments
    vec2 flowUv = uv * vec2(14.0, 8.0) - smoothVel * 0.65;
    float f1 = fbm(flowUv + vec2(uTime * 0.16, -uTime * 0.11));
    float f2 = fbm(flowUv * 1.8 - smoothVel * 0.52 + vec2(f1 * 1.35, -f1 * 1.1));
    float fil = pow(1.0 - abs(f2 * 2.0 - 1.0), 2.5);
    float speedGlow = smoothstep(0.02, 0.58, smoothSpd);
    col += vec3(0.22, 0.58, 0.68) * fil * (0.14 + speedGlow * 0.52);

    // Silky dual-polarity vorticity eddies (cool pelagic cyan vs warm amber-ochre)
    float cw = smoothstep(0.08, 1.35, smoothCurl);
    float ccw = smoothstep(0.08, 1.35, -smoothCurl);
    col += vec3(0.16, 0.62, 0.70) * pow(cw, 1.05) * 0.52;
    col += vec3(0.84, 0.52, 0.24) * pow(ccw, 1.05) * 0.52;
    // Soft continuous vortex-eye luminescence (no hard step transition)
    float vortexEye = smoothstep(0.45, 1.45, abs(smoothCurl));
    vec3 eyeTint = mix(vec3(0.72, 0.92, 0.96), vec3(0.96, 0.80, 0.56), smoothstep(-0.35, 0.35, -smoothCurl));
    col += eyeTint * vortexEye * 0.18;
  } else if (uMode == 3) {
    // THERMAL INFRARED THERMOGRAPHY
    col = thermalRamp(temp) * 0.88;
    // Crisp isotherm contour bands
    float iso = abs(fract(temp * 14.0) - 0.5);
    float line = smoothstep(0.055, 0.012, iso);
    col = mix(col, col + vec3(0.22, 0.22, 0.18), line * 0.55);
  } else {
    // HALOCLINE SALINITY STRATIFICATION (oceanographic PSU ramp + isohalines + pycnocline shear glow)
    float sal = sampleSmooth(uBiofilm, uv).g;
    vec2 px = 1.2 / uGridSize;
    float sL = sampleSmooth(uBiofilm, uv - vec2(px.x, 0.0)).g;
    float sR = sampleSmooth(uBiofilm, uv + vec2(px.x, 0.0)).g;
    float sU = sampleSmooth(uBiofilm, uv - vec2(0.0, px.y)).g;
    float sD = sampleSmooth(uBiofilm, uv + vec2(0.0, px.y)).g;
    float gradSal = length(vec2(sR - sL, sD - sU));

    col = haloclineRamp(sal) * 0.88;
    // Crisp isohaline contour bands
    float iso = abs(fract(sal * 12.0) - 0.5);
    float line = smoothstep(0.052, 0.012, iso);
    col = mix(col, col + vec3(0.18, 0.24, 0.26), line * 0.46);

    // Glowing refractive shear ribbon along the pycnocline interface
    float pyc = smoothstep(0.032, 0.18, gradSal);
    float shimmer = 0.78 + 0.22 * sin(uv.x * 42.0 - uTime * 2.4 + vel.x * 2.5);
    col += vec3(0.76, 0.92, 0.96) * pyc * shimmer * 0.48;
  }

  // Sculpted volcanic basalt reef obstacles with organic FBM coastline perturbation & bevel lighting
  float rockEdgeNoise = (fbm(uv * vec2(26.0, 15.0)) - 0.5) * 0.24;
  float rockVal = solid + rockEdgeNoise * smoothstep(0.05, 0.35, solid) * (1.0 - smoothstep(0.65, 0.95, solid));
  if (rockVal > 0.14) {
    vec2 px = 1.0 / uGridSize;
    float sL = sampleSmooth(uFieldB, uv - vec2(px.x, 0.0)).a;
    float sR = sampleSmooth(uFieldB, uv + vec2(px.x, 0.0)).a;
    float sU = sampleSmooth(uFieldB, uv - vec2(0.0, px.y)).a;
    float sD = sampleSmooth(uFieldB, uv + vec2(0.0, px.y)).a;

    vec2 norm = normalize(vec2(sL - sR, sU - sD) + vec2(1e-4));
    float rockMask = smoothstep(0.46, 0.54, rockVal);
    float rim = smoothstep(0.38, 0.49, rockVal) * (1.0 - smoothstep(0.51, 0.62, rockVal));

    float rockGrain = fbm(uv * vec2(44.0, 26.0));
    float mineral = fbm(uv * vec2(96.0, 56.0));
    float strata = smoothstep(0.3, 0.7, sin(uv.x * 38.0 + uv.y * 24.0 + rockGrain * 4.5) * 0.5 + 0.5);
    float lit = clamp(dot(norm, normalize(vec2(-0.58, -0.82))) * 0.5 + 0.5, 0.0, 1.0);

    vec3 basaltBase = vec3(0.055, 0.078, 0.098) + vec3(0.048, 0.058, 0.066) * rockGrain;
    basaltBase += vec3(0.032, 0.040, 0.044) * strata;
    basaltBase += vec3(0.085, 0.105, 0.112) * lit * 0.58;
    basaltBase += vec3(0.15, 0.19, 0.18) * smoothstep(0.66, 0.86, mineral) * 0.35;

    // Soft ambient occlusion shadow right outside the rock contour
    float ao = smoothstep(0.14, 0.47, rockVal) * (1.0 - rockMask);
    col *= (1.0 - ao * 0.52);

    col = mix(col, basaltBase, rockMask);
    // Wet translucent mineral rim highlight + shimmering living shoreline algae biofilm + subtle darkfield prism rim
    float bio = sampleSmooth(uBiofilm, uv).r;
    vec3 rimCol = mix(vec3(0.34, 0.58, 0.60), vec3(0.28, 0.84, 0.62), clamp(bio * 1.4, 0.0, 1.0));
    // Warm pearlescent-coral biomineral calcification shimmer on mature sunlit biofilm margins
    float coralCalc = smoothstep(0.45, 0.88, bio) * smoothstep(0.22, 0.72, localSun);
    if (coralCalc > 0.005) {
      float pearlShimmer = 0.72 + 0.28 * sin(uTime * 1.7 + (uv.x * 46.0 - uv.y * 34.0) + mineral * 5.0);
      vec3 coralRim = mix(vec3(0.92, 0.76, 0.62), vec3(0.96, 0.89, 0.79), lit);
      rimCol = mix(rimCol, coralRim, coralCalc * 0.68);
      col += coralRim * rim * coralCalc * pearlShimmer * 0.34;
    }
    vec3 prismRim = vec3(0.09 * lit, 0.04, 0.11 * (1.0 - lit));
    col += (rimCol + prismRim) * rim * (0.34 + 0.48 * lit + bio * 0.55);
  } else {
    // Subtle drifting emerald algal fringe right off colonized sunlit rock faces
    float bio = sampleSmooth(uBiofilm, uv).r;
    if (bio > 0.04 && uMode <= 1) {
      col += vec3(0.16, 0.68, 0.52) * bio * (uMode == 1 ? 0.52 : 0.24);
    }
  }

  // Subtle darkfield condenser vignette & tank perimeter hairline
  vec2 centered = vScreenUv - 0.5;
  float vig = 1.0 - dot(centered, centered) * 0.48;
  col *= clamp(vig, 0.66, 1.0);

  // Clean dark-glass tank edge border
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (edge < 0.0022) {
    col = mix(col, vec3(0.28, 0.42, 0.48), 0.55);
  }

  fragColor = vec4(col, 1.0);
}
`;

export class WebGLFluidRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private fallback2d: CanvasRenderingContext2D | null = null;

  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private texA: WebGLTexture | null = null;
  private texB: WebGLTexture | null = null;
  private texBio: WebGLTexture | null = null;
  private bufA: Uint8Array;
  private bufB: Uint8Array;
  private bufBio: Uint8Array;
  private cols: number;
  private rows: number;

  private uFieldALoc: WebGLUniformLocation | null = null;
  private uFieldBLoc: WebGLUniformLocation | null = null;
  private uBiofilmLoc: WebGLUniformLocation | null = null;
  private uWorldRectLoc: WebGLUniformLocation | null = null;
  private uGridSizeLoc: WebGLUniformLocation | null = null;
  private uTimeLoc: WebGLUniformLocation | null = null;
  private uModeLoc: WebGLUniformLocation | null = null;
  private uSunWestLoc: WebGLUniformLocation | null = null;
  private uSunEastLoc: WebGLUniformLocation | null = null;

  constructor(canvas: HTMLCanvasElement, cols: number, rows: number) {
    this.canvas = canvas;
    this.cols = cols;
    this.rows = rows;
    this.bufA = new Uint8Array(cols * rows * 4);
    this.bufB = new Uint8Array(cols * rows * 4);
    this.bufBio = new Uint8Array(cols * rows * 2);
    this.initGL();
  }

  private initGL(): void {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      this.fallback2d = this.canvas.getContext('2d');
      return;
    }

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      this.fallback2d = this.canvas.getContext('2d');
      return;
    }

    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Pelagos WebGL2 link error:', gl.getProgramInfoLog(prog));
      this.fallback2d = this.canvas.getContext('2d');
      return;
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    this.gl = gl;
    this.program = prog;
    this.vao = gl.createVertexArray();
    this.texA = this.createFieldTexture(gl);
    this.texB = this.createFieldTexture(gl);
    this.texBio = this.createBioSalinityTexture(gl);

    this.uFieldALoc = gl.getUniformLocation(prog, 'uFieldA');
    this.uFieldBLoc = gl.getUniformLocation(prog, 'uFieldB');
    this.uBiofilmLoc = gl.getUniformLocation(prog, 'uBiofilm');
    this.uWorldRectLoc = gl.getUniformLocation(prog, 'uWorldRect');
    this.uGridSizeLoc = gl.getUniformLocation(prog, 'uGridSize');
    this.uTimeLoc = gl.getUniformLocation(prog, 'uTime');
    this.uModeLoc = gl.getUniformLocation(prog, 'uMode');
    this.uSunWestLoc = gl.getUniformLocation(prog, 'uSunWest');
    this.uSunEastLoc = gl.getUniformLocation(prog, 'uSunEast');
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('Pelagos shader compile error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private createFieldTexture(gl: WebGL2RenderingContext): WebGLTexture {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      this.cols,
      this.rows,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
    return tex;
  }

  private createBioSalinityTexture(gl: WebGL2RenderingContext): WebGLTexture {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      this.cols,
      this.rows,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      null
    );
    return tex;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const scale = Math.min(dpr, 2);
    const w = Math.max(1, Math.round(cssWidth * scale));
    const h = Math.max(1, Math.round(cssHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render(
    fluid: FluidField,
    camera: Camera,
    mode: OpticalMode,
    timeSec: number,
    sunWest: number,
    sunEast: number
  ): void {
    if (!this.gl || !this.program || !this.texA || !this.texB) {
      this.renderFallback(fluid, mode);
      return;
    }

    packFluidBuffers(fluid, this.bufA, this.bufB, this.bufBio);
    this.renderPacked(this.bufA, this.bufB, this.bufBio, camera, mode, timeSec, sunWest, sunEast);
  }

  /**
   * Render directly from pre-packed GPU RGBA8 + RG8 buffers (zero-copy Web Worker path).
   */
  renderPacked(
    bufA: Uint8Array,
    bufB: Uint8Array,
    bufBio: Uint8Array,
    camera: Camera,
    mode: OpticalMode,
    timeSec: number,
    sunWest: number,
    sunEast: number
  ): void {
    if (!this.gl || !this.program || !this.texA || !this.texB) {
      this.renderFallbackPacked(bufA, bufB, bufBio, mode);
      return;
    }

    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.cols, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, bufA);
    gl.uniform1i(this.uFieldALoc, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texB);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.cols, this.rows, gl.RGBA, gl.UNSIGNED_BYTE, bufB);
    gl.uniform1i(this.uFieldBLoc, 1);

    if (this.texBio) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.texBio);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.cols, this.rows, gl.RG, gl.UNSIGNED_BYTE, bufBio);
      gl.uniform1i(this.uBiofilmLoc, 2);
    }

    const [u0, v0, u1, v1] = camera.getVisibleWorldUV();
    gl.uniform4f(this.uWorldRectLoc, u0, v0, u1, v1);
    gl.uniform2f(this.uGridSizeLoc, this.cols, this.rows);
    gl.uniform1f(this.uTimeLoc, timeSec);
    const modeIdx =
      mode === 'darkfield'
        ? 0
        : mode === 'fluorescence'
          ? 1
          : mode === 'hydrodynamics'
            ? 2
            : mode === 'thermal'
              ? 3
              : 4;
    gl.uniform1i(this.uModeLoc, modeIdx);
    gl.uniform1f(this.uSunWestLoc, sunWest);
    gl.uniform1f(this.uSunEastLoc, sunEast);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private renderFallbackPacked(
    bufA: Uint8Array,
    bufB: Uint8Array,
    bufBio: Uint8Array,
    mode: OpticalMode
  ): void {
    const ctx = this.fallback2d;
    if (!ctx) return;
    ctx.fillStyle = mode === 'thermal' ? '#0b1526' : mode === 'halocline' ? '#0c243a' : '#061018';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const cw = this.canvas.width / this.cols;
    const ch = this.canvas.height / this.rows;
    for (let j = 0; j < this.rows; j++) {
      for (let i = 0; i < this.cols; i++) {
        const idx = j * this.cols + i;
        const o = idx << 2;
        if (bufB[o + 3] >= 128) {
          ctx.fillStyle = '#1b262f';
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        } else if (mode === 'halocline') {
          const sal = bufBio[(idx << 1) + 1] / 255;
          const r = Math.round(clamp((sal - 0.45) * 420, 18, 220));
          const g = Math.round(clamp((1 - Math.abs(sal - 0.25) * 1.9) * 190, 38, 195));
          const b = Math.round(clamp((1 - sal * 0.45) * 180, 65, 200));
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        } else if (bufA[o] > 30) {
          const a = clamp((bufA[o] / 255) * 0.45, 0, 0.45);
          ctx.fillStyle = `rgba(88, 201, 185, ${a.toFixed(3)})`;
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        }
      }
    }
  }

  private renderFallback(fluid: FluidField, mode: OpticalMode): void {
    const ctx = this.fallback2d;
    if (!ctx) return;
    ctx.fillStyle = mode === 'thermal' ? '#0b1526' : mode === 'halocline' ? '#0c243a' : '#061018';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const cw = this.canvas.width / fluid.cols;
    const ch = this.canvas.height / fluid.rows;
    for (let j = 0; j < fluid.rows; j++) {
      for (let i = 0; i < fluid.cols; i++) {
        const k = j * fluid.cols + i;
        if (fluid.solid[k]) {
          ctx.fillStyle = '#1b262f';
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        } else if (mode === 'halocline') {
          const sal = fluid.salinity[k];
          const r = Math.round(clamp((sal - 0.45) * 420, 18, 220));
          const g = Math.round(clamp((1 - Math.abs(sal - 0.25) * 1.9) * 190, 38, 195));
          const b = Math.round(clamp((1 - sal * 0.45) * 180, 65, 200));
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        } else if (fluid.nutrients[k] > 0.25) {
          const a = clamp(fluid.nutrients[k] * 0.22, 0, 0.45);
          ctx.fillStyle = `rgba(88, 201, 185, ${a.toFixed(3)})`;
          ctx.fillRect(i * cw, j * ch, cw + 1, ch + 1);
        }
      }
    }
  }
}
