import { ScenarioDefinition, WORLD_HEIGHT, WORLD_WIDTH } from './types';

export const SCENARIOS: readonly ScenarioDefinition[] = [
  {
    id: 'tidepool-dawn',
    name: 'Tidepool Dawn',
    summary:
      'Sunlit tidal basin with a gentle oceanic gyre, volcanic reef alcoves, two warm mineral vents, and a balanced ancestral web.',
    seed: 20261230,
    config: {
      sunlight: 1.0,
      diurnalCycle: true,
      diurnalPeriod: 2400,
      viscosity: 0.0028,
      vorticity: 1.45,
      mutationRate: 0.24,
      ventIntensity: 1.0,
      ambientTemp: 0.26,
      nutrientRegen: 1.0,
      carryingCapacity: 170,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
    },
    setup: (w) => {
      // Sculpt natural basalt outcrops that create eddies & safe grazing coves
      w.drawRockLine(310, 260, 400, 340, 24);
      w.drawRockDisk(412, 355, 28);

      w.drawRockLine(1170, 560, 1280, 480, 24);
      w.drawRockDisk(1152, 578, 26);

      w.drawRockDisk(790, 745, 30);

      // Two warm mineral vents along lower basin floor
      w.addVent(520, WORLD_HEIGHT - 86, 1.05, 52);
      w.addVent(1090, WORLD_HEIGHT - 96, 1.15, 56);

      // Rich starter phytoplankton plumes
      w.seedNutrientBloom(360, 520, 1.25, 175);
      w.seedNutrientBloom(820, 310, 1.35, 200);
      w.seedNutrientBloom(1230, 330, 1.2, 165);
      w.seedNutrientBloom(540, 720, 1.1, 140);

      // Ancestral populations (diverse body plans: polychaetes, winged pteropods, pulsing medusae, hunters)
      w.spawnArchetype('grazer', 440, 420, 18, 210);
      w.spawnArchetype('pteropod', 1120, 340, 14, 190);
      w.spawnArchetype('medusa', 800, 440, 10, 220);
      w.spawnArchetype('filter', 620, 360, 10, 180);
      w.spawnArchetype('thermophile', 530, WORLD_HEIGHT - 165, 7, 90);
      w.spawnArchetype('thermophile', 1085, WORLD_HEIGHT - 175, 7, 90);
      w.spawnArchetype('predator', 830, 280, 8, 240);
    },
  },
  {
    id: 'medusa-drift',
    name: 'Medusa Drift',
    summary:
      'Deep sapphire open ocean alive with pulsing bioluminescent jellyfish bells, translucent winged sea-angels, and gliding predators riding slow thermocline currents.',
    seed: 19040618,
    config: {
      sunlight: 0.95,
      diurnalCycle: true,
      diurnalPeriod: 2800,
      viscosity: 0.0022,
      vorticity: 1.55,
      mutationRate: 0.24,
      ventIntensity: 0.95,
      ambientTemp: 0.24,
      nutrientRegen: 1.15,
      carryingCapacity: 155,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
    },
    setup: (w) => {
      w.addVent(800, WORLD_HEIGHT - 84, 1.0, 52);
      w.addJet(220, 280, 0.2, 0.75, 62);
      w.addJet(1380, 620, Math.PI + 0.2, 0.75, 62);

      w.seedNutrientBloom(420, 360, 1.45, 230);
      w.seedNutrientBloom(1180, 480, 1.45, 230);
      w.seedNutrientBloom(800, 300, 1.35, 200);

      w.spawnArchetype('medusa', 520, 420, 24, 260);
      w.spawnArchetype('medusa', 1080, 460, 20, 240);
      w.spawnArchetype('pteropod', 800, 320, 26, 280);
      w.spawnArchetype('predator', 800, 620, 4, 260);
    },
  },
  {
    id: 'darwins-labyrinth',
    name: "Darwin's Labyrinth",
    summary:
      'Four basalt basins linked by narrow navigable straits and directional current jets — bright sunlit coves in the West, warm vent chambers in the East.',
    seed: 18350915,
    config: {
      sunlight: 1.05,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.6,
      mutationRate: 0.28,
      ventIntensity: 1.35,
      ambientTemp: 0.22,
      nutrientRegen: 1.05,
      carryingCapacity: 170,
      westSunlightMultiplier: 1.2,
      eastSunlightMultiplier: 0.25,
      currentProfile: 'none',
    },
    setup: (w) => {
      // Vertical central ridge with two narrow navigable straits (top & bottom)
      w.drawRockLine(800, 20, 800, 240, 24);
      w.drawRockLine(800, 380, 800, 560, 24);
      w.drawRockLine(800, 700, 800, WORLD_HEIGHT - 20, 24);

      // Horizontal shelves creating 4 semi-isolated coves with narrow openings
      w.drawRockLine(40, 450, 310, 450, 24);
      w.drawRockLine(460, 450, 770, 450, 24);
      w.drawRockLine(830, 450, 1140, 450, 24);
      w.drawRockLine(1290, 450, WORLD_WIDTH - 40, 450, 24);

      // Directional current jets threading the straits clockwise
      w.addJet(760, 310, 0.0, 0.95, 48);
      w.addJet(1215, 430, Math.PI * 0.5, 0.9, 48);
      w.addJet(840, 630, Math.PI, 0.95, 48);
      w.addJet(385, 470, -Math.PI * 0.5, 0.9, 48);

      // Eastern hydrothermal niches
      w.addVent(1180, 240, 1.3, 52);
      w.addVent(1260, 730, 1.5, 56);

      w.seedNutrientBloom(380, 220, 1.4, 180);
      w.seedNutrientBloom(380, 680, 1.3, 180);
      w.seedNutrientBloom(1200, 220, 1.2, 170);
      w.seedNutrientBloom(1220, 680, 1.3, 170);

      w.spawnArchetype('grazer', 380, 220, 18, 140);
      w.spawnArchetype('pteropod', 380, 680, 16, 140);
      w.spawnArchetype('medusa', 1180, 240, 14, 140);
      w.spawnArchetype('thermophile', 1240, 690, 14, 130);
      w.spawnArchetype('predator', 410, 660, 6, 120);
    },
  },
  {
    id: 'allopatric-divide',
    name: 'Allopatric Divide',
    summary:
      'A solid basalt reef splits one ancestral founder population into a cool sunlit West basin and a dark hydrothermal East abyss. Fast-forward, then carve a channel.',
    seed: 18591124,
    config: {
      sunlight: 1.05,
      diurnalCycle: false,
      viscosity: 0.0026,
      vorticity: 1.35,
      mutationRate: 0.32,
      ventIntensity: 1.45,
      ambientTemp: 0.22,
      nutrientRegen: 1.1,
      carryingCapacity: 175,
      westSunlightMultiplier: 1.25,
      eastSunlightMultiplier: 0.05,
      currentProfile: 'upwelling',
    },
    setup: (w) => {
      // Complete vertical basalt barrier dividing West (x < 800) and East (x > 800)
      w.drawRockLine(WORLD_WIDTH * 0.5, 10, WORLD_WIDTH * 0.5, WORLD_HEIGHT - 10, 26);

      // East basin hydrothermal chimneys (sole energy source on dark side!)
      w.addVent(1060, WORLD_HEIGHT - 88, 1.55, 62);
      w.addVent(1350, WORLD_HEIGHT - 110, 1.45, 58);
      w.addVent(1200, 520, 1.2, 52);

      // Seed both sides evenly with nutrients and the exact same omnivore ancestor
      w.seedNutrientBloom(400, 440, 1.4, 240);
      w.seedNutrientBloom(1200, 520, 1.5, 240);

      w.spawnArchetype('filter', 400, 450, 32, 230);
      w.spawnArchetype('filter', 1200, 480, 32, 230);
    },
  },
  {
    id: 'abyssal-vents',
    name: 'Abyssal Vents',
    summary:
      'Pitch-dark deep ocean with zero sunlight. Three intense hydrothermal chimneys drive convective plumes, bioluminescence, and fierce thermal niche competition.',
    seed: 19770217,
    config: {
      sunlight: 0.0,
      diurnalCycle: false,
      viscosity: 0.0024,
      vorticity: 1.65,
      mutationRate: 0.26,
      ventIntensity: 1.6,
      ambientTemp: 0.14,
      nutrientRegen: 0.05,
      carryingCapacity: 160,
      westSunlightMultiplier: 0.0,
      eastSunlightMultiplier: 0.0,
      currentProfile: 'upwelling',
    },
    setup: (w) => {
      // Abyssal canyon ledges
      w.drawRockLine(180, WORLD_HEIGHT - 120, 320, WORLD_HEIGHT - 60, 26);
      w.drawRockLine(1280, WORLD_HEIGHT - 60, 1430, WORLD_HEIGHT - 135, 26);

      // Three fierce hydrothermal chimneys
      w.addVent(420, WORLD_HEIGHT - 76, 1.55, 62);
      w.addVent(800, WORLD_HEIGHT - 72, 1.75, 66);
      w.addVent(1180, WORLD_HEIGHT - 78, 1.55, 62);

      w.seedNutrientBloom(420, WORLD_HEIGHT - 190, 1.5, 160);
      w.seedNutrientBloom(800, WORLD_HEIGHT - 210, 1.65, 180);
      w.seedNutrientBloom(1180, WORLD_HEIGHT - 190, 1.5, 160);

      w.spawnArchetype('thermophile', 420, WORLD_HEIGHT - 190, 20, 110);
      w.spawnArchetype('thermophile', 800, WORLD_HEIGHT - 210, 24, 120);
      w.spawnArchetype('thermophile', 1180, WORLD_HEIGHT - 190, 20, 110);
      w.spawnArchetype('predator', 800, 420, 8, 280);
    },
  },
  {
    id: 'predator-crucible',
    name: 'Predator Crucible',
    summary:
      'Nutrient-rich open water tuned for Lotka-Volterra population waves and morphological arms races between agile armored grazers and fast pack hunters.',
    seed: 19250701,
    config: {
      sunlight: 1.15,
      diurnalCycle: true,
      diurnalPeriod: 2000,
      viscosity: 0.0022,
      vorticity: 1.5,
      mutationRate: 0.28,
      ventIntensity: 0.7,
      ambientTemp: 0.28,
      nutrientRegen: 1.35,
      carryingCapacity: 185,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'gentle-gyre',
    },
    setup: (w) => {
      w.addVent(800, WORLD_HEIGHT - 84, 0.9, 50);

      w.seedNutrientBloom(380, 320, 1.45, 220);
      w.seedNutrientBloom(1220, 320, 1.45, 220);
      w.seedNutrientBloom(800, 580, 1.45, 220);

      w.spawnArchetype('grazer', 420, 450, 32, 260);
      w.spawnArchetype('grazer', 1180, 450, 28, 260);
      w.spawnArchetype('filter', 800, 450, 12, 220);
      w.spawnArchetype('predator', 800, 280, 18, 300);
    },
  },
  {
    id: 'vortex-reef',
    name: 'Vortex Reef',
    summary:
      'Twin counter-rotating ocean currents surge around volcanic sea-stacks, selecting for streamlined propulsion, hydrodynamic station-keeping, and sheltered coves.',
    seed: 20010912,
    config: {
      sunlight: 1.0,
      diurnalCycle: true,
      diurnalPeriod: 2400,
      viscosity: 0.0018,
      vorticity: 2.25,
      mutationRate: 0.25,
      ventIntensity: 1.0,
      ambientTemp: 0.25,
      nutrientRegen: 1.05,
      carryingCapacity: 170,
      westSunlightMultiplier: 1.0,
      eastSunlightMultiplier: 1.0,
      currentProfile: 'twin-vortex',
    },
    setup: (w) => {
      // Sculpted volcanic sea-stacks around vortex eyes
      w.drawRockDisk(415, 450, 42);
      w.drawRockDisk(1185, 450, 42);
      w.drawRockLine(760, 195, 840, 235, 22);
      w.drawRockLine(760, 705, 840, 665, 22);

      w.addVent(800, WORLD_HEIGHT - 85, 1.15, 52);

      w.seedNutrientBloom(415, 260, 1.35, 175);
      w.seedNutrientBloom(1185, 640, 1.35, 175);
      w.seedNutrientBloom(800, 450, 1.3, 185);

      w.spawnArchetype('grazer', 360, 240, 24, 170);
      w.spawnArchetype('filter', 1220, 620, 22, 180);
      w.spawnArchetype('filter', 800, 450, 14, 160);
      w.spawnArchetype('predator', 800, 260, 10, 220);
    },
  },
];

export function getScenarioById(id: string): ScenarioDefinition {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
}
