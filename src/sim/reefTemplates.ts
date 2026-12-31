import { FluidField } from './fluid';
import { clamp } from './prng';
import { Creature, ReefTemplateId, WORLD_HEIGHT, WORLD_WIDTH } from './types';

export interface ReefTemplateMeta {
  id: ReefTemplateId;
  label: string;
  description: string;
}

export const REEF_TEMPLATES: readonly ReefTemplateMeta[] = [
  {
    id: 'atoll',
    label: 'Atoll',
    description: 'Circular coral basin with four tidal inlets and sheltered interior lagoon',
  },
  {
    id: 'venturi',
    label: 'Venturi',
    description: 'Converging basalt canyon funneling strong circulation through a central strait',
  },
  {
    id: 'archipelago',
    label: 'Islands',
    description: 'Five staggered volcanic sea-stacks generating Karman vortex streets',
  },
  {
    id: 'clear-reefs',
    label: 'Clear',
    description: 'Dissolve all basalt reef barriers back to open pelagic water',
  },
];

function drawLine(fluid: FluidField, x0: number, y0: number, x1: number, y1: number, radius: number): void {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / (radius * 0.45)));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    fluid.setSolidDisk(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, true);
  }
}

export function clearAllReefs(fluid: FluidField): void {
  fluid.solid.fill(0);
  fluid.solidDensity.fill(0);
  fluid.biofilm.fill(0);
}

/**
 * Gently evacuate any organisms that ended up inside newly stamped basalt rock
 * by relocating them to the nearest open fluid cell in an expanding spiral.
 */
export function evacuateCreaturesFromRock(fluid: FluidField, creatures: Creature[]): number {
  let moved = 0;
  for (let i = 0; i < creatures.length; i++) {
    const c = creatures[i];
    if (!fluid.isSolidWorld(c.x, c.y)) continue;

    let foundX = c.x;
    let foundY = c.y;
    let relocated = false;
    for (let r = 24; r <= 240 && !relocated; r += 20) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const tx = clamp(c.x + Math.cos(ang) * r, 32, WORLD_WIDTH - 32);
        const ty = clamp(c.y + Math.sin(ang) * r, 32, WORLD_HEIGHT - 32);
        if (!fluid.isSolidWorld(tx, ty)) {
          foundX = tx;
          foundY = ty;
          relocated = true;
          break;
        }
      }
    }

    if (relocated) {
      const dx = foundX - c.x;
      const dy = foundY - c.y;
      c.x = foundX;
      c.y = foundY;
      for (let s = 0; s < c.segments.length; s++) {
        c.segments[s].x += dx;
        c.segments[s].y += dy;
      }
      moved++;
    }
  }
  return moved;
}

/**
 * Stamp a deterministic hydrodynamic basalt reef blueprint onto the fluid tank.
 * Preserves existing organisms (evacuating any caught inside rock) and vents/jets.
 */
export function stampReefTemplate(
  fluid: FluidField,
  creatures: Creature[],
  templateId: ReefTemplateId
): { label: string; relocatedCount: number } {
  clearAllReefs(fluid);

  if (templateId === 'atoll') {
    // Four curved basalt arcs forming a sheltered circular atoll with cardinal tidal channels
    const cx = WORLD_WIDTH * 0.5;
    const cy = WORLD_HEIGHT * 0.5;
    const rx = 310;
    const ry = 235;
    const arcs: Array<[number, number]> = [
      [0.24, Math.PI * 0.5 - 0.24],
      [Math.PI * 0.5 + 0.24, Math.PI - 0.24],
      [Math.PI + 0.24, Math.PI * 1.5 - 0.24],
      [Math.PI * 1.5 + 0.24, Math.PI * 2 - 0.24],
    ];
    for (const [startA, endA] of arcs) {
      const steps = 14;
      for (let s = 0; s <= steps; s++) {
        const a = startA + ((endA - startA) * s) / steps;
        const px = cx + Math.cos(a) * rx;
        const py = cy + Math.sin(a) * ry;
        fluid.setSolidDisk(px, py, 24, true);
      }
    }
    // Gentle interior lagoon nutrient pocket
    fluid.addNutrient(cx, cy, 0.75, 190);
  } else if (templateId === 'venturi') {
    // Converging hourglass basalt walls pinching flow into an accelerated central strait
    drawLine(fluid, 640, 18, 755, 295, 26);
    drawLine(fluid, 960, 18, 845, 295, 26);
    drawLine(fluid, 640, WORLD_HEIGHT - 18, 755, 605, 26);
    drawLine(fluid, 960, WORLD_HEIGHT - 18, 845, 605, 26);
    // Outer deflector boulders for clean return eddies
    fluid.setSolidDisk(285, 450, 32, true);
    fluid.setSolidDisk(1315, 450, 32, true);
  } else if (templateId === 'archipelago') {
    // Five staggered volcanic sea-stacks tuned for vortex shedding and biofilm grazing
    fluid.setSolidDisk(320, 300, 38, true);
    fluid.setSolidDisk(540, 610, 34, true);
    drawLine(fluid, 755, 420, 845, 465, 26);
    fluid.setSolidDisk(1060, 295, 34, true);
    fluid.setSolidDisk(1280, 605, 38, true);
  }

  const relocatedCount = evacuateCreaturesFromRock(fluid, creatures);
  const meta = REEF_TEMPLATES.find((t) => t.id === templateId);
  return {
    label: meta?.label ?? templateId,
    relocatedCount,
  };
}
