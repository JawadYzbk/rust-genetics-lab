import type { RasterImage } from '../scannerTypes.ts';

/** Finds lines of red and green letters: where the new engine's gene row could be. */

/** Smallest capital, in pixels, whose letters still differ from each other. */
export const MIN_CAP = 5;
const MAX_CAP = 48;

const NONE = 0;
export const RED = 1;
export const GREEN = 2;

/** Whether a pixel is gene-red or gene-green ink, blended edges included. */
export function inkClass(r: number, g: number, b: number): number {
  if (r - g >= 38 && r - b >= 38) return RED;
  if (g - b >= 42 && g - r >= 10) return GREEN;
  return NONE;
}

/** Pixel bounds; x1 and y1 are exclusive. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Connected blobs of gene-coloured pixels, small enough to be letters. */
function findBlobs(image: RasterImage): Box[] {
  const { data, width, height } = image;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    // Most of a frame is grey; reject it on one comparison.
    if (r - g < 38 && g - r < 10) continue;
    mask[i] = inkClass(r, g, data[p + 2]);
  }

  const blobs: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    mask[start] = NONE;
    stack.push(start);
    let x0 = width;
    let x1 = 0;
    let y0 = height;
    let y1 = 0;
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const n = ny * width + nx;
          if (!mask[n]) continue;
          mask[n] = NONE;
          stack.push(n);
        }
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (h < MIN_CAP - 1 || h > MAX_CAP + 4 || w > h * 7.5 || w < h * 0.2) continue;
    blobs.push({ x0, y0, x1: x1 + 1, y1: y1 + 1 });
  }
  return blobs;
}

/** Chains blobs that sit side by side on one line and together are as long as six letters. */
function chainRows(blobs: Box[]): Box[] {
  const sorted = blobs.slice().sort((a, b) => a.x0 - b.x0);
  const used = new Uint8Array(sorted.length);
  const rows: Box[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const row = { ...sorted[i] };
    for (let j = i + 1; j < sorted.length; j++) {
      const next = sorted[j];
      const h = row.y1 - row.y0;
      if (next.x0 - row.x1 > h * 0.45 + 1) break;
      if (used[j]) continue;
      const tolerance = Math.max(1.5, h * 0.2);
      if (Math.abs(next.y0 - row.y0) > tolerance || Math.abs(next.y1 - row.y1) > tolerance) continue;
      used[j] = 1;
      row.x1 = Math.max(row.x1, next.x1);
      row.y0 = Math.min(row.y0, next.y0);
      row.y1 = Math.max(row.y1, next.y1);
    }
    const ratio = (row.x1 - row.x0) / (row.y1 - row.y0);
    // YYYYYY is 4.6 capitals long and WWWWWW 6.3; a pixel of blur either way at small sizes.
    if (ratio >= 3.6 && ratio <= 7.4) rows.push(row);
  }
  return rows;
}

export function findLetterRows(image: RasterImage): Box[] {
  return chainRows(findBlobs(image));
}
