import { describe, expect, it } from 'vitest';
import type { RasterImage } from '../services/scanner/scannerTypes.ts';
import { LETTER_CELLS, LETTER_ROWS } from '../services/scanner/vision/geneLetterData.ts';
import { readLetterRow } from '../services/scanner/vision/letterRowReader.ts';
import { LetterRowTracker } from '../services/scanner/LetterRowTracker.ts';
import { letterRowGeometry, searchPlantTitle } from '../services/scanner/plantNameReader.ts';
import { locatePlantPanels } from '../services/scanner/panelLocator.ts';
import { readLivestockPanel } from '../services/livestock/livestockPanelReader.ts';

async function loadFixture(name: string, width: number, height: number): Promise<RasterImage> {
  const fsName = 'node:fs';
  const zlibName = 'node:zlib';
  const { readFileSync } = await import(fsName);
  const { gunzipSync } = await import(zlibName);
  const raw: Uint8Array = gunzipSync(readFileSync(new URL(`./fixtures/${name}.rgba.gz`, import.meta.url)));
  return { data: new Uint8ClampedArray(raw), width, height };
}

function blankFrame(width: number, height: number, color = [58, 54, 50]): RasterImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([color[0], color[1], color[2], 255], i * 4);
  return { data, width, height };
}

function paste(target: RasterImage, source: RasterImage, x: number, y: number): void {
  for (let line = 0; line < source.height; line++) {
    const row = source.data.subarray(line * source.width * 4, (line + 1) * source.width * 4);
    target.data.set(row, ((y + line) * target.width + x) * 4);
  }
}

function crop(image: RasterImage, area: { x: number; y: number; width: number; height: number }): RasterImage {
  const out = blankFrame(area.width, area.height);
  for (let y = 0; y < area.height; y++) {
    const start = ((area.y + y) * image.width + area.x) * 4;
    out.data.set(image.data.subarray(start, start + area.width * 4), y * area.width * 4);
  }
  return out;
}

// The new engine's item panel around the GENETICS value, at every UI scale from 0.7 to 1.0 on
// 1080p and 1440p screens. `at` is where the crop sat in its full frame.
const CAPTURES = [
  { name: 'letters-1080p-ui07', size: [98, 90], at: [928, 501], frame: [1921, 1084] },
  { name: 'letters-1080p-ui08', size: [116, 105], at: [920, 418], frame: [1920, 1083] },
  { name: 'letters-1080p-ui09', size: [127, 115], at: [918, 336], frame: [1920, 1081] },
  { name: 'letters-1080p-ui10', size: [144, 130], at: [910, 250], frame: [1917, 1080] },
  { name: 'letters-1440p-ui07', size: [132, 120], at: [1234, 666], frame: [2559, 1439] },
  { name: 'letters-1440p-ui08', size: [148, 135], at: [1230, 557], frame: [2559, 1439] },
  { name: 'letters-1440p-ui09', size: [171, 155], at: [1220, 446], frame: [2559, 1439] },
  { name: 'letters-1440p-ui10', size: [187, 170], at: [1216, 336], frame: [2559, 1439] }
] as const;

describe('new-engine gene row on captures', () => {
  for (const { name, size, at, frame } of CAPTURES) {
    it(`reads WHWXXX from ${name}`, async () => {
      const read = readLetterRow(await loadFixture(name, size[0], size[1]));
      expect(read?.genes).toBe('WHWXXX');
      expect(read!.minSlotConfidence).toBeGreaterThanOrEqual(90);
    });

    it(`finds ${name} in its full frame without calibration`, async () => {
      const screen = blankFrame(frame[0], frame[1]);
      paste(screen, await loadFixture(name, size[0], size[1]), at[0], at[1]);
      const tracker = new LetterRowTracker();
      const areas: number[] = [];
      const grab = (area: { x: number; y: number; width: number; height: number }) => {
        areas.push(area.width * area.height);
        return crop(screen, area);
      };
      expect(tracker.readWith(grab, screen.width, screen.height)?.genes).toBe('WHWXXX');
      expect(tracker.readWith(grab, screen.width, screen.height)?.genes).toBe('WHWXXX');
      // The second look goes straight to the row.
      expect(areas).toHaveLength(2);
      expect(areas[1]).toBeLessThan(areas[0] / 2);
    });
  }

  for (const [name, width, height] of [
    ['letters-panel-1080p-ui07', 281, 194],
    ['letters-panel-1440p-ui08', 422, 291]
  ] as const) {
    it(`reads the plant above the genes in ${name}`, async () => {
      const image = await loadFixture(name, width, height);
      const row = readLetterRow(image);
      expect(searchPlantTitle(image, letterRowGeometry(row!), 'inventory-letters').read.plant).toBe('hemp');
    });
  }

  it('ignores the gene label drawn over an item icon', async () => {
    expect(readLetterRow(await loadFixture('letters-slot-label', 123, 130))).toBeNull();
  });
});

const INK = { G: [157, 207, 69], H: [157, 207, 69], Y: [157, 207, 69], W: [212, 90, 71], X: [212, 90, 71] };

interface RenderOptions {
  /** Capital height in pixels. */
  cap: number;
  /** Fraction of a pixel the text starts off the grid. */
  shift?: number;
  /** Draw the white value on the next line. */
  value?: boolean;
  background?: number[];
}

/** A GENETICS line drawn from the font's own letter shapes, antialiased like the game's. */
function renderRow(genes: string, { cap, shift = 0, value = true, background = [64, 62, 58] }: RenderOptions): RasterImage {
  const width = Math.ceil(cap * 11);
  const height = Math.ceil(cap * 8);
  const image = blankFrame(width, height, background);
  const top = cap * 3 + shift;
  const samples = 4;
  const cells = [...genes].map((gene) => LETTER_CELLS.find((cell) => cell.gene === gene)!);
  let left = cap * 9 + shift - cells.reduce((sum, cell) => sum + cell.advance * cap, 0);
  for (const cell of cells) {
    for (let y = Math.floor(top); y < top + cap; y++) {
      for (let x = Math.floor(left); x < left + cell.advance * cap; x++) {
        let ink = 0;
        for (let sy = 0; sy < samples; sy++) {
          for (let sx = 0; sx < samples; sx++) {
            const gx = Math.floor(((x + (sx + 0.5) / samples - left) / cap) * LETTER_ROWS);
            const gy = Math.floor(((y + (sy + 0.5) / samples - top) / cap) * LETTER_ROWS);
            if (gx < 0 || gy < 0 || gx >= cell.cols || gy >= LETTER_ROWS) continue;
            ink += Number(cell.grid[gy * cell.cols + gx]) / 9 / (samples * samples);
          }
        }
        for (let k = 0; k < 3; k++) {
          const p = (y * width + x) * 4 + k;
          image.data[p] += (INK[cell.gene][k] - background[k]) * ink;
        }
      }
    }
    left += cell.advance * cap;
  }
  if (value) {
    const x1 = Math.round(cap * 9 + shift);
    for (let y = Math.round(top + cap * 2.18); y < top + cap * 3.18; y++) {
      for (let x = x1 - Math.max(2, Math.round(cap * 0.2)); x < x1; x++) image.data.set([240, 232, 224, 255], (y * width + x) * 4);
    }
  }
  return image;
}

describe('new-engine gene row, every letter', () => {
  const rows = ['GGGGGG', 'YYYYYY', 'HHHHHH', 'WWWWWW', 'XXXXXX', 'GHYWXG', 'YGHXWY', 'HYGGXW', 'WGXYWH', 'GGGYYY', 'GYGYHH', 'XWXWXW'];
  for (const cap of [6, 7.5, 9, 10.5, 13, 17, 25]) {
    it(`tells all five letters apart at ${cap} px capitals`, () => {
      for (const [i, genes] of rows.entries()) {
        expect(readLetterRow(renderRow(genes, { cap, shift: (i % 4) / 4 }))?.genes).toBe(genes);
      }
    });
  }

  it('wants exactly six letters', () => {
    expect(readLetterRow(renderRow('GGYYH', { cap: 13 }))).toBeNull();
    expect(readLetterRow(renderRow('GGYYHHX', { cap: 13 }))).toBeNull();
  });

  it('wants the panel around the row, not just coloured letters', () => {
    expect(readLetterRow(renderRow('GGYYHH', { cap: 13 }))).not.toBeNull();
    expect(readLetterRow(renderRow('GGYYHH', { cap: 13, value: false }))).toBeNull();
    expect(readLetterRow(renderRow('GGYYHH', { cap: 13, background: [35, 95, 140] }))).toBeNull();
    expect(readLetterRow(renderRow('GGYYHH', { cap: 13, background: [170, 168, 165] }))).toBeNull();
  });
});

describe('locatePlantPanels', () => {
  it('finds a new-engine panel anywhere, as in a windowed game', async () => {
    const screen = blankFrame(1920, 1080, [90, 110, 60]);
    paste(screen, await loadFixture('letters-1080p-ui09', 127, 115), 300, 700);
    const found = locatePlantPanels({ ...screen, scale: 1 });
    expect(found.letters?.genes).toBe('WHWXXX');
    expect(found.badges).toBeNull();
  });

  for (const { name, width, height, x, y, region, genes } of [
    { name: 'badges-planter-yellow-berry-ui07-terrain', width: 380, height: 190, x: 1200, y: 640, region: 1, genes: 'XYHYWX' },
    { name: 'badges-planter-ui07-terrain', width: 400, height: 190, x: 1100, y: 300, region: 1, genes: 'WGHXWW' },
    { name: 'plant-inventory-blue-berry', width: 640, height: 240, x: 200, y: 400, region: 0, genes: 'YGGYYG' }
  ]) {
    it(`finds the badges of ${name} away from any saved region`, async () => {
      const screen = blankFrame(1920, 1080, [149, 112, 84]);
      paste(screen, await loadFixture(name, width, height), x, y);
      const found = locatePlantPanels({ ...screen, scale: 1 });
      expect(found.letters).toBeNull();
      expect(found.badges?.genes).toBe(genes);
      expect(found.badges?.regionIndex).toBe(region);
    });
  }

  it('finds a 1440p planter panel in a capture shrunk to 1080p', async () => {
    const screen = blankFrame(2560, 1440, [149, 112, 84]);
    paste(screen, await loadFixture('badges-planter-yellow-berry-ui07-terrain', 380, 190), 1500, 860);
    const shrunk = blankFrame(1920, 1080);
    for (let y = 0; y < 1080; y++) {
      for (let x = 0; x < 1920; x++) {
        // Bilinear, as the browser scales a capture.
        const sx = (x + 0.5) * (4 / 3) - 0.5;
        const sy = (y + 0.5) * (4 / 3) - 0.5;
        const x0 = Math.max(0, Math.floor(sx));
        const y0 = Math.max(0, Math.floor(sy));
        const fx = Math.max(0, sx - x0);
        const fy = Math.max(0, sy - y0);
        const at = (px: number, py: number, k: number) =>
          screen.data[(Math.min(1439, py) * 2560 + Math.min(2559, px)) * 4 + k];
        for (let k = 0; k < 3; k++) {
          shrunk.data[(y * 1920 + x) * 4 + k] =
            (at(x0, y0, k) * (1 - fx) + at(x0 + 1, y0, k) * fx) * (1 - fy) +
            (at(x0, y0 + 1, k) * (1 - fx) + at(x0 + 1, y0 + 1, k) * fx) * fy;
        }
      }
    }
    expect(locatePlantPanels({ ...shrunk, scale: 1 }).badges?.genes).toBe('XYHYWX');
  });

  it('never takes a well-bred animal for a clone', async () => {
    // With every gene Good or Bad, an animal's badges are all plant green and red. Repaint a
    // real panel's grey ones that way.
    const panel = await loadFixture('livestock-winifred-ui07', 345, 68);
    const { badges } = readLivestockPanel(panel)!.top;
    const radius = (badges[1].cx - badges[0].cx) * 0.36;
    for (const paint of [() => [138, 174, 72], (i: number) => (i % 2 ? [138, 174, 72] : [170, 71, 46])]) {
      const painted: RasterImage = { ...panel, data: new Uint8ClampedArray(panel.data) };
      badges.forEach((badge, i) => {
        for (let y = Math.floor(badge.cy - radius); y <= badge.cy + radius; y++) {
          for (let x = Math.floor(badge.cx - radius); x <= badge.cx + radius; x++) {
            if ((x - badge.cx) ** 2 + (y - badge.cy) ** 2 > radius ** 2) continue;
            const p = (y * panel.width + x) * 4;
            const light = 0.299 * panel.data[p] + 0.587 * panel.data[p + 1] + 0.114 * panel.data[p + 2];
            const letter = Math.max(0, Math.min(1, (light - 140) / 90));
            for (let k = 0; k < 3; k++) painted.data[p + k] = paint(i)[k] * (1 - letter) + 240 * letter;
          }
        }
      });
      const screen = blankFrame(1920, 1080, [60, 80, 45]);
      paste(screen, painted, 900, 300);
      expect(locatePlantPanels({ ...screen, scale: 1 })).toEqual({ letters: null, badges: null });
    }
  });

  it('finds nothing on a screen without genes', () => {
    expect(locatePlantPanels({ ...blankFrame(1920, 1080, [149, 112, 84]), scale: 1 })).toEqual({ letters: null, badges: null });
  });
});
