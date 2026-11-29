/**
 * Default limits shared by the browser (for early validation) and the server
 * (which enforces them, optionally with different values from environment
 * variables). Nothing in this file is secret and it must never read the
 * server environment, so it can be bundled for the client.
 */
export const DEFAULT_LIMITS = {
  /** Maximum characters of a message accepted by the text scanner. */
  inputMaxChars: 20_000,
  /** Target size of one chunk sent to Gemini for long messages. */
  chunkSizeChars: 4_000,
  /** Characters repeated between neighbouring chunks to keep context. */
  chunkOverlapChars: 400,
  /** Maximum upload size of an image. */
  imageMaxBytes: 5 * 1024 * 1024,
  /** Maximum length of a URL. */
  urlMaxChars: 2048,
  /** Messages with fewer letters/digits than this cannot be judged. */
  minAnalyzableChars: 10,
  /** Maximum number of links that are checked per message or image. */
  maxUrlsPerInput: 10,
} as const;

export const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

/** Name of the multipart form field that carries the image. */
export const IMAGE_FIELD_NAME = "image";

/** Smallest and largest image dimensions that are accepted (header-level check). */
export const IMAGE_DIMENSION_LIMITS = {
  minSide: 32,
  maxSide: 12_000,
  maxPixels: 80_000_000,
} as const;
