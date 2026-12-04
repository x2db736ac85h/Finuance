// A profile picture is prepared in the browser before it leaves the device (Phase 28): the middle
// square of the chosen image, scaled to at most AVATAR_SIDE px and saved as a JPEG, so the file's
// metadata (location, device, time) never reaches the server. The server checks and re-encodes it
// again.

import { t, tn } from '../i18n/core';

/** The side a profile picture is sent with, and the smallest the server takes. */
export const AVATAR_SIDE = 256;
export const AVATAR_MIN_SIDE = 32;
/** The largest file offered for a picture: anything a phone's camera makes. */
export const AVATAR_MAX_FILE = 15 * 1024 * 1024;
const QUALITY = 0.85;

/** The middle square of a w × h image, and the side it is drawn at. */
export function cropSquare(w: number, h: number): { sx: number; sy: number; side: number; out: number } {
  const side = Math.min(w, h);
  return {
    sx: Math.floor((w - side) / 2),
    sy: Math.floor((h - side) / 2),
    side,
    out: Math.min(AVATAR_SIDE, side),
  };
}

/** One or two capitals for someone without a picture. */
export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}

/** Crops and re-encodes a chosen image (any format the browser can show) to a square JPEG. */
export async function squareAvatar(file: Blob): Promise<Blob> {
  if (file.size > AVATAR_MAX_FILE) throw new Error(t('That file is larger than 15 MB. Choose a smaller picture.'));
  let bmp: ImageBitmap;
  try {
    // the EXIF orientation is applied when decoding, then dropped with the rest of the metadata
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(t('That file is not a picture this browser can read. Choose a JPEG or PNG.'));
  }
  const { sx, sy, side, out } = cropSquare(bmp.width, bmp.height);
  if (side < AVATAR_MIN_SIDE) {
    bmp.close();
    throw new Error(
      tn(
        AVATAR_MIN_SIDE,
        'That picture is too small. Choose one of at least {n} pixel a side.',
        'That picture is too small. Choose one of at least {n} pixels a side.',
      ),
    );
  }
  const canvas = document.createElement('canvas');
  canvas.width = out;
  canvas.height = out;
  const g = canvas.getContext('2d');
  if (!g) throw new Error(t('This browser cannot prepare pictures.'));
  g.drawImage(bmp, sx, sy, side, side, 0, 0, out, out);
  bmp.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error(t('This browser cannot prepare pictures.')));
      },
      'image/jpeg',
      QUALITY,
    );
  });
}
