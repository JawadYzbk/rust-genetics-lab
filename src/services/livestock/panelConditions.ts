import { RasterImage } from '../scanner/scannerTypes.ts';
import type { LivestockPanelRead } from './livestockPanelReader.ts';
import { enclosedHoles } from './markerDigit.ts';
import { NameRead, readAgeSeconds, readName, readPercent, textGlyphs } from './panelText.ts';

/**
 * Everything on the animal panel besides the genes: name, sex, AGE, POTENTIAL and
 * CONDITIONS > OVERALL.
 *
 * The panel is laid out on a fixed grid that scales with the UI, so once the gene badges are
 * found, everything else sits at a known offset from the first badge, in units of the badge
 * pitch. The current panel (five badges) and the one before November 2026 (six badges) are
 * laid out differently.
 */

interface PanelLayout {
  /** Row centres below the badge row. */
  age: number;
  potential: number | null;
  overall: number;
  valueStart: number;
  valueEnd: number;
  /** Header row centre, above the badge row. */
  header: number;
  /** The same when no ownership banner sits between header and genes. */
  headerWithoutBanner: number;
  banner: number | null;
  nameStart: number;
  nameEnd: number;
  /** The male or female symbol at the right of the header. */
  sexStart: number | null;
  sexEnd: number;
  portrait: { dx: number; size: number };
}

const CURRENT_LAYOUT: PanelLayout = {
  age: 2.28,
  potential: 4.15,
  overall: 11.15,
  valueStart: 0.17,
  valueEnd: 3.4,
  header: -2.89,
  headerWithoutBanner: -1.83,
  banner: -1.47,
  nameStart: -3.75,
  nameEnd: 3.5,
  sexStart: 3.6,
  sexEnd: 4.45,
  portrait: { dx: -4.85, size: 1.38 }
};

const OLD_LAYOUT: PanelLayout = {
  age: 2.07,
  potential: null,
  overall: 7.2,
  valueStart: 1.0,
  valueEnd: 4.6,
  header: -1.86,
  headerWithoutBanner: -1.86,
  banner: null,
  nameStart: -3.0,
  nameEnd: 5.3,
  sexStart: null,
  sexEnd: 0,
  portrait: { dx: -4.12, size: 1.38 }
};

const VALUE_HALF_HEIGHT = 0.3;
const NAME_HALF_HEIGHT = 0.34;

export interface PanelConditions {
  /** Age as shown, in seconds; null when it could not be read. */
  ageSeconds: number | null;
  /** CONDITIONS > OVERALL, 0..1; null when it could not be read. */
  overall: number | null;
  /** POTENTIAL, 0..1; null when it could not be read or the panel has none. */
  potential: number | null;
}

function layoutOf(read: LivestockPanelRead): PanelLayout {
  return read.top.badges.length === 5 ? CURRENT_LAYOUT : OLD_LAYOUT;
}

/** The ownership banner is a flat strip of strong colour; the panel around it is neutral. */
function hasBanner(image: RasterImage, read: LivestockPanelRead, offset: number): boolean {
  const { pitch, cy, badges } = read.top;
  const y = Math.round(cy + offset * pitch);
  if (y < 0 || y >= image.height) return false;
  let coloured = 0;
  let total = 0;
  for (let dx = -1; dx <= 4; dx += 0.1) {
    const x = Math.round(badges[0].cx + dx * pitch);
    if (x < 0 || x >= image.width) continue;
    const p = (y * image.width + x) * 4;
    const [r, g, b] = [image.data[p], image.data[p + 1], image.data[p + 2]];
    total++;
    if (Math.max(r, g, b) - Math.min(r, g, b) >= 30) coloured++;
  }
  return total > 0 && coloured / total > 0.6;
}

/** Centre of the panel's header row, and where its portrait sits. */
export function panelHeader(image: RasterImage, read: LivestockPanelRead) {
  const layout = layoutOf(read);
  const { pitch, cy, badges } = read.top;
  const offset =
    layout.banner === null || hasBanner(image, read, layout.banner) ? layout.header : layout.headerWithoutBanner;
  return {
    cy: cy + offset * pitch,
    portrait: { cx: badges[0].cx + layout.portrait.dx * pitch, size: layout.portrait.size }
  };
}

function headerBox(image: RasterImage, read: LivestockPanelRead, start: number, end: number) {
  const { pitch, badges } = read.top;
  const { cy } = panelHeader(image, read);
  return {
    x0: badges[0].cx + start * pitch,
    x1: badges[0].cx + end * pitch,
    y0: cy - NAME_HALF_HEIGHT * pitch,
    y1: cy + NAME_HALF_HEIGHT * pitch
  };
}

/** The animal's name in the panel header, right of its portrait. */
export function readPanelName(image: RasterImage, read: LivestockPanelRead): NameRead | null {
  if (read.bottom) return null;
  const { nameStart, nameEnd } = layoutOf(read);
  const box = headerBox(image, read, nameStart, nameEnd);
  if (box.y0 < 0 || box.x0 < 0) return null;
  return readName(textGlyphs(image, box));
}

/**
 * The sex symbol at the end of the header. Both are a ring with something attached: the
 * female one has its cross below the ring, the male one its arrow above, so where the ring's
 * hole sits tells them apart at any size it survives.
 */
export function readPanelSex(image: RasterImage, read: LivestockPanelRead): 'male' | 'female' | null {
  const { sexStart, sexEnd } = layoutOf(read);
  if (sexStart === null) return null;
  const box = headerBox(image, read, sexStart, sexEnd);
  if (box.y0 < 0 || box.x1 > image.width) return null;
  const glyphs = textGlyphs(image, box);
  if (glyphs.length !== 1) return null;
  const [glyph] = glyphs;
  const holes = enclosedHoles(glyph).filter((h) => h.size >= 2);
  if (holes.length !== 1) return null;
  const place = holes[0].cy / (glyph.height - 1);
  if (place < 0.45) return 'female';
  return place > 0.52 ? 'male' : null;
}

function valueBox(read: LivestockPanelRead, layout: PanelLayout, rowOffset: number) {
  const pitch = read.top.pitch;
  const x1 = read.top.badges[0].cx;
  const cy = read.top.cy + rowOffset * pitch;
  return {
    x0: x1 + layout.valueStart * pitch,
    x1: x1 + layout.valueEnd * pitch,
    y0: cy - VALUE_HALF_HEIGHT * pitch,
    y1: cy + VALUE_HALF_HEIGHT * pitch
  };
}

export function readPanelConditions(image: RasterImage, read: LivestockPanelRead): PanelConditions {
  // The two-row panel of early September had none of these rows.
  if (read.bottom) return { ageSeconds: null, overall: null, potential: null };
  const layout = layoutOf(read);
  const glyphsAt = (offset: number | null) => {
    if (offset === null) return null;
    const box = valueBox(read, layout, offset);
    return box.y1 <= image.height ? textGlyphs(image, box) : null;
  };
  const age = glyphsAt(layout.age);
  const overall = glyphsAt(layout.overall);
  const potential = glyphsAt(layout.potential);
  return {
    ageSeconds: age && readAgeSeconds(age),
    overall: overall && readPercent(overall),
    potential: potential && readPercent(potential)
  };
}
