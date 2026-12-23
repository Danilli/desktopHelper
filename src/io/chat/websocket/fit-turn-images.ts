/** Shrinks a turn's images to the byte budget the backend stated for the frame. */

import { encodeJpeg } from "../../image/jpeg-encode";

/** Two quotes and a comma around each entry in the JSON frame. */
const JSON_OVERHEAD_BYTES = 3;
/** Re-encode passes per image before it is left as it was. */
const MAX_PASSES = 4;

/** The serialized images array size the budget must hold. */
export function imagesBytes(images: string[]): number {
  return images.reduce((sum, image) => sum + image.length, 0) + images.length * JSON_OVERHEAD_BYTES;
}

/**
 * True when the images, as serialized into the frame's `images` field, fit the stated room.
 * An empty list trivially fits; a non-empty list over the room means the turn goes without
 * images (`omitted:too_large`, GR-P0-5 R5/AC-ARCH-55).
 */
export function turnImagesFit(images: string[], room: number): boolean {
  return images.length === 0 || imagesBytes(images) <= room;
}

export async function fitTurnImages(images: string[], budgetBytes: number): Promise<string[]> {
  const total = imagesBytes(images);
  if (total <= budgetBytes) return images;
  // A data URL is ASCII, so its byte size is its length.
  const share = Math.floor(budgetBytes / images.length) - JSON_OVERHEAD_BYTES;
  // The text alone fills the frame, so no image size fits.
  if (share <= 0) return images;
  return Promise.all(images.map((image) => (image.length > share ? fitOne(image, share) : image)));
}

async function fitOne(image: string, share: number): Promise<string> {
  let current = image;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = await reencode(current, share);
    if (next === null) return image;
    current = next;
    if (current.length <= share) return current;
  }
  return image;
}

async function reencode(image: string, share: number): Promise<string | null> {
  try {
    const comma = image.indexOf(",");
    const raw = atob(image.slice(comma + 1));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes]));
    // Area, hence each edge, shrinks by the square root of the byte overage.
    const scale = Math.sqrt(share / image.length) * 0.9;
    return encodeJpeg(
      bitmap,
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
  } catch {
    return null;
  }
}
