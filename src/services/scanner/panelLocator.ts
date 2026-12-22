import type { ScannerRegion } from '../storageService.ts';
import { AutoCalibrator } from './AutoCalibrator.ts';
import { DesktopTemplateRecognizer } from './DesktopTemplateRecognizer.ts';
import type { AnalysisFrame } from './vision/rasterOps.ts';
import { LetterRowRead, readLetterRow } from './vision/letterRowReader.ts';

/**
 * Finds a gene row anywhere on screen, so the scanner works before anything is calibrated and
 * keeps working when the resolution, the UI scale or the game's engine changes.
 *
 * Covers both looks of the game: the new engine's plain letters, and the badges the planter
 * box and the old inventory tooltip use. Runs in a worker (plantLocator.worker.ts).
 */

export interface LocatedPanels {
  /** The new engine's gene row, in frame pixels. */
  letters: LetterRowRead | null;
  /** A row of badges, as a region like the ones calibration saves. */
  badges: { regionIndex: number; region: ScannerRegion; genes: string } | null;
}

/** Where a region is in a frame of the given size, in whole pixels. */
export function regionPixels(region: ScannerRegion, frameWidth: number, frameHeight: number) {
  const w = Math.round(frameWidth * region.WIDTH);
  const geneW = Math.round(w * region.GENE_WIDTH_TO_WIDTH_RATIO);
  return {
    x: Math.round(frameWidth * region.TOP_LEFT_X),
    y: Math.round(frameHeight * region.TOP_LEFT_Y),
    w,
    h: Math.ceil(frameHeight * region.WIDTH * region.HEIGHT_TO_WIDTH_RATIO),
    geneW,
    gapW: Math.max(0, (w - geneW * 6) / 5)
  };
}

/**
 * Lowest slot confidence for believing a found row. Six badges seen where they should be are
 * most of the proof already, so one soft letter among them is fine; a row with slots filled in
 * by guesswork has to be clear. Either way this only proposes where to look: reading and
 * confirming the row is still the scanner's job, by its own rules.
 */
const MIN_SLOT_CONFIDENCE = { detected: 45, fitted: 65 };

/** The genes at a found region, only when all six badges hold a clear letter. */
function readClearRow(frame: AnalysisFrame, region: ScannerRegion): string | null {
  const { x, y, w, h, geneW, gapW } = regionPixels(region, frame.width, frame.height);
  if (w < 12 || h < 4 || x + w > frame.width || y + h > frame.height) return null;
  const roi = new Uint8ClampedArray(w * h * 4);
  for (let line = 0; line < h; line++) {
    const start = ((y + line) * frame.width + x) * 4;
    roi.set(frame.data.subarray(start, start + w * 4), line * w * 4);
  }
  const read = DesktopTemplateRecognizer.recognizeFromRoi(roi, w, h, geneW, gapW);
  if (!read || !read.success || read.layoutSource === 'calibration') return null;
  return read.minSlotConfidence >= MIN_SLOT_CONFIDENCE[read.layoutSource] ? read.geneString : null;
}

export function locatePlantPanels(frame: AnalysisFrame): LocatedPanels {
  const letters = readLetterRow(frame);
  if (letters) return { letters, badges: null };
  for (const { regionIndex, region } of AutoCalibrator.findRegions(frame)) {
    const genes = readClearRow(frame, region);
    if (genes) return { letters: null, badges: { regionIndex, region, genes } };
  }
  return { letters: null, badges: null };
}

/** The new engine's row as a region, so previews can show it like a calibrated one. */
export function letterRowRegion(row: LetterRowRead, frameWidth: number, frameHeight: number): ScannerRegion {
  const width = (row.right - row.left) / frameWidth;
  return {
    TOP_LEFT_X: row.left / frameWidth,
    TOP_LEFT_Y: row.top / frameHeight,
    WIDTH: width,
    HEIGHT_TO_WIDTH_RATIO: row.capHeight / frameHeight / width,
    GENE_WIDTH_TO_WIDTH_RATIO: 1 / 6
  };
}
