import { OpticalMode } from '../sim/types';

export interface PlateMetadata {
  scenarioName: string;
  mode: OpticalMode;
  organisms: number;
  species: number;
  generation: number;
  magnification: number;
}

/**
 * Composites the live WebGL2 optical canvas + high-DPI organism overlay into a
 * museum-grade Ernst Haeckel darkfield microscopy specimen plate PNG and downloads it.
 */
export function captureSpecimenPlate(
  fluidCanvas: HTMLCanvasElement,
  organismCanvas: HTMLCanvasElement,
  meta: PlateMetadata
): void {
  const w = organismCanvas.width;
  const h = organismCanvas.height;
  const footerH = Math.round(Math.max(72, h * 0.065));
  const framePad = Math.round(Math.max(18, w * 0.014));

  const out = document.createElement('canvas');
  out.width = w + framePad * 2;
  out.height = h + framePad * 2 + footerH;
  const ctx = out.getContext('2d');
  if (!ctx) return;

  // Deep marine monograph mount background
  ctx.fillStyle = '#050d14';
  ctx.fillRect(0, 0, out.width, out.height);

  // Composite WebGL2 fluid + high-DPI organisms cleanly
  ctx.drawImage(fluidCanvas, framePad, framePad, w, h);
  ctx.drawImage(organismCanvas, framePad, framePad, w, h);

  // Fine ivory optical plate frame
  ctx.strokeStyle = 'rgba(233, 229, 218, 0.24)';
  ctx.lineWidth = Math.max(1.5, w / 960);
  ctx.strokeRect(framePad + 0.5, framePad + 0.5, w - 1, h - 1);

  // Specimen plate legend footer
  const baseY = framePad + h + Math.round(footerH * 0.62);
  const titleSize = Math.round(footerH * 0.36);
  const subSize = Math.round(footerH * 0.21);

  ctx.fillStyle = '#e9e5da';
  ctx.font = `italic 500 ${titleSize}px "Iowan Old Style", Georgia, serif`;
  ctx.textAlign = 'left';
  ctx.fillText(`Pelagos — ${meta.scenarioName}`, framePad, baseY);

  const rightText = `${meta.organisms} organisms   ${meta.species} species   Gen ${meta.generation}   ${
    meta.mode[0].toUpperCase() + meta.mode.slice(1)
  } ${meta.magnification}×`;
  ctx.fillStyle = 'rgba(233, 229, 218, 0.68)';
  ctx.font = `${subSize}px "SF Mono", ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'right';
  ctx.fillText(rightText, out.width - framePad, baseY);

  out.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    link.download = `pelagos-plate-gen${meta.generation}-${stamp}.png`;
    link.href = url;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, 'image/png');
}
