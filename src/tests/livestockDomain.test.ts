import { describe, it, expect } from 'vitest';
import {
  createAnimal,
  decodeGeneRow,
  findScannedAnimal,
  encodeAnimalGenes,
  encodeGeneRow,
  LivestockGeneRow,
  mergeScannedRows,
  suggestAnimalName
} from '../domain/livestock/animal.ts';
import { GeneLevel, cycleLevel } from '../domain/livestock/livestockGenes.ts';
import { currentCondition, estimateAnimalPrice, estimateSalePrice, healthFactor, mergeObserved, observedNow } from '../domain/livestock/pricing.ts';
import { animalStats } from '../domain/livestock/stats.ts';
import { sanitizeHerd } from '../domain/livestock/herdCodec.ts';
import { evaluatePair, relationBetween, suggestPairs } from '../domain/livestock/pairing.ts';
import {
  WILD_GENOTYPE,
  breedsTrue,
  conditionOnExpressed,
  exactGenotype,
  hidesBad,
  inferHerdGenotypes,
  offspringGenotype
} from '../domain/livestock/genotype.ts';

function row(levels: string, marker: LivestockGeneRow['marker'] = { value: 0, color: 'pink' }): LivestockGeneRow {
  const map: Record<string, GeneLevel | null> = { r: 'low', n: 'mid', g: 'high', '?': null };
  return { levels: levels.split('').map((ch) => map[ch]), marker };
}

describe('livestock gene rows', () => {
  it('round-trips the compact row code', () => {
    const original = row('rg?g', { value: 12, color: 'blue' });
    const code = encodeGeneRow(original);
    expect(code).toBe('rg?g|12b');
    expect(decodeGeneRow(code)).toEqual(original);
  });

  it('rejects malformed codes', () => {
    expect(decodeGeneRow('rng|0p')).toBeNull();
    expect(decodeGeneRow('rngx|0p')).toBeNull();
    expect(decodeGeneRow('rnggg-0p')).toBeNull();
  });

  it('encodes both rows so two reads of one panel compare equal', () => {
    const a = encodeAnimalGenes([row('rrrr'), row('rrrr', { value: 1, color: 'blue' })]);
    const b = encodeAnimalGenes([row('rrrr'), row('rrrr', { value: 1, color: 'blue' })]);
    expect(a).toBe(b);
    expect(a).toBe('rrrr|0p/rrrr|1b');
  });

  it('cycles badge levels neutral -> green -> red -> neutral', () => {
    expect(cycleLevel('mid')).toBe('high');
    expect(cycleLevel('high')).toBe('low');
    expect(cycleLevel('low')).toBe('mid');
    expect(cycleLevel(null)).toBe('high');
  });

  it('numbers default names within a kind', () => {
    const herd = [
      createAnimal({ species: 'cattle', sex: 'female', name: 'Cow 1' }),
      createAnimal({ species: 'cattle', sex: 'male', name: 'Bull 1' })
    ];
    expect(suggestAnimalName('cattle', 'female', herd)).toBe('Cow 2');
    expect(suggestAnimalName('sheep', 'male', herd)).toBe('Ram 1');
  });
});

describe('herds from before the Longevity gene was removed', () => {
  const marker = { value: 6, color: 'purple' };
  const saved = (rows: unknown[]) => [{ id: 'a', name: 'Desiree', species: 'cattle', sex: 'female', rows, inbred: false, source: 'scan', createdAt: 1 }];

  it('keeps every animal, dropping only the second gene', () => {
    const herd = sanitizeHerd(saved([
      { levels: ['low', 'high', 'mid', null, 'high'], marker },
      { levels: ['low', 'low', 'low', 'mid', 'high'], marker }
    ]));
    expect(herd).toHaveLength(1);
    expect(herd[0].name).toBe('Desiree');
    expect(herd[0].rows.map((r) => r.levels)).toEqual([['low', 'mid', null, 'high'], ['low', 'low', 'mid', 'high']]);
  });

  it('leaves a herd of four genes alone, and drops rows of any other length', () => {
    const levels = ['low', 'mid', 'high', 'high'];
    expect(sanitizeHerd(saved([{ levels, marker }]))[0].rows[0].levels).toEqual(levels);
    expect(sanitizeHerd(saved([{ levels: ['low', 'mid', 'high'], marker }]))).toEqual([]);
  });

  it('still decodes a row code with five genes', () => {
    expect(encodeGeneRow(decodeGeneRow('rgn?g|12b')!)).toBe('rn?g|12b');
  });
});

describe('time passing, and scanning again', () => {
  const HOUR = 3_600_000;
  const read = (observed: object) => ({
    ...createAnimal({ species: 'cattle', rows: [row('nngn', { value: 4, color: 'teal' })], gameName: 'Tim' }),
    observed: { ageSeconds: 25, overall: 0.97, potential: 0, at: Date.now() - 2 * HOUR, ...observed }
  });

  it('does not take a potential read from a baby for the final one', () => {
    const grown = read({});
    expect(currentCondition(grown)).toMatchObject({ isBaby: false, potential: null, potentialOutdated: true });
    expect(estimateAnimalPrice(grown).factors.potential).toBe(1);
    // Read once grown, it is final however long ago that was.
    expect(estimateAnimalPrice(read({ ageSeconds: 4000 })).factors.potential).toBe(0);
  });

  it('keeps the age counting when another value is edited', () => {
    const edited = { ...read({}), observed: { ...observedNow(read({})), potential: 0.8 } };
    expect(currentCondition(edited)).toMatchObject({ isBaby: false, potential: 0.8 });
    expect(Math.round(edited.observed.ageSeconds! / 60)).toBe(120);
  });

  it('keeps what a blurred rescan could not read', () => {
    const at = Date.now();
    const merged = mergeObserved(read({ ageSeconds: 4000, potential: 0.6 }), { ageSeconds: null, overall: null, potential: null, at });
    expect(merged).toMatchObject({ overall: 0.97, potential: 0.6, at });
    expect(Math.round(merged.ageSeconds!)).toBe(4000 + 7200);
    // A baby's potential is not carried into its adult life.
    expect(mergeObserved(read({}), { ageSeconds: 7300, overall: 1, potential: null, at }).potential).toBeNull();
  });

  it('keeps the marker number and the hidden row, but takes changed genes as they are', () => {
    const known = [row('nngn', { value: 4, color: 'teal' }), row('rnnr', { value: 2, color: 'pink' })];
    expect(mergeScannedRows(known, [decodeGeneRow('nngn|?t')!])).toEqual(known);
    const changed = [decodeGeneRow('gngn|?t')!];
    expect(mergeScannedRows(known, changed)).toEqual(changed);
  });

  it('finds the same animal without its marker number, unless two could match', () => {
    const scan = { rows: [decodeGeneRow('nngn|?t')!], name: null, species: 'cattle' as const };
    const tim = read({});
    expect(findScannedAnimal([tim], scan)).toBe(tim);
    expect(findScannedAnimal([tim, { ...read({}), rows: [row('nngn', { value: 5, color: 'teal' })] }], scan)).toBeNull();
  });
});

describe('livestock vendor offers', () => {
  const pure = (species: 'cattle' | 'sheep', genes: string) => createAnimal({ species, rows: [row(genes), row(genes)] });

  it('reproduces the published offers for healthy animals', () => {
    const offer = (species: 'cattle' | 'sheep', genes: string, potential: number) =>
      Math.floor(estimateAnimalPrice(pure(species, genes), { potential }).exact + 1e-6);
    expect([offer('cattle', 'nnnn', 0.5), offer('cattle', 'gggg', 0.5)]).toEqual([233, 396]);
    expect([offer('cattle', 'nnnn', 1), offer('cattle', 'gggg', 1)]).toEqual([466, 700]);
    expect([offer('sheep', 'nnnn', 0.5), offer('sheep', 'gggg', 0.5)]).toEqual([140, 238]);
    expect([offer('sheep', 'nnnn', 1), offer('sheep', 'gggg', 1)]).toEqual([280, 476]);
  });

  it('is nothing without potential, and assumes full potential until it is read', () => {
    const cow = pure('cattle', 'nnnn');
    expect(estimateAnimalPrice({ ...cow, observed: { ageSeconds: 9000, overall: 1, potential: 0, at: 0 } }).price).toBe(0);
    expect(estimateAnimalPrice(cow).factors.potential).toBe(1);
  });

  it('prices a baby at what it could reach, since its potential is still filling', () => {
    const calf = { ...pure('cattle', 'nnnn'), observed: { ageSeconds: 60, overall: 1, potential: 0, at: Date.now() } };
    expect(estimateAnimalPrice(calf).factors.potential).toBe(1);
  });

  it('counts the hidden copy: a carrier of Bad is worth less than a pure animal', () => {
    const carrier = createAnimal({ species: 'sheep', rows: [row('gggg'), row('rrrr')] });
    expect(estimateAnimalPrice(carrier).exact).toBeLessThan(estimateAnimalPrice(pure('sheep', 'gggg')).exact);
  });

  it('hits the health anchors exactly and interpolates between them', () => {
    expect(healthFactor(0.1)).toBeCloseTo(0.4);
    expect(healthFactor(0.475)).toBeCloseTo(0.7);
    expect(healthFactor(0.9)).toBeCloseTo(1);
    expect(healthFactor(0.6375)).toBeCloseTo(0.85);
    expect(estimateSalePrice({ species: 'cattle', genes: 1, potential: 1, healthState: 0 }).exact).toBeCloseTo((700 * 2 / 3) * 0.4);
  });
});

describe('livestock stats (game values)', () => {
  const stats = (partial: Parameters<typeof createAnimal>[0]) =>
    Object.fromEntries(animalStats(createAnimal(partial)).map((s) => [s.label, s.value]));

  it('matches the published Good values', () => {
    const cow = stats({ species: 'cattle', sex: 'female', rows: [row('gggg')] });
    expect(cow['Dung interval']).toBe('6m 15s (9.6/h)');
    expect(cow['Milk per milking']).toBe('2');
    expect(cow['Milking cooldown']).toBe('3m 8s');
    expect(cow['Cooldown after giving birth']).toBe('41m 15s');
    expect(cow['Twins chance']).toBe('60%');
    expect(cow['Male breeding cooldown']).toBeUndefined();
    expect(cow['Food lasts (full to empty)']).toBe('33m 20s');
    expect(cow['Water lasts (full to empty)']).toBe('55h 33m');
    expect(cow['Pen floor for full room']).toBe('4 m²');
    expect(cow['Pen floor that must be grass']).toBe('33%');
    expect(cow['Pen floor the sun must reach']).toBe('17%');
  });

  it('matches the published Ok and Bad values', () => {
    const bad = stats({ species: 'sheep', sex: 'male', rows: [row('rrrr')] });
    expect(bad['Dung interval']).toBe('16m 40s (3.6/h)');
    expect(bad['Wool per full fleece']).toBe('6');
    expect(bad['Fleece regrow']).toBe('8m 20s');
    expect(bad['Male breeding cooldown']).toBe('15m 23s');
    expect(bad['Food lasts (full to empty)']).toBe('11m 7s');
    expect(bad['Pen floor for full room']).toBe('12 m²');
    expect(bad['Pen floor that must be grass']).toBe('100%');
    const ok = stats({ species: 'sheep', sex: 'male', rows: [row('nnnn')] });
    expect(ok['Dung interval']).toBe('10m (6/h)');
    expect(ok['Wool per full fleece']).toBe('10');
    expect(ok['Food lasts (full to empty)']).toBe('16m 40s');
  });

  it('matches the published inbred values: Good works as Ok, Ok falls halfway to Bad', () => {
    const ok = stats({ inbred: true, species: 'sheep', sex: 'unknown', rows: [row('nnnn')] });
    expect(ok['Dung interval']).toBe('12m 30s (4.8/h)');
    expect(ok['Wool per full fleece']).toBe('8');
    expect(ok['Fleece regrow']).toBe('6m 15s');
    expect(ok['Cooldown after giving birth']).toBe('1h 20m');
    expect(ok['Male breeding cooldown']).toBe('12m 7s');
    expect(ok['Food lasts (full to empty)']).toBe('13m 53s');
    expect(ok['Pen floor for full room']).toBe('9.6 m²');
    const good = stats({ inbred: true, species: 'cattle', sex: 'female', rows: [row('gggg')] });
    expect(good['Milk per milking']).toBe('1');
    expect(good['Dung interval']).toBe('10m (6/h)');
    expect(good['Twins chance']).toBe('0%');
  });

  it('needs 11 Good-dung adults per Biofuel Generator, and no dung from babies', () => {
    const cow = createAnimal({ species: 'cattle', sex: 'female', rows: [row('gnnn')] });
    expect(animalStats(cow).find((s) => s.gene === 'D')?.note).toMatch(/^11 adults/);
    const calf = createAnimal({ species: 'cattle', rows: [row('gnnn')], observed: { ageSeconds: 600, overall: 1, at: Date.now() } });
    expect(animalStats(calf).find((s) => s.gene === 'D')?.applies).toBe(false);
  });
});

describe('hidden copies', () => {
  it('knows a Bad badge means two Bad copies', () => {
    const d = conditionOnExpressed(WILD_GENOTYPE, 'low');
    expect(breedsTrue(d)).toBe(0);
    expect(hidesBad(d)).toBeCloseTo(1);
  });

  it('estimates a wild Ok badge: 25 of 55 pure Ok, the rest hiding Bad', () => {
    const d = conditionOnExpressed(WILD_GENOTYPE, 'mid');
    expect(hidesBad(d)).toBeCloseTo(0.3 / 0.55);
  });

  it('estimates a wild Good badge: 1 in 9 pure Good', () => {
    const d = conditionOnExpressed(WILD_GENOTYPE, 'high');
    expect(breedsTrue(d)).toBeCloseTo(0.04 / 0.36);
  });

  it('passes one random copy from each parent', () => {
    const pure = exactGenotype('high', 'high');
    const carrier = exactGenotype('high', 'low');
    const child = offspringGenotype(pure, carrier);
    // GG x GB -> half GG, half GB: always shows Good, pure half the time.
    expect(breedsTrue(child)).toBeCloseTo(0.5);
    expect(hidesBad(child)).toBeCloseTo(0.5);
  });

  it('uses recorded parents: two pure Good parents make a pure Good calf', () => {
    const mum = createAnimal({ id: 'm', sex: 'female', rows: [row('gggg'), row('gggg')] });
    const dad = createAnimal({ id: 'd', sex: 'male', rows: [row('gggg'), row('gggg')] });
    const calf = createAnimal({ id: 'c', motherId: 'm', fatherId: 'd', rows: [row('gggg')] });
    const genotypes = inferHerdGenotypes([mum, dad, calf]);
    expect(breedsTrue(genotypes.get('c')![0])).toBeCloseTo(1);
  });

  it('survives a parent loop in the records', () => {
    const a = createAnimal({ id: 'a', motherId: 'b', rows: [row('nnnn')] });
    const b = createAnimal({ id: 'b', motherId: 'a', rows: [row('nnnn')] });
    expect(inferHerdGenotypes([a, b]).size).toBe(2);
  });
});

describe('livestock pairing (documented inheritance)', () => {
  // Two-row animals are known exactly: the rows are their two copies.
  const pureBull = createAnimal({ id: 'bull', species: 'cattle', sex: 'male', rows: [row('gggg'), row('gggg')] });
  const carrierCow = createAnimal({ id: 'cow', species: 'cattle', sex: 'female', rows: [row('gggg'), row('rrrr')] });

  it('a pure Good parent makes every calf show Good, and half of them pure', () => {
    const pair = evaluatePair(pureBull, carrierCow, [pureBull, carrierCow]);
    expect(pair.perGene[0].high).toBeCloseTo(1);
    expect(pair.allHighChance).toBeCloseTo(1);
    expect(pair.godCloneChance).toBeCloseTo(0.5 ** 4);
    expect(pair.relation).toBeNull();
  });

  it('two carriers of Bad can throw a Bad calf', () => {
    const carrierBull = createAnimal({ id: 'cb', species: 'cattle', sex: 'male', rows: [row('gggg'), row('rrrr')] });
    const pair = evaluatePair(carrierBull, carrierCow, [carrierBull, carrierCow]);
    expect(pair.perGene[2].low).toBeCloseTo(0.25);
    expect(pair.perGene[2].high).toBeCloseTo(0.75);
  });

  it('only pairs opposite sexes of the same species', () => {
    const ewe = createAnimal({ id: 'ewe', species: 'sheep', sex: 'female' });
    const cow2 = createAnimal({ id: 'cow2', species: 'cattle', sex: 'female' });
    const pairs = suggestPairs([pureBull, carrierCow, ewe, cow2]);
    expect(pairs).toHaveLength(2);
    for (const pair of pairs) {
      expect(pair.male.id).toBe('bull');
      expect(pair.female.species).toBe('cattle');
    }
  });

  it('ranks the cow most likely to give all-Good calves first', () => {
    const carrierBull = createAnimal({ id: 'cb', species: 'cattle', sex: 'male', rows: [row('gggg'), row('rrrr')] });
    const weakCow = createAnimal({ id: 'weak', species: 'cattle', sex: 'female', rows: [row('rrrr'), row('rrrr')] });
    const pairs = suggestPairs([carrierBull, weakCow, carrierCow], 'allHigh');
    expect(pairs[0].female.id).toBe('cow');
  });

  it('flags recorded relatives and scores them as inbred', () => {
    const calf = createAnimal({ id: 'calf', species: 'cattle', sex: 'female', motherId: 'cow', fatherId: 'bull', rows: [row('nnnn'), row('nnnn')] });
    const herd = [pureBull, carrierCow, calf];
    expect(relationBetween(pureBull, calf, herd)).toBe('parent-child');
    const sibling = createAnimal({ id: 'sib', species: 'cattle', sex: 'male', motherId: 'cow', fatherId: 'bull' });
    expect(relationBetween(sibling, calf, [...herd, sibling])).toBe('siblings');

    const inbred = evaluatePair(pureBull, calf, herd);
    expect(inbred.relation).toBe('parent-child');
    // Every calf shows Good, which inbreeding weakens to Ok.
    expect(inbred.expectedGeneFactor).toBeCloseTo(1);
  });

  it('finds a shared grandparent', () => {
    const grandma = createAnimal({ id: 'gm', species: 'cattle', sex: 'female' });
    const mumA = createAnimal({ id: 'ma', species: 'cattle', sex: 'female', motherId: 'gm' });
    const mumB = createAnimal({ id: 'mb', species: 'cattle', sex: 'female', motherId: 'gm' });
    const a = createAnimal({ id: 'a', species: 'cattle', sex: 'male', motherId: 'ma' });
    const b = createAnimal({ id: 'b', species: 'cattle', sex: 'female', motherId: 'mb' });
    expect(relationBetween(a, b, [grandma, mumA, mumB, a, b])).toBe('shared-ancestor');
  });
});

describe('no duplicates: a scan finds the animal it belongs to', () => {
  const naomi = createAnimal({ id: 'n', species: 'sheep', gameName: 'Naomi', rows: [row('ngng', { value: 10, color: 'lime' })] });
  const unnamed = createAnimal({ id: 'u', species: 'cattle', rows: [row('rgnn', { value: 6, color: 'purple' })] });
  const herd = [naomi, unnamed];

  it('finds an animal by name even when its genes and number read differently', () => {
    const scan = { rows: [row('rrrr', { value: 3, color: 'blue' })], name: 'Naomj', species: 'sheep' as const };
    expect(findScannedAnimal(herd, scan)?.id).toBe('n');
  });

  it('gives a name to the same animal scanned before names were read', () => {
    const scan = { rows: [row('rgnn', { value: 6, color: 'purple' })], name: 'Desiree', species: 'cattle' as const };
    expect(findScannedAnimal(herd, scan)?.id).toBe('u');
  });

  it('treats a different name as a different animal, even with the same genes', () => {
    const scan = { rows: [row('ngng', { value: 10, color: 'lime' })], name: 'Miriam', species: 'sheep' as const };
    expect(findScannedAnimal(herd, scan)).toBeNull();
  });

  it('falls back to identical genes when no name could be read', () => {
    expect(findScannedAnimal(herd, { rows: naomi.rows, name: null, species: null })?.id).toBe('n');
    expect(findScannedAnimal(herd, { rows: [row('gggg')], name: null, species: null })).toBeNull();
  });

  it('never matches across species', () => {
    expect(findScannedAnimal(herd, { rows: naomi.rows, name: 'Naomi', species: 'cattle' })).toBeNull();
  });
});
