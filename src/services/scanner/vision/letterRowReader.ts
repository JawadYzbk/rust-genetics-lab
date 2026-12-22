import type { RasterImage } from '../scannerTypes.ts';
import type { GeneLetter } from './glyphTemplates.ts';
import { LETTER_CELLS, LETTER_ROWS } from './geneLetterData.ts';
import { Box, GREEN, MIN_CAP, RED, findLetterRows, inkClass } from './letterRowFinder.ts';

/**
 * Reads the gene row of Rust's new engine.
 *
 * The new engine's item panel no longer draws genes as badges. The GENETICS line ends in six
 * plain capitals, green for G, Y and H and red for W and X, set in the game's UI font and
 * right-aligned with the numbers on the lines around it. Letters are proportional and nearly
 * touch at small UI scales, so there are no even slots to cut: the row is decoded as a line
 * of text in a known font instead.
 *
 * Nothing is calibrated. A row is found by its colours and proportions, at any resolution
 * and UI scale, and has to pass three tests nothing else on screen passes together:
 *
 *   1. six letters of that font, at their own spacing, explain its pixels;
 *   2. the panel behind it is dark and colourless (not an item icon, not terrain);
 *   3. a white value ends at the same right edge one line above or below.
 */

const GENES = 6;

/** The game's own ink colours, measured on captures. */
const RED_INK = [212, 90, 71] as const;
const GREEN_INK = [157, 207, 69] as const;

/** Distance between the panel's lines, in capital heights. */
const LINE_PITCH = 2.18;

/** Letter positions are searched in quarter pixels. */
const STEPS = 4;

export interface LetterRowRead {
  genes: string;
  /** 0..100, from how well the letters explain the pixels and beat their alternatives. */
  confidence: number;
  slotConfidences: number[];
  minSlotConfidence: number;
  /** Capital height in pixels: the panel's scale. */
  capHeight: number;
  /** The text's box in image pixels. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Unexplained share of the letters' ink; 0 is a perfect match. */
  residual: number;
}

export interface LetterRowOptions {
  /** Capital height from an earlier read of the same panel; skips the search for it. */
  capHeight?: number;
  /** Worst accepted share of unexplained ink. */
  maxResidual: number;
}

export const DEFAULT_LETTER_ROW_OPTIONS: LetterRowOptions = { maxResidual: 0.25 };

interface PreparedCell {
  gene: GeneLetter;
  red: boolean;
  advance: number;
  cols: number;
  /** Summed-area table of coverage, (cols + 1) * (LETTER_ROWS + 1). */
  sums: Float32Array;
}

const CELLS: PreparedCell[] = LETTER_CELLS.map(({ gene, advance, cols, grid }) => {
  const sums = new Float32Array((cols + 1) * (LETTER_ROWS + 1));
  for (let y = 0; y < LETTER_ROWS; y++) {
    let line = 0;
    for (let x = 0; x < cols; x++) {
      line += Number(grid[y * cols + x]) / 9;
      sums[(y + 1) * (cols + 1) + x + 1] = sums[y * (cols + 1) + x + 1] + line;
    }
  }
  return { gene, red: gene === 'W' || gene === 'X', advance, cols, sums };
});

/** Coverage summed over [0,x) x [0,y), in grid units, interpolated between grid lines. */
function sumTo(cell: PreparedCell, x: number, y: number): number {
  const cx = Math.max(0, Math.min(cell.cols, x));
  const cy = Math.max(0, Math.min(LETTER_ROWS, y));
  const x0 = Math.min(cell.cols - 1, Math.floor(cx));
  const y0 = Math.min(LETTER_ROWS - 1, Math.floor(cy));
  const fx = cx - x0;
  const fy = cy - y0;
  const w = cell.cols + 1;
  const { sums } = cell;
  return (
    (sums[y0 * w + x0] * (1 - fx) + sums[y0 * w + x0 + 1] * fx) * (1 - fy) +
    (sums[(y0 + 1) * w + x0] * (1 - fx) + sums[(y0 + 1) * w + x0 + 1] * fx) * fy
  );
}

interface RenderedCell {
  width: number;
  /** Ink coverage per pixel, width * rows. */
  coverage: Float32Array;
  energy: number;
}

/** One letter as the screen would show it: capitals `cap` tall, its cell starting (dx, dy) into the pixel grid. */
function renderCell(cell: PreparedCell, cap: number, dx: number, dy: number, rows: number): RenderedCell {
  const unit = LETTER_ROWS / cap;
  const width = Math.ceil(dx + cell.advance * cap);
  const coverage = new Float32Array(width * rows);
  let energy = 0;
  for (let y = 0; y < rows; y++) {
    const gy0 = (y - dy) * unit;
    const gy1 = (y + 1 - dy) * unit;
    if (gy1 <= 0 || gy0 >= LETTER_ROWS) continue;
    for (let x = 0; x < width; x++) {
      const gx0 = (x - dx) * unit;
      const gx1 = (x + 1 - dx) * unit;
      const ink =
        (sumTo(cell, gx1, gy1) - sumTo(cell, gx0, gy1) - sumTo(cell, gx1, gy0) + sumTo(cell, gx0, gy0)) / (unit * unit);
      coverage[y * width + x] = ink;
      energy += ink * ink;
    }
  }
  return { width, coverage, energy };
}

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

interface Patch {
  /** Image position of the patch's first pixel. */
  x: number;
  y: number;
  width: number;
  rows: number;
  /** How much of each pixel is red (green) ink, 0..1 and a little beyond. */
  red: Float32Array;
  green: Float32Array;
  /** Running sum along x of red minus green pixels: which colour a span is. */
  colour: Float32Array;
}

/**
 * Cuts out the row and turns its colours into ink coverage. The panel is translucent, so what
 * is behind it shifts the background; each column takes its own from just above and below.
 * Null when that background is bright or coloured, which the panel never is.
 */
function cutPatch(image: RasterImage, row: Box): Patch | null {
  const h = row.y1 - row.y0;
  const margin = Math.max(2, Math.round(h * 0.25));
  const x = Math.max(0, row.x0 - margin);
  const y = Math.max(0, row.y0 - 2);
  const width = Math.min(image.width, row.x1 + margin) - x;
  const rows = Math.min(image.height, row.y1 + 2) - y;
  const clear = Math.max(2, Math.round(h * 0.3));
  const above = row.y0 - clear;
  const below = row.y1 - 1 + clear;
  if (above < 1 || below + 1 >= image.height) return null;

  const { data } = image;
  const background = new Float32Array(width * 3);
  const mean = [0, 0, 0];
  for (let c = 0; c < width; c++) {
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      for (const line of [above - 1, above, below, below + 1]) sum += data[(line * image.width + x + c) * 4 + k];
      background[c * 3 + k] = sum / 4;
      mean[k] += sum / 4 / width;
    }
  }
  if (luma(mean[0], mean[1], mean[2]) > 135) return null;
  if (Math.max(...mean) - Math.min(...mean) > 30) return null;

  const project = (ink: readonly number[], kind: number): Float32Array => {
    const out = new Float32Array(width * rows);
    let peakSum = 0;
    let peakCount = 0;
    for (let c = 0; c < width; c++) {
      const from = Math.max(0, c - 2);
      const to = Math.min(width - 1, c + 2);
      const b = [0, 0, 0];
      for (let s = from; s <= to; s++) for (let k = 0; k < 3; k++) b[k] += background[s * 3 + k] / (to - from + 1);
      const v = [ink[0] - b[0], ink[1] - b[1], ink[2] - b[2]];
      const norm = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
      for (let r = 0; r < rows; r++) {
        const p = ((y + r) * image.width + x + c) * 4;
        const a = ((data[p] - b[0]) * v[0] + (data[p + 1] - b[1]) * v[1] + (data[p + 2] - b[2]) * v[2]) / norm;
        out[r * width + c] = a;
        if (a > 0.8 && inkClass(data[p], data[p + 1], data[p + 2]) === kind) {
          peakSum += a;
          peakCount++;
        }
      }
    }
    // Brighter or darker captures (gamma, dimmed UI) scale all ink alike.
    const peak = peakCount >= 6 ? Math.max(0.8, Math.min(1.4, peakSum / peakCount)) : 1;
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1.1, out[i] / peak));
    return out;
  };

  const colour = new Float32Array(width + 1);
  for (let c = 0; c < width; c++) {
    let sum = 0;
    for (let r = 0; r < rows; r++) {
      const p = ((y + r) * image.width + x + c) * 4;
      const kind = inkClass(data[p], data[p + 1], data[p + 2]);
      sum += kind === RED ? 1 : kind === GREEN ? -1 : 0;
    }
    colour[c + 1] = colour[c] + sum;
  }

  return { x, y, width, rows, red: project(RED_INK, RED), green: project(GREEN_INK, GREEN), colour };
}

interface Decoding {
  /** Letter indices into CELLS and each cell's start, in patch quarter pixels. */
  letters: number[];
  starts: number[];
  end: number;
  cost: number;
  energy: number;
}

interface PathNode {
  cost: number;
  letter: number;
  start: number;
  previous: PathNode | null;
}

/** Decodes one patch at one assumed capital height and position. */
class RowDecoder {
  private readonly rendered = new Map<number, RenderedCell>();
  private readonly costs = new Map<number, number>();

  constructor(
    private readonly patch: Patch,
    private readonly cap: number,
    private readonly top: number
  ) {}

  private cell(letter: number, phase: number): RenderedCell {
    const key = letter * STEPS + phase;
    let cell = this.rendered.get(key);
    if (!cell) {
      cell = renderCell(CELLS[letter], this.cap, phase / STEPS, this.top, this.patch.rows);
      this.rendered.set(key, cell);
    }
    return cell;
  }

  private energy(letter: number, start: number): number {
    return this.cell(letter, start - Math.floor(start / STEPS) * STEPS).energy;
  }

  private advance(letter: number): number {
    return Math.round(CELLS[letter].advance * this.cap * STEPS);
  }

  /** Squared difference between the pixels and `letter` starting at `start` quarter pixels. */
  private cost(letter: number, start: number): number {
    const key = letter * 100000 + start + 50000;
    const known = this.costs.get(key);
    if (known !== undefined) return known;
    const { patch } = this;
    const px = Math.floor(start / STEPS);
    const cell = this.cell(letter, start - px * STEPS);
    const { red, advance } = CELLS[letter];
    const ink = red ? patch.red : patch.green;
    const x0 = start / STEPS;
    const x1 = x0 + advance * this.cap;
    let cost = 0;
    for (let c = 0; c < cell.width; c++) {
      const x = px + c;
      // Cells meet mid-pixel: a shared column counts for each cell's share of it.
      const share = Math.min(x + 1, x1) - Math.max(x, x0);
      if (share <= 0) continue;
      for (let r = 0; r < patch.rows; r++) {
        const value = x >= 0 && x < patch.width ? ink[r * patch.width + x] : 0;
        const d = value - cell.coverage[r * cell.width + c];
        cost += d * d * share;
      }
    }
    // The colour names the group outright: a green W does not exist.
    const from = Math.max(0, Math.min(patch.width, Math.round(x0)));
    const to = Math.max(from, Math.min(patch.width, Math.round(x1)));
    const colour = patch.colour[to] - patch.colour[from];
    if (red ? colour <= 0 : colour >= 0) cost += cell.energy * 2;
    this.costs.set(key, cost);
    return cost;
  }

  /** Ink in a range of columns that no letter accounts for. */
  private strayInk(from: number, to: number): number {
    const { patch } = this;
    let sum = 0;
    for (let c = Math.max(0, from); c < Math.min(patch.width, to); c++) {
      for (let r = 0; r < patch.rows; r++) {
        const v = Math.max(patch.red[r * patch.width + c], patch.green[r * patch.width + c]);
        sum += v * v;
      }
    }
    return sum;
  }

  /** The six letters that best explain the row, the first starting within [from, to]. */
  decode(from: number, to: number): Decoding | null {
    // Letters may be snapped to whole pixels, and the capital height is an estimate.
    const slack = 3;
    const penalty = 0.02 * this.cap;
    let frontier = new Map<number, PathNode | null>();
    for (let x = from; x <= to; x++) frontier.set(x, null);

    for (let i = 0; i < GENES; i++) {
      const next = new Map<number, PathNode>();
      let best = Infinity;
      for (const [x, node] of frontier) {
        const base = node ? node.cost : this.strayInk(0, Math.floor(x / STEPS));
        for (let letter = 0; letter < CELLS.length; letter++) {
          const cost = base + this.cost(letter, x);
          if (cost < best) best = cost;
          const end = x + this.advance(letter);
          for (let s = -slack; s <= slack; s++) {
            const total = cost + Math.abs(s) * penalty;
            const known = next.get(end + s);
            if (!known || total < known.cost) next.set(end + s, { cost: total, letter, start: x, previous: node });
          }
        }
      }
      // Paths far worse than the best cannot recover; dropping them keeps this cheap.
      frontier = new Map();
      for (const [x, node] of next) if (node.cost <= best + this.cap * 2.5) frontier.set(x, node);
    }

    let winner: PathNode | null = null;
    let cost = Infinity;
    let end = 0;
    for (const [x, node] of frontier) {
      if (!node) continue;
      // Ink after the sixth letter means the line has more than six.
      const total = node.cost + this.strayInk(Math.ceil(x / STEPS), this.patch.width);
      if (total < cost) {
        winner = node;
        cost = total;
        end = x;
      }
    }
    if (!winner) return null;

    const letters: number[] = [];
    const starts: number[] = [];
    let energy = 0;
    for (let node: PathNode | null = winner; node; node = node.previous) {
      letters.unshift(node.letter);
      starts.unshift(node.start);
      energy += this.energy(node.letter, node.start);
    }
    return { letters, starts, end, cost, energy };
  }

  /** How much worse the best other letter of the same colour is, as a share of the letter's ink. */
  margin(letter: number, start: number): number {
    const centre = start + this.advance(letter) / 2;
    let other = Infinity;
    for (let candidate = 0; candidate < CELLS.length; candidate++) {
      if (candidate === letter || CELLS[candidate].red !== CELLS[letter].red) continue;
      const at = Math.round(centre - this.advance(candidate) / 2);
      for (let s = -3; s <= 3; s++) other = Math.min(other, this.cost(candidate, at + s));
    }
    return (other - this.cost(letter, start)) / Math.max(1e-6, this.energy(letter, start));
  }
}

/** Whether a white value on the line `lines` away ends where the genes end. */
function valueEndsAt(image: RasterImage, right: number, centre: number, cap: number, lines: number, tolerance = 0.35): boolean {
  const middle = centre + lines * LINE_PITCH * cap;
  const y0 = Math.round(middle - cap * 0.6);
  const y1 = Math.round(middle + cap * 0.6);
  const x0 = Math.max(0, Math.round(right - cap * 1.2));
  const x1 = Math.min(image.width, Math.round(right + cap * 1.2));
  if (y0 < 0 || y1 >= image.height || x1 - x0 < 4) return false;
  let last = -1;
  let bright = 0;
  for (let x = x0; x < x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const p = (y * image.width + x) * 4;
      const r = image.data[p];
      const g = image.data[p + 1];
      const b = image.data[p + 2];
      if (luma(r, g, b) < 150 || Math.max(r, g, b) - Math.min(r, g, b) > 50) continue;
      last = x + 1;
      bright++;
    }
  }
  const area = (x1 - x0) * (y1 - y0 + 1);
  return bright >= 2 && bright <= area * 0.6 && Math.abs(last - right) <= Math.max(2, cap * tolerance);
}

interface Attempt {
  decoding: Decoding;
  decoder: RowDecoder;
  cap: number;
  top: number;
  residual: number;
}

function readRow(image: RasterImage, row: Box, options: LetterRowOptions): LetterRowRead | null {
  const boxHeight = row.y1 - row.y0;
  // Cheapest test first: most coloured things on screen have no value lined up beside them.
  const beside = (lines: number) => valueEndsAt(image, row.x1, (row.y0 + row.y1) / 2, boxHeight, lines, 0.8);
  if (!beside(-1) && !beside(1)) return null;
  const patch = cutPatch(image, row);
  if (!patch) return null;
  const middle = row.y0 - patch.y + boxHeight / 2;
  const left = (row.x0 - patch.x) * STEPS;

  const found: { best: Attempt | null } = { best: null };
  const attempt = (cap: number, centre: number) => {
    if (cap < MIN_CAP - 0.5) return;
    const top = centre - cap / 2;
    const decoder = new RowDecoder(patch, cap, top);
    // The ink starts up to an eighth of a capital into the first cell (H's left bearing).
    const decoding = decoder.decode(left - Math.ceil((cap * 0.13 + 0.75) * STEPS), left + STEPS * 2);
    if (!decoding) return;
    const residual = decoding.cost / decoding.energy;
    if (!found.best || residual < found.best.residual) found.best = { decoding, decoder, cap, top, residual };
  };

  // Video compression smears colour a pixel or more past the letters, so the blobs only bound
  // the size from above. Search coarsely, then settle around the best explanation.
  const known = options.capHeight;
  if (known && known <= boxHeight + 1 && known >= boxHeight - 3.5) {
    for (const d of [-0.5, 0, 0.5]) attempt(known, middle + d);
  } else {
    for (const shrink of [0, 1, 2, 3]) for (const d of [-0.5, 0.5]) attempt(boxHeight - shrink, middle + d);
    if (found.best) {
      const { cap, top } = found.best;
      for (const dc of [-0.5, 0, 0.5]) for (const d of [-0.25, 0, 0.25]) attempt(cap + dc, top + cap / 2 + d);
    }
  }
  if (!found.best || found.best.residual > options.maxResidual) return null;
  const { decoding, decoder, cap, top, residual } = found.best;

  const right = patch.x + decoding.end / STEPS;
  const centre = patch.y + top + cap / 2;
  if (!valueEndsAt(image, right, centre, cap, -1) && !valueEndsAt(image, right, centre, cap, 1)) return null;

  const fit = 1 - residual / options.maxResidual;
  const slotConfidences = decoding.letters.map((letter, i) => {
    const separation = Math.max(0, Math.min(1, decoder.margin(letter, decoding.starts[i]) / 0.3));
    return Math.round(separation * (75 + 25 * fit));
  });
  return {
    genes: decoding.letters.map((letter) => CELLS[letter].gene).join(''),
    confidence: Math.round(slotConfidences.reduce((a, b) => a + b, 0) / GENES),
    slotConfidences,
    minSlotConfidence: Math.min(...slotConfidences),
    capHeight: cap,
    left: patch.x + decoding.starts[0] / STEPS,
    right,
    top: patch.y + top,
    bottom: patch.y + top + cap,
    residual
  };
}

/** The new engine's gene row anywhere in an image, or null. */
export function readLetterRow(image: RasterImage, overrides: Partial<LetterRowOptions> = {}): LetterRowRead | null {
  const options = { ...DEFAULT_LETTER_ROW_OPTIONS, ...overrides };
  let best: LetterRowRead | null = null;
  for (const row of findLetterRows(image)) {
    const read = readRow(image, row, options);
    if (read && (!best || read.residual < best.residual)) best = read;
  }
  return best;
}
