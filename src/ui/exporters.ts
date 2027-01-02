import { ObservatoryPacket } from '../sim/framePacker';
import { Clade } from '../sim/types';
import { clamp } from '../sim/prng';

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function finiteOr(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Builds a standalone, publication-quality darkfield SVG phylogenetic monograph
 * capturing all recorded clades, right-angle lineage branches, fossil extinction
 * markers, binomial annotations, and a calibrated simulation timeline scale bar.
 */
export function buildCladogramMonographSvg(obs: ObservatoryPacket, title: string): string {
  const allClades = obs.clades ?? [];
  const cladeMap = new Map<number, Clade>();
  let livingCount = 0;
  let fossilCount = 0;

  for (let i = 0; i < allClades.length; i++) {
    const c = allClades[i];
    cladeMap.set(c.id, c);
    if (c.livingCount > 0) livingCount++;
    else fossilCount++;
  }

  // Group children by parentId (treating missing/orphaned parents as roots)
  const childrenMap = new Map<number | null, Clade[]>();
  for (let i = 0; i < allClades.length; i++) {
    const c = allClades[i];
    const pid = c.parentId !== null && c.parentId !== c.id && cladeMap.has(c.parentId) ? c.parentId : null;
    const arr = childrenMap.get(pid) ?? [];
    arr.push(c);
    childrenMap.set(pid, arr);
  }

  for (const arr of childrenMap.values()) {
    arr.sort((a, b) => {
      const aLive = a.livingCount > 0 ? 1 : 0;
      const bLive = b.livingCount > 0 ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      if (b.peakPopulation !== a.peakPopulation) return b.peakPopulation - a.peakPopulation;
      return a.bornTick - b.bornTick;
    });
  }

  const ordered: Array<{ clade: Clade; depth: number; row: number }> = [];
  const visited = new Set<number>();
  let rowIdx = 0;

  const visit = (parentId: number | null, depth: number): void => {
    const kids = childrenMap.get(parentId);
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (visited.has(k.id)) continue;
      visited.add(k.id);
      ordered.push({ clade: k, depth, row: rowIdx++ });
      visit(k.id, depth + 1);
    }
  };
  visit(null, 0);

  // Append any cyclic orphans defensively so no clade is dropped
  for (let i = 0; i < allClades.length; i++) {
    const c = allClades[i];
    if (!visited.has(c.id)) {
      visited.add(c.id);
      ordered.push({ clade: c, depth: 0, row: rowIdx++ });
    }
  }

  const width = 920;
  const headerBottom = 98;
  const plotTop = 122;
  const rowH = 34;
  const emptyPlotH = 112;
  const plotHeight = ordered.length > 0 ? ordered.length * rowH + 16 : emptyPlotH;
  const plotBottom = plotTop + plotHeight;
  const scaleY = plotBottom + 18;
  const height = scaleY + 46;

  const leftX = 40;
  const timelineW = 420;
  const timelineEnd = leftX + timelineW;
  const labelX = timelineEnd + 22;
  const badgeRightX = width - 38;

  const tickCount = Math.max(0, Math.round(finiteOr(obs.tick, 0)));
  const maxGen = Math.max(1, Math.round(finiteOr(obs.maxGeneration, 1)));
  let maxTick = Math.max(1, tickCount);
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i].clade;
    const born = Math.max(0, finiteOr(c.bornTick, 0));
    const end = Math.max(born, finiteOr(c.extinctTick ?? tickCount, tickCount));
    if (end > maxTick) maxTick = end;
  }

  const posMap = new Map<number, { x: number; y: number }>();
  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    const born = clamp(finiteOr(item.clade.bornTick, 0), 0, maxTick);
    const x = leftX + (born / maxTick) * Math.max(1, timelineW - 24);
    const y = plotTop + 14 + item.row * rowH;
    posMap.set(item.clade.id, { x, y });
  }

  const safeTitle = title.trim() || 'Pelagos Biosphere';
  const simSec = (tickCount / 30).toFixed(1);
  const subtitle = `${livingCount} living · ${fossilCount} extinct fossils · Gen ${maxGen} · Tick ${tickCount} (${simSec}s)`;

  const gridLines: string[] = [];
  const scaleTicks: string[] = [];
  const fracMarks = [0, 0.25, 0.5, 0.75, 1];
  for (let i = 0; i < fracMarks.length; i++) {
    const f = fracMarks[i];
    const gx = leftX + f * timelineW;
    const tVal = Math.round(f * maxTick);
    gridLines.push(
      `<line x1="${gx.toFixed(1)}" y1="${plotTop - 6}" x2="${gx.toFixed(1)}" y2="${plotBottom}" stroke="#e9e5da" stroke-opacity="0.07" stroke-width="1" />`
    );
    const anchor = i === 0 ? 'start' : i === fracMarks.length - 1 ? 'end' : 'middle';
    const label = i === fracMarks.length - 1 ? `t${tVal} (${(tVal / 30).toFixed(1)}s)` : `t${tVal}`;
    scaleTicks.push(
      `<line x1="${gx.toFixed(1)}" y1="${scaleY}" x2="${gx.toFixed(1)}" y2="${scaleY + 5}" stroke="#e9e5da" stroke-opacity="0.38" stroke-width="1" />` +
        `<text x="${gx.toFixed(1)}" y="${scaleY + 18}" text-anchor="${anchor}" fill="#93a5b0" font-family="'SF Mono', ui-monospace, Menlo, monospace" font-size="10">${escapeXml(label)}</text>`
    );
  }

  const branchParts: string[] = [];
  const nodeParts: string[] = [];

  if (ordered.length === 0) {
    nodeParts.push(
      `<text x="${(width * 0.5).toFixed(1)}" y="${(plotTop + emptyPlotH * 0.5).toFixed(1)}" text-anchor="middle" fill="#8fa2ad" font-family="'Iowan Old Style', Georgia, serif" font-style="italic" font-size="14">No phylogenetic lineages recorded yet.</text>`
    );
  } else {
    for (let i = 0; i < ordered.length; i++) {
      const c = ordered[i].clade;
      const pos = posMap.get(c.id)!;
      const isLiving = c.livingCount > 0;
      const hue = Math.round(((finiteOr(c.hue, 180) % 360) + 360) % 360);
      const strokeCol = isLiving ? `hsl(${hue}, 72%, 66%)` : '#8fa0ab';
      const strokeOp = isLiving ? '0.94' : '0.58';

      const endTickVal = clamp(finiteOr(c.extinctTick ?? tickCount, tickCount), 0, maxTick);
      const rawEndX = leftX + (endTickVal / maxTick) * timelineW;
      const endX = clamp(Math.max(pos.x + 14, rawEndX), pos.x + 6, timelineEnd);

      // Alternating subtle horizontal band for scan readability
      if (i % 2 === 1) {
        branchParts.push(
          `<rect x="28" y="${(pos.y - 16).toFixed(1)}" width="${width - 56}" height="${rowH}" rx="4" fill="#e9e5da" fill-opacity="0.025" />`
        );
      }

      // Right-angle parent-child cladogram connector
      if (c.parentId !== null && posMap.has(c.parentId)) {
        const pPos = posMap.get(c.parentId)!;
        const branchX = clamp(Math.max(pPos.x, pos.x - 12), leftX, pos.x);
        branchParts.push(
          `<path d="M ${branchX.toFixed(1)} ${pPos.y.toFixed(1)} L ${branchX.toFixed(1)} ${pos.y.toFixed(1)} L ${pos.x.toFixed(1)} ${pos.y.toFixed(1)}" fill="none" stroke="${strokeCol}" stroke-opacity="${isLiving ? '0.72' : '0.45'}" stroke-width="${isLiving ? '1.45' : '1.05'}"${isLiving ? '' : ' stroke-dasharray="4 3"'} />`
        );
      }

      // Horizontal stratigraphic span
      branchParts.push(
        `<line x1="${pos.x.toFixed(1)}" y1="${pos.y.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${pos.y.toFixed(1)}" stroke="${strokeCol}" stroke-opacity="${strokeOp}" stroke-width="${isLiving ? '2.5' : '1.45'}"${isLiving ? '' : ' stroke-dasharray="4 3"'} />`
      );

      // Origin node + living tip or extinct fossil cross
      nodeParts.push(
        `<circle cx="${pos.x.toFixed(1)}" cy="${pos.y.toFixed(1)}" r="${isLiving ? '3.6' : '2.7'}" fill="${strokeCol}" fill-opacity="${strokeOp}" />`
      );

      if (isLiving) {
        nodeParts.push(
          `<circle cx="${endX.toFixed(1)}" cy="${pos.y.toFixed(1)}" r="2.5" fill="${strokeCol}" />`
        );
      } else {
        nodeParts.push(
          `<path d="M ${(endX - 3.2).toFixed(1)} ${(pos.y - 3.2).toFixed(1)} L ${(endX + 3.2).toFixed(1)} ${(pos.y + 3.2).toFixed(1)} M ${(endX + 3.2).toFixed(1)} ${(pos.y - 3.2).toFixed(1)} L ${(endX - 3.2).toFixed(1)} ${(pos.y + 3.2).toFixed(1)}" stroke="#df6c5c" stroke-opacity="0.82" stroke-width="1.3" />`
        );
      }

      // Binomial name, trait note, and population / fossil peak badge
      const genRange =
        c.peakGeneration > c.generation ? `Gen ${c.generation}-${c.peakGeneration}` : `Gen ${c.generation}`;
      const noteDetail = c.traitNote
        ? `${c.trophicGuild} · ${genRange} · ${c.traitNote}`
        : `${c.trophicGuild} · ${genRange}`;
      const badge = isLiving ? `${c.livingCount}` : `†${c.peakPopulation}`;
      const nameFill = isLiving ? '#e9e5da' : '#9aaab5';
      const badgeFill = isLiving ? '#58c9b9' : '#e5a94c';

      nodeParts.push(
        `<text x="${labelX}" y="${(pos.y - 1).toFixed(1)}" fill="${nameFill}" font-family="'Iowan Old Style', 'Palatino Linotype', Georgia, serif" font-style="italic" font-size="13">${escapeXml(c.name)}</text>` +
          `<text x="${labelX}" y="${(pos.y + 11.5).toFixed(1)}" fill="#7f93a0" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif" font-size="10">${escapeXml(noteDetail)}</text>` +
          `<text x="${badgeRightX}" y="${(pos.y + 3).toFixed(1)}" text-anchor="end" fill="${badgeFill}" font-family="'SF Mono', ui-monospace, Menlo, monospace" font-size="11">${escapeXml(badge)}</text>`
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(`Pelagos phylogenetic cladogram monograph: ${safeTitle}`)}">`,
    `  <title>${escapeXml(`Pelagos — ${safeTitle} Phylogenetic Monograph`)}</title>`,
    `  <rect width="${width}" height="${height}" fill="#07131d" />`,
    `  <rect x="14" y="14" width="${width - 28}" height="${height - 28}" rx="10" fill="none" stroke="#e9e5da" stroke-opacity="0.18" stroke-width="1" />`,
    `  <text x="36" y="42" fill="#58c9b9" font-family="'SF Mono', ui-monospace, Menlo, monospace" font-size="10" letter-spacing="1.4">PELAGOS · PHYLOGENETIC MONOGRAPH</text>`,
    `  <text x="36" y="67" fill="#e9e5da" font-family="'Iowan Old Style', 'Palatino Linotype', Georgia, serif" font-size="22" font-weight="500">${escapeXml(safeTitle)}</text>`,
    `  <text x="36" y="86" fill="#9fb0ba" font-family="'SF Mono', ui-monospace, Menlo, monospace" font-size="11">${escapeXml(subtitle)}</text>`,
    `  <line x1="28" y1="${headerBottom}" x2="${width - 28}" y2="${headerBottom}" stroke="#e9e5da" stroke-opacity="0.14" stroke-width="1" />`,
    `  <g id="timeline-grid">`,
    ...gridLines.map((l) => `    ${l}`),
    `  </g>`,
    `  <g id="cladogram-branches">`,
    ...branchParts.map((l) => `    ${l}`),
    `  </g>`,
    `  <g id="cladogram-nodes">`,
    ...nodeParts.map((l) => `    ${l}`),
    `  </g>`,
    `  <g id="timeline-scale">`,
    `    <line x1="${leftX}" y1="${scaleY}" x2="${timelineEnd}" y2="${scaleY}" stroke="#e9e5da" stroke-opacity="0.32" stroke-width="1" />`,
    ...scaleTicks.map((l) => `    ${l}`),
    `    <line x1="${labelX}" y1="${scaleY + 2}" x2="${labelX + 20}" y2="${scaleY + 2}" stroke="#58c9b9" stroke-width="2.4" />`,
    `    <text x="${labelX + 26}" y="${scaleY + 6}" fill="#9fb0ba" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="10.5">Living clade (active count)</text>`,
    `    <line x1="${labelX + 186}" y1="${scaleY + 2}" x2="${labelX + 206}" y2="${scaleY + 2}" stroke="#8fa0ab" stroke-width="1.4" stroke-dasharray="4 3" />`,
    `    <text x="${labelX + 212}" y="${scaleY + 6}" fill="#9fb0ba" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="10.5">Extinct fossil (†peak)</text>`,
    `  </g>`,
    `</svg>`,
  ].join('\n');
}

const TELEMETRY_CSV_HEADER =
  'tick,sim_time_sec,total_pop,phototrophs,omnivores,predators,living_species,shannon_h,mean_size,mean_armor,mean_temp_pref,mean_brain_units,mean_nutrients,mean_speed,reef_coverage_pct,mean_salinity_psu,halocline_delta_psu,dsl_depth_pct';

/**
 * Builds a clean, deterministic CSV table from the observatory's live telemetry series,
 * including trophic counts, evolutionary trait drift, biodiversity, reef coverage, and salinity chemistry.
 */
export function buildTelemetryCsv(obs: ObservatoryPacket): string {
  const pts = obs.telemetry ?? [];
  const lines: string[] = [TELEMETRY_CSV_HEADER];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const tick = Math.round(finiteOr(p.tick, 0));
    const meanSalPsu =
      typeof p.meanSalinity === 'number' && Number.isFinite(p.meanSalinity)
        ? 5 + p.meanSalinity * 60
        : 0;
    const haloclineDeltaPsu = finiteOr(p.haloclineContrast, 0) * 60;
    lines.push(
      [
        tick,
        (tick / 30).toFixed(2),
        Math.round(finiteOr(p.totalPop, 0)),
        Math.round(finiteOr(p.phototrophs, 0)),
        Math.round(finiteOr(p.omnivores, 0)),
        Math.round(finiteOr(p.predators, 0)),
        Math.round(finiteOr(p.speciesCount, 0)),
        finiteOr(p.shannonDiversity, 0).toFixed(4),
        finiteOr(p.meanSize, 0).toFixed(4),
        finiteOr(p.meanArmor, 0).toFixed(4),
        finiteOr(p.meanTempPref, 0).toFixed(4),
        finiteOr(p.meanBrainSize, 0).toFixed(3),
        finiteOr(p.meanNutrients, 0).toFixed(4),
        finiteOr(p.meanSpeed, 0).toFixed(2),
        finiteOr(p.reefCoveragePct, 0).toFixed(2),
        meanSalPsu.toFixed(2),
        haloclineDeltaPsu.toFixed(2),
        (finiteOr(p.dslDepth, 0.5) * 100).toFixed(1),
      ].join(',')
    );
  }
  return lines.join('\n');
}

/** Triggers a browser file download for a generated text artifact (SVG, CSV, JSON). */
export function downloadTextArtifact(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
