import type { RasterImage } from './scannerTypes.ts';
import { LetterRowRead, readLetterRow } from './vision/letterRowReader.ts';

/**
 * Follows the new engine's gene row from frame to frame.
 *
 * The item panel hangs off the middle of the screen: at every resolution and UI scale the
 * genes end between 43 and 64 thousandths of the screen height right of centre (UI scale 0.7
 * to 1.0). So a narrow strip there finds the row in a couple of milliseconds, and once found
 * it stays put, so later frames look at the row alone. Where the strip does not hold -- a
 * windowed game, a second monitor in the capture -- the full-frame search supplies the place
 * through `aimAt`.
 */

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Grab = (area: Area) => RasterImage | null;

/** The strip around the middle, in thousandths of the frame height. */
const STRIP_LEFT = -40;
const STRIP_RIGHT = 95;

function clip(area: Area, width: number, height: number): Area {
  const x = Math.max(0, Math.floor(area.x));
  const y = Math.max(0, Math.floor(area.y));
  return {
    x,
    y,
    width: Math.min(width, Math.ceil(area.x + area.width)) - x,
    height: Math.min(height, Math.ceil(area.y + area.height)) - y
  };
}

export class LetterRowTracker {
  private last: LetterRowRead | null = null;
  private canvas: HTMLCanvasElement | null = null;

  /** Look here next, in frame pixels. */
  aimAt(row: LetterRowRead): void {
    this.last = row;
  }

  reset(): void {
    this.last = null;
    this.canvas = null;
  }

  read(frame: CanvasImageSource, width: number, height: number): LetterRowRead | null {
    return this.readWith((area) => this.grab(frame, area), width, height);
  }

  /** `read` over any source of pixels. */
  readWith(grab: Grab, width: number, height: number): LetterRowRead | null {
    const { last } = this;
    if (last) {
      // Room for the widest genes (6.3 letters) and the values above and below.
      const cap = last.capHeight;
      const middle = (last.top + last.bottom) / 2;
      const near = this.readArea(
        grab,
        clip({ x: last.right - cap * 7.5, y: middle - cap * 5.5, width: cap * 9.5, height: cap * 11 }, width, height),
        cap
      );
      if (near) return (this.last = near);
    }
    const unit = height / 1000;
    const found = this.readArea(
      grab,
      clip({ x: width / 2 + STRIP_LEFT * unit, y: 0, width: (STRIP_RIGHT - STRIP_LEFT) * unit, height }, width, height)
    );
    // Keep the old place when the panel is just closed: it reopens where it was.
    if (found) this.last = found;
    return found;
  }

  private readArea(grab: Grab, area: Area, capHeight?: number): LetterRowRead | null {
    if (area.width < 20 || area.height < 12) return null;
    const image = grab(area);
    const row = image && readLetterRow(image, { capHeight });
    if (!row) return null;
    return {
      ...row,
      left: row.left + area.x,
      right: row.right + area.x,
      top: row.top + area.y,
      bottom: row.bottom + area.y
    };
  }

  private grab(frame: CanvasImageSource, area: Area): RasterImage | null {
    this.canvas ??= document.createElement('canvas');
    const { canvas } = this;
    if (canvas.width !== area.width || canvas.height !== area.height) {
      canvas.width = area.width;
      canvas.height = area.height;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(frame, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
    return { data: ctx.getImageData(0, 0, area.width, area.height).data, width: area.width, height: area.height };
  }
}
