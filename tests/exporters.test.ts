import { describe, expect, it } from 'vitest';
import { buildCladogramMonographSvg, buildTelemetryCsv } from '../src/ui/exporters';
import { ObservatoryPacket, packObservatoryPacket } from '../src/sim/framePacker';
import { PelagosWorld } from '../src/sim/world';
import { getScenarioById } from '../src/sim/scenarios';
import { createArchetypeGenome } from '../src/sim/genome';
import { PRNG } from '../src/sim/prng';
import { Clade } from '../src/sim/types';

function makeBaseObs(overrides: Partial<ObservatoryPacket> = {}): ObservatoryPacket {
  const world = new PelagosWorld();
  const base = packObservatoryPacket(world);
  return {
    ...base,
    ...overrides,
  };
}

describe('Scientific Monograph Exporters (SVG Cladogram & CSV Telemetry)', () => {
  it('builds a well-formed darkfield SVG monograph with XML escaping, living branches, and extinct fossils', () => {
    const rng = new PRNG(101);
    const clades: Clade[] = [
      {
        id: 1,
        parentId: null,
        name: 'Pelagothrix <alpha> & "prime"',
        hue: 168,
        bornTick: 0,
        extinctTick: null,
        generation: 1,
        peakGeneration: 5,
        livingCount: 14,
        peakPopulation: 22,
        totalBorn: 40,
        founderGenome: createArchetypeGenome('grazer', rng),
        trophicGuild: 'phototroph',
        traitNote: "winged & armored <3 'test'",
      },
      {
        id: 2,
        parentId: 1,
        name: 'Bathycalyx extinctus',
        hue: 18,
        bornTick: 120,
        extinctTick: 480,
        generation: 3,
        peakGeneration: 4,
        livingCount: 0,
        peakPopulation: 9,
        totalBorn: 12,
        founderGenome: createArchetypeGenome('predator', rng),
        trophicGuild: 'predator',
        traitNote: 'deep hunter',
      },
    ];

    const obs = makeBaseObs({ tick: 600, maxGeneration: 5, clades });
    const svg = buildCladogramMonographSvg(obs, 'Trial 10: <Capstone> & "Final" \'Run\'');

    // Standalone SVG structure & darkfield backdrop
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(svg).toContain('fill="#07131d"');
    expect(svg).toContain('id="timeline-grid"');
    expect(svg).toContain('id="cladogram-branches"');
    expect(svg).toContain('id="cladogram-nodes"');
    expect(svg).toContain('id="timeline-scale"');

    // Strict XML escaping of &, <, >, ", '
    expect(svg).not.toContain('<Capstone>');
    expect(svg).not.toContain('<alpha>');
    expect(svg).toContain('Trial 10: &lt;Capstone&gt; &amp; &quot;Final&quot; &#39;Run&#39;');
    expect(svg).toContain('Pelagothrix &lt;alpha&gt; &amp; &quot;prime&quot;');
    expect(svg).toContain('winged &amp; armored &lt;3 &#39;test&#39;');

    // Living + fossil visual encoding & parent-child connector
    expect(svg).toContain('1 living · 1 extinct fossils · Gen 5 · Tick 600 (20.0s)');
    expect(svg).toContain('stroke-dasharray="4 3"');
    expect(svg).toContain('†9');
    expect(svg).toContain('>14</text>');
    expect(svg).toContain('<path d="M ');
    expect(svg).not.toContain('NaN');
  });

  it('handles empty, single-clade, and cyclic-parent clade lists safely in buildCladogramMonographSvg', () => {
    const emptyObs = makeBaseObs({ tick: 0, maxGeneration: 1, clades: [] });
    const emptySvg = buildCladogramMonographSvg(emptyObs, '');
    expect(emptySvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(emptySvg).toContain('Pelagos Biosphere');
    expect(emptySvg).toContain('No phylogenetic lineages recorded yet.');
    expect(emptySvg).not.toContain('NaN');

    const rng = new PRNG(202);
    const cyclicClades: Clade[] = [
      {
        id: 10,
        parentId: 11,
        name: 'Cyclonema a',
        hue: 120,
        bornTick: 0,
        extinctTick: null,
        generation: 1,
        peakGeneration: 1,
        livingCount: 3,
        peakPopulation: 3,
        totalBorn: 3,
        founderGenome: createArchetypeGenome('medusa', rng),
        trophicGuild: 'omnivore',
        traitNote: '',
      },
      {
        id: 11,
        parentId: 10,
        name: 'Cyclonema b',
        hue: 220,
        bornTick: 30,
        extinctTick: null,
        generation: 2,
        peakGeneration: 2,
        livingCount: 2,
        peakPopulation: 2,
        totalBorn: 2,
        founderGenome: createArchetypeGenome('pteropod', rng),
        trophicGuild: 'phototroph',
        traitNote: '',
      },
    ];
    const cyclicSvg = buildCladogramMonographSvg(
      makeBaseObs({ tick: 90, maxGeneration: 2, clades: cyclicClades }),
      'Cycle Guard'
    );
    expect(cyclicSvg).toContain('Cyclonema a');
    expect(cyclicSvg).toContain('Cyclonema b');
    expect(cyclicSvg).not.toContain('NaN');
  });

  it('builds a clean 18-column CSV with reef_coverage_pct, salinity chemistry, and dsl_depth_pct at deterministic precision', () => {
    const expectedHeader =
      'tick,sim_time_sec,total_pop,phototrophs,omnivores,predators,living_species,shannon_h,mean_size,mean_armor,mean_temp_pref,mean_brain_units,mean_nutrients,mean_speed,reef_coverage_pct,mean_salinity_psu,halocline_delta_psu,dsl_depth_pct';

    const emptyCsv = buildTelemetryCsv(makeBaseObs({ telemetry: [] }));
    expect(emptyCsv).toBe(expectedHeader);

    const obs = makeBaseObs({
      telemetry: [
        {
          tick: 0,
          totalPop: 42,
          phototrophs: 24,
          omnivores: 12,
          predators: 6,
          speciesCount: 3,
          shannonDiversity: 1.04567,
          meanSpeed: 38.456,
          meanSize: 1.12345,
          meanArmor: 0.34567,
          meanBrainSize: 7.5,
          meanTempPref: 0.28123,
          meanNutrients: 0.65432,
          reefCoveragePct: 6.428,
          meanSalinity: 0.5,
          haloclineContrast: 0.0,
          dslDepth: 0.642,
        },
        {
          tick: 90,
          totalPop: 51,
          phototrophs: 30,
          omnivores: 14,
          predators: 7,
          speciesCount: 4,
          shannonDiversity: 1.25,
          meanSpeed: 41.2,
          meanSize: 1.05,
          meanArmor: 0.4,
          meanBrainSize: 8.125,
          meanTempPref: 0.31,
          meanNutrients: 0.52,
          reefCoveragePct: 7.1,
          meanSalinity: 0.55,
          haloclineContrast: 0.42,
          dslDepth: 0.285,
        },
      ],
    });

    const csv = buildTelemetryCsv(obs);
    const lines = csv.split('\n');
    expect(lines.length).toBe(3);
    expect(lines[0]).toBe(expectedHeader);
    expect(lines[1]).toBe(
      '0,0.00,42,24,12,6,3,1.0457,1.1235,0.3457,0.2812,7.500,0.6543,38.46,6.43,35.00,0.00,64.2'
    );
    expect(lines[2]).toBe(
      '90,3.00,51,30,14,7,4,1.2500,1.0500,0.4000,0.3100,8.125,0.5200,41.20,7.10,38.00,25.20,28.5'
    );

    // Live simulation ObservatoryPacket integrates cleanly with both exporters
    const world = new PelagosWorld();
    world.loadScenario(getScenarioById('brine-abyss'));
    world.stepMany(90);
    const liveObs = packObservatoryPacket(world);
    const liveSvg = buildCladogramMonographSvg(liveObs, 'Brine Abyss');
    const liveCsv = buildTelemetryCsv(liveObs);
    expect(liveSvg).toContain('Brine Abyss');
    expect(liveCsv.split('\n').length).toBeGreaterThanOrEqual(4);
    expect(liveCsv.split('\n')[0]).toBe(expectedHeader);
  });
});
