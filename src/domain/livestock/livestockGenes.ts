/**
 * Livestock genetics as Rust implements them since the November 2026 update.
 *
 * Every animal carries TWO copies of each of four genes -- D, Y, F, H -- and the better copy
 * is the one expressed. The in-game panel shows the expressed value of each gene, in that
 * fixed order, as the colour of its badge: red Bad, grey Ok, green Good. A newborn gets one
 * random copy of each gene from each parent.
 *
 * Until November there was a fifth gene, L (Longevity), second in the row. Animals no longer
 * die of old age, so it is gone; `withoutLongevity` converts rows recorded before that.
 *
 * Every effect is a base value scaled by the gene's multiplier, so a balance change is a
 * one-line edit here.
 */

export const LIVESTOCK_GENES = ['D', 'Y', 'F', 'H'] as const;
export type LivestockGene = (typeof LIVESTOCK_GENES)[number];

export const GENE_LEVELS = ['low', 'mid', 'high'] as const;
export type GeneLevel = (typeof GENE_LEVELS)[number];

/** Date the gene values were last checked against the game. */
export const LIVESTOCK_DATA_AS_OF = '2026-12-17';

/** Where L sat in the five-gene rows used before November 2026. */
const LONGEVITY_INDEX = 1;

/** A row of the current four genes, from one recorded with four or with the old five. */
export function withoutLongevity<T>(row: T[]): T[] {
  return row.length === LIVESTOCK_GENES.length + 1 ? row.filter((_, i) => i !== LONGEVITY_INDEX) : row;
}

export interface LivestockGeneInfo {
  gene: LivestockGene;
  name: string;
  summary: string;
  multipliers: Record<GeneLevel, number>;
  /**
   * Inbred animals' genes act weaker: Good works as Ok, and Ok falls halfway to Bad. They
   * still pass on their Good copies.
   */
  inbredMultipliers: Record<GeneLevel, number>;
}

function gene(
  gene: LivestockGene,
  name: string,
  summary: string,
  bad: number,
  good: number
): LivestockGeneInfo {
  return {
    gene,
    name,
    summary,
    multipliers: { low: bad, mid: 1, high: good },
    inbredMultipliers: { low: bad, mid: (1 + bad) / 2, high: 1 }
  };
}

export const LIVESTOCK_GENE_INFO: Record<LivestockGene, LivestockGeneInfo> = {
  D: gene('D', 'Dung', 'How often a tame animal drops dung', 0.6, 1.6),
  Y: gene('Y', 'Yield', 'Milk or wool per gather, and how fast it regrows', 0.6, 1.6),
  F: gene('F', 'Fertility', 'Breeding cooldowns and twin chance', 0.65, 1.6),
  H: gene('H', 'Hardiness', 'How long food and water last, and how little space, grass and sun it needs', 2 / 3, 2)
};

/** Odds of each copy in a wild animal: Good 20%, Ok 50%, Bad 30%. */
export const WILD_COPY_ODDS: Record<GeneLevel, number> = { low: 0.3, mid: 0.5, high: 0.2 };

/** Wild and vendor animals are born inbred 1 time in 16. */
export const WILD_INBRED_CHANCE = 1 / 16;

/**
 * Base values at an Ok gene. A gene divides cooldowns and intervals by its multiplier and
 * multiplies amounts by it. Hardiness multiplies how long food and water last and divides
 * what the pen has to offer.
 */
export const LIVESTOCK_BASE = {
  /** Calf or lamb to adult, seconds (±10%), while owned. Adults never die of old age. */
  growUpSeconds: 3600,
  pregnancySeconds: 600,
  /** Milking cooldown and fleece regrow time, seconds. */
  gatherCooldownSeconds: 300,
  milkPerGather: 1,
  woolPerFleece: 10,
  maleBreedingCooldownSeconds: 600,
  femaleCooldownAfterBirthSeconds: 3960,
  /**
   * Dung interval at full condition, seconds (±20%). Owned adults only: cows, bulls and sheep
   * all drop dung, calves and lambs do not. One dung is 36s of biofuel.
   */
  dungIntervalSeconds: 600,
  /** Chance of twins with a Good fertility gene. */
  goodFertilityTwinChance: 0.6,
  /** Full to empty while awake, seconds. */
  foodSeconds: 1000,
  /** Full to empty, seconds. */
  waterSeconds: 100_000,
  /** Pen floor one animal needs for full room, square metres. */
  penFloorM2: 8,
  /** Share of the pen floor that must be grass, and that the sun must reach. */
  penGrassShare: 2 / 3,
  penSunShare: 1 / 3
} as const;

/** The Biofuel Generator burns one dung every this many seconds (100 an hour). */
export const BIOFUEL_SECONDS_PER_DUNG = 36;

/** What the Livestock Vendor charges for young, already owned and on a lead. */
export const VENDOR_PRICES = { calf: 300, lamb: 150 } as const;

export function geneMultiplier(gene: LivestockGene, level: GeneLevel | null, inbred = false): number {
  // An unread badge counts as Ok: it neither flatters nor punishes the animal.
  const info = LIVESTOCK_GENE_INFO[gene];
  return (inbred ? info.inbredMultipliers : info.multipliers)[level ?? 'mid'];
}

export const LEVEL_LABEL: Record<GeneLevel, string> = {
  low: 'Bad',
  mid: 'Ok',
  high: 'Good'
};

/** Next level when a badge is clicked in the editor: Ok -> Good -> Bad -> Ok. */
export function cycleLevel(level: GeneLevel | null): GeneLevel {
  if (level === 'mid' || level === null) return 'high';
  if (level === 'high') return 'low';
  return 'mid';
}
