import { GeneLevel, LIVESTOCK_BASE, LIVESTOCK_GENES, geneMultiplier } from './livestockGenes.ts';
import { LivestockAnimal, LivestockSpecies, ObservedCondition } from './animal.ts';
import { CopyDist, GenotypeDist, inferHerdGenotypes, passedCopy } from './genotype.ts';

/**
 * What the Livestock Vendor offers for an animal, in scrap:
 *
 *   offer = 700 * type * genes * potential * health, at most 700
 *
 * - type: cattle 2/3, sheep 2/5
 * - genes: mean gene multiplier over BOTH copies of every gene, so a hidden Bad copy costs
 * - potential: how happy it was while growing up; without any, the vendor makes no offer
 * - health: 0.40 below 15% state, 0.70 at 47.5%, 1.00 from 80% up
 *
 * Type, potential and genes reproduce every published offer for healthy animals (all Ok and
 * all Good, at half and full potential). How a Bad gene or inbreeding lowers it follows from
 * the same multipliers but is not published, and the health curve was measured before
 * potential existed. The vendor also randomises his offers, so this is an estimate.
 */

export const MAX_OFFER = 700;
export const SPECIES_PRICE_FACTOR: Record<LivestockSpecies, number> = { cattle: 2 / 3, sheep: 2 / 5 };

const COPY_LEVELS: GeneLevel[] = ['low', 'mid', 'high'];

export interface SalePriceInput {
  species: LivestockSpecies;
  /** Mean gene multiplier over both copies of every gene; see `copiesGeneFactor`. */
  genes: number;
  /** 0..1. */
  potential: number;
  /** Needs/health state, 0..1. Defaults to full. */
  healthState?: number;
}

export interface SalePriceEstimate {
  price: number;
  /** Unrounded value, for comparisons. */
  exact: number;
  factors: { type: number; genes: number; potential: number; health: number };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function interpolate(x: number, points: Array<[number, number]>): number {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (x <= x1) {
      const [x0, y0] = points[i - 1];
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

export function healthFactor(healthState: number): number {
  return interpolate(clamp01(healthState), [
    [0.15, 0.4],
    [0.475, 0.7],
    [0.8, 1]
  ]);
}

/** Mean multiplier of the copies, given the odds of each gene's copy being Bad, Ok or Good. */
export function copiesGeneFactor(copies: CopyDist[], inbred: boolean): number {
  const perGene = copies.map((odds, i) =>
    COPY_LEVELS.reduce((sum, level, c) => sum + odds[c] * geneMultiplier(LIVESTOCK_GENES[i], level, inbred), 0)
  );
  return perGene.reduce((sum, value) => sum + value, 0) / perGene.length;
}

export function estimateSalePrice(input: SalePriceInput): SalePriceEstimate {
  const factors = {
    type: SPECIES_PRICE_FACTOR[input.species],
    genes: input.genes,
    potential: clamp01(input.potential),
    health: healthFactor(input.healthState ?? 1)
  };
  const exact = Math.min(MAX_OFFER, MAX_OFFER * factors.type * factors.genes * factors.potential * factors.health);
  return { price: Math.round(exact), exact, factors };
}

/** Animals grow up one hour after birth, and only grown animals can be sold. */
export const ADULT_AGE_SECONDS = LIVESTOCK_BASE.growUpSeconds;

export interface CurrentCondition {
  /** Age now, counted on from the last reading; null when never read. */
  ageSeconds: number | null;
  healthState: number | null;
  /** 0..1; null when never read, or read before it was final. */
  potential: number | null;
  /** The potential was read while the animal was growing, and it has grown up since. */
  potentialOutdated: boolean;
  isBaby: boolean | null;
  /** How old the reading is, ms. */
  readingAgeMs: number | null;
}

/**
 * Where the animal stands now, from the last panel reading. Age keeps counting while the
 * player is away, so it is projected forward from when it was read; condition is not, as it
 * depends on care the app cannot see. Potential moves until the animal is grown, so one read
 * from a baby says nothing about the adult.
 */
export function currentCondition(animal: LivestockAnimal, now: number = Date.now()): CurrentCondition {
  const observed = animal.observed;
  if (!observed) return { ageSeconds: null, healthState: null, potential: null, potentialOutdated: false, isBaby: null, readingAgeMs: null };
  const elapsed = Math.max(0, now - observed.at);
  const ageSeconds = observed.ageSeconds === null ? null : observed.ageSeconds + elapsed / 1000;
  const isBaby = ageSeconds === null ? null : ageSeconds < ADULT_AGE_SECONDS;
  const potential = observed.potential ?? null;
  const potentialOutdated =
    potential !== null && isBaby === false && observed.ageSeconds !== null && observed.ageSeconds < ADULT_AGE_SECONDS;
  return {
    ageSeconds,
    healthState: observed.overall,
    potential: potentialOutdated ? null : potential,
    potentialOutdated,
    isBaby,
    readingAgeMs: elapsed
  };
}

/** The animal's reading brought up to `now`, as the base for changing part of it. */
export function observedNow(animal: LivestockAnimal, now: number = Date.now()): ObservedCondition {
  const { ageSeconds, healthState, potential } = currentCondition(animal, now);
  return { ageSeconds, overall: healthState, potential, at: now };
}

/** A new reading of a recorded animal; what it could not read is carried over from the last. */
export function mergeObserved(animal: LivestockAnimal, next: ObservedCondition): ObservedCondition {
  const last = observedNow(animal, next.at);
  const grownSince = last.ageSeconds !== null && last.ageSeconds < ADULT_AGE_SECONDS && (next.ageSeconds ?? 0) >= ADULT_AGE_SECONDS;
  return {
    ageSeconds: next.ageSeconds ?? last.ageSeconds,
    overall: next.overall ?? last.overall,
    potential: next.potential ?? (grownSince ? null : last.potential ?? null),
    at: next.at
  };
}

/**
 * Estimate for one animal. Health and potential come from `conditions` when given, else from
 * the last reading, else full. A baby's potential is still filling up, so it counts as full. Pass its genotype from the whole herd when it is at hand: it
 * knows the hidden copies better than the animal's own badges do.
 */
export function estimateAnimalPrice(
  animal: LivestockAnimal,
  conditions: { healthState?: number; potential?: number } = {},
  genotype: GenotypeDist[] = inferHerdGenotypes([animal]).get(animal.id)!
): SalePriceEstimate {
  const current = currentCondition(animal);
  return estimateSalePrice({
    species: animal.species,
    genes: copiesGeneFactor(genotype.map(passedCopy), animal.inbred),
    potential: conditions.potential ?? (current.isBaby ? 1 : current.potential ?? 1),
    healthState: conditions.healthState ?? current.healthState ?? undefined
  });
}
