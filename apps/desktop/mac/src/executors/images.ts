// Image → one MCP image block: long edge ≤ 1568 px, JPEG q85, or PNG
// when the image has transparency, ≤ 5 MiB. The decode/resize/encode is behind
// ImageCodec (Electron nativeImage in the app, a fake in tests); the sizing
// logic here is pure.

export const IMAGE_MAX_EDGE = 1568;
export const IMAGE_JPEG_QUALITY = 85;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"]);

export interface DecodedImage {
  width: number;
  height: number;
  /** True when any pixel is not fully opaque. */
  hasAlpha(): boolean;
  resize(width: number, height: number): DecodedImage;
  toJPEG(quality: number): Buffer;
  toPNG(): Buffer;
}

export interface ImageCodec {
  /** null when the format can't be decoded. */
  decode(file: string): Promise<DecodedImage | null>;
}

/** Scales (w, h) so the long edge is ≤ max, keeping the aspect ratio. Never upscales. */
export function fitLongEdge(width: number, height: number, max: number = IMAGE_MAX_EDGE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max || long === 0) return { width, height };
  const s = max / long;
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
}

export interface EncodedImage {
  data: Buffer;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

/**
 * Downscale + re-encode. If the result is over the byte cap: JPEG drops
 * quality (85 → 70 → 55) then shrinks by 3/4 steps; PNG shrinks.
 */
export function encodeForAgent(img: DecodedImage, maxBytes: number = IMAGE_MAX_BYTES, maxEdge: number = IMAGE_MAX_EDGE): EncodedImage {
  let size = fitLongEdge(img.width, img.height, maxEdge);
  let cur = size.width === img.width && size.height === img.height ? img : img.resize(size.width, size.height);
  const png = cur.hasAlpha();
  let quality = IMAGE_JPEG_QUALITY;
  for (let i = 0; i < 12; i++) {
    const data = png ? cur.toPNG() : cur.toJPEG(quality);
    if (data.length <= maxBytes) return { data, mimeType: png ? "image/png" : "image/jpeg", width: size.width, height: size.height };
    if (!png && quality > 55) {
      quality -= 15;
      continue;
    }
    size = { width: Math.max(1, Math.round(size.width * 0.75)), height: Math.max(1, Math.round(size.height * 0.75)) };
    cur = img.resize(size.width, size.height);
  }
  throw new Error("couldn't get the image under the size limit");
}
