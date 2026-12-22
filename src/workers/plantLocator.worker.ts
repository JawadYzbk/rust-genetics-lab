/**
 * Searches whole frames for a gene row, off the main thread.
 *
 * A full search costs tens of milliseconds and only runs while nothing is being read, so the
 * scanner's own loop never waits for it. The frame arrives as an ImageBitmap: reading its
 * pixels back happens here too.
 */

import { LocatedPanels, locatePlantPanels } from '../services/scanner/panelLocator.ts';

export interface PlantLocatorRequest {
  bitmap: ImageBitmap;
}

export interface PlantLocatorResponse extends LocatedPanels {
  width: number;
  height: number;
}

let canvas: OffscreenCanvas | null = null;

self.onmessage = (event: MessageEvent<PlantLocatorRequest>) => {
  const { bitmap } = event.data;
  const { width, height } = bitmap;
  let found: LocatedPanels = { letters: null, badges: null };
  try {
    if (!canvas) canvas = new OffscreenCanvas(width, height);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0);
      found = locatePlantPanels({ data: ctx.getImageData(0, 0, width, height).data, width, height, scale: 1 });
    }
  } finally {
    bitmap.close();
    const response: PlantLocatorResponse = { ...found, width, height };
    (self as unknown as Worker).postMessage(response);
  }
};
