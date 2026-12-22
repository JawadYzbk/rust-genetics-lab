import type { PlantLocatorRequest, PlantLocatorResponse } from '../../workers/plantLocator.worker.ts';

/** Frames are searched at most this wide, the size the scanner asks the capture for. */
const MAX_WIDTH = 1920;
const INTERVAL_MS = 500;

/**
 * Hands frames to the locator worker, one at a time and at most twice a second. Where the
 * browser lacks what it needs, it does nothing and calibration works as it always has.
 */
export class PanelLocatorClient {
  private worker: Worker | null = null;
  private busy = false;
  private lastSentAt = 0;
  private broken = typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined';

  constructor(private readonly onFound: (found: PlantLocatorResponse) => void) {}

  search(frame: CanvasImageSource, width: number, height: number, now: number): void {
    if (this.broken || this.busy || now - this.lastSentAt < INTERVAL_MS) return;
    const worker = this.ensureWorker();
    if (!worker) return;
    this.busy = true;
    this.lastSentAt = now;
    const scale = Math.min(1, MAX_WIDTH / width);
    createImageBitmap(frame as ImageBitmapSource, {
      resizeWidth: Math.max(1, Math.round(width * scale)),
      resizeHeight: Math.max(1, Math.round(height * scale))
    }).then(
      (bitmap) => {
        if (this.worker !== worker) {
          bitmap.close();
          return;
        }
        const request: PlantLocatorRequest = { bitmap };
        worker.postMessage(request, [bitmap]);
      },
      () => {
        // The frame was replaced before it could be copied; the next one will do.
        this.busy = false;
      }
    );
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.busy = false;
    this.lastSentAt = 0;
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(new URL('../../workers/plantLocator.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<PlantLocatorResponse>) => {
        this.busy = false;
        this.onFound(event.data);
      };
      worker.onerror = (event) => {
        console.warn('[Scanner] Panel locator stopped', event.message);
        this.broken = true;
        this.stop();
      };
      this.worker = worker;
    } catch {
      this.broken = true;
    }
    return this.worker;
  }
}
