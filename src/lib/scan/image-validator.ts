import { IMAGE_DIMENSION_LIMITS, IMAGE_MIME_TYPES, type ImageMimeType } from "./limits.ts";
import { ScanError } from "./errors.ts";

export interface ValidatedImage {
  /** Type detected from the file's own bytes (not from the filename or browser). */
  mimeType: ImageMimeType;
  bytes: Uint8Array;
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

const be16 = (b: Uint8Array, o: number): number => ((b[o] as number) << 8) | (b[o + 1] as number);
const be32 = (b: Uint8Array, o: number): number =>
  (((b[o] as number) << 24) | ((b[o + 1] as number) << 16) | ((b[o + 2] as number) << 8) | (b[o + 3] as number)) >>> 0;
const le16 = (b: Uint8Array, o: number): number => (b[o] as number) | ((b[o + 1] as number) << 8);
const le24 = (b: Uint8Array, o: number): number => le16(b, o) | ((b[o + 2] as number) << 16);
const le32 = (b: Uint8Array, o: number): number => (le16(b, o) | (le16(b, o + 2) << 16)) >>> 0;

function invalid(message: string): ScanError {
  return new ScanError("INVALID_IMAGE", message, 400);
}

export function detectImageType(bytes: Uint8Array): ImageMimeType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
  return null;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 33 || ascii(bytes, 12, 4) !== "IHDR") throw invalid("The PNG file is damaged.");
  if (!startsWith(bytes.subarray(bytes.length - PNG_IEND.length), PNG_IEND)) {
    throw invalid("The PNG file is incomplete or damaged.");
  }
  return { width: be32(bytes, 16), height: be32(bytes, 20) };
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) throw invalid("The JPEG file is damaged.");
    const marker = bytes[offset + 1] as number;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Start-of-frame markers (baseline, extended, progressive...) carry the size.
    if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (offset + 9 > bytes.length) break;
      return { height: be16(bytes, offset + 5), width: be16(bytes, offset + 7) };
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    offset += 2 + be16(bytes, offset + 2);
  }
  throw invalid("The JPEG file is damaged or has no readable image data.");
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 30) throw invalid("The WebP file is damaged.");
  if (le32(bytes, 4) + 8 > bytes.length) throw invalid("The WebP file is incomplete or damaged.");

  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8X") return { width: le24(bytes, 24) + 1, height: le24(bytes, 27) + 1 };
  if (chunk === "VP8 ") return { width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff };
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) throw invalid("The WebP file is damaged.");
    const bits = le32(bytes, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  throw invalid("The WebP file uses an unsupported layout.");
}

/**
 * Validates an uploaded image from its own bytes.
 *
 * - size limit, then file signature (JPEG, PNG, WebP only)
 * - a browser-declared type that contradicts the content is rejected
 * - header-level readability: the image size must be parseable and sensible,
 *   and PNG/WebP files must not be truncated
 *
 * This is NOT a full decode: a file with a valid header but corrupt pixel data
 * can still pass. Gemini will report such an image as unreadable.
 */
export function validateImage(bytes: Uint8Array, declaredMime: string | undefined, maxBytes: number): ValidatedImage {
  if (bytes.length === 0) throw invalid("The uploaded file is empty.");
  if (bytes.length > maxBytes) {
    throw new ScanError(
      "PAYLOAD_TOO_LARGE",
      `The image is too large. The maximum size is ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
      413,
    );
  }

  const declared = declaredMime?.toLowerCase().split(";")[0]?.trim();
  const detected = detectImageType(bytes);
  if (!detected) {
    throw new ScanError("UNSUPPORTED_MEDIA_TYPE", "Only JPEG, PNG and WebP images are supported.", 415);
  }
  if (declared && declared !== "application/octet-stream") {
    if (!(IMAGE_MIME_TYPES as readonly string[]).includes(declared)) {
      throw new ScanError("UNSUPPORTED_MEDIA_TYPE", "Only JPEG, PNG and WebP images are supported.", 415);
    }
    if (declared !== detected) throw invalid("The file content does not match its declared image type.");
  }

  const { width, height } =
    detected === "image/png" ? pngDimensions(bytes) : detected === "image/jpeg" ? jpegDimensions(bytes) : webpDimensions(bytes);

  const { minSide, maxSide, maxPixels } = IMAGE_DIMENSION_LIMITS;
  if (width < minSide || height < minSide) throw invalid("The image is too small to read.");
  if (width > maxSide || height > maxSide || width * height > maxPixels) throw invalid("The image dimensions are too large.");

  return { mimeType: detected, bytes, width, height };
}
