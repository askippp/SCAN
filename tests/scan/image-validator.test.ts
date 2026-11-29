import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ScanError } from "../../src/lib/scan/errors.ts";
import { detectImageType, validateImage } from "../../src/lib/scan/image-validator.ts";
import { makeJpeg, makePng, makeWebp } from "./helpers.ts";

const MAX = 5 * 1024 * 1024;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ScanError) return error.code;
    throw error;
  }
  return "OK";
}

describe("validateImage", () => {
  it("accepts real PNG, JPEG and WebP files and reports their size", () => {
    const png = validateImage(makePng(120, 80), "image/png", MAX);
    assert.deepEqual([png.mimeType, png.width, png.height], ["image/png", 120, 80]);
    const jpeg = validateImage(makeJpeg(200, 100), "image/jpeg", MAX);
    assert.deepEqual([jpeg.mimeType, jpeg.width, jpeg.height], ["image/jpeg", 200, 100]);
    const webp = validateImage(makeWebp(300, 150), "image/webp", MAX);
    assert.deepEqual([webp.mimeType, webp.width, webp.height], ["image/webp", 300, 150]);
  });

  it("trusts the bytes, not the browser: a missing or generic type is fine", () => {
    assert.equal(validateImage(makePng(), undefined, MAX).mimeType, "image/png");
    assert.equal(validateImage(makePng(), "application/octet-stream", MAX).mimeType, "image/png");
  });

  it("rejects a file whose content contradicts its declared type", () => {
    assert.equal(codeOf(() => validateImage(makeJpeg(), "image/png", MAX)), "INVALID_IMAGE");
  });

  it("rejects non-image bytes even when named and typed as an image", () => {
    const script = new TextEncoder().encode("<?php system($_GET['c']); ?>");
    assert.equal(codeOf(() => validateImage(script, "image/png", MAX)), "UNSUPPORTED_MEDIA_TYPE");
    const pdf = new TextEncoder().encode("%PDF-1.7 fake");
    assert.equal(codeOf(() => validateImage(pdf, "image/jpeg", MAX)), "UNSUPPORTED_MEDIA_TYPE");
  });

  it("rejects unsupported formats such as GIF, SVG and HEIC", () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...new Array(40).fill(0)]);
    assert.equal(codeOf(() => validateImage(gif, "image/gif", MAX)), "UNSUPPORTED_MEDIA_TYPE");
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
    assert.equal(codeOf(() => validateImage(svg, "image/svg+xml", MAX)), "UNSUPPORTED_MEDIA_TYPE");
    assert.equal(detectImageType(gif), null);
  });

  it("rejects empty and oversized files", () => {
    assert.equal(codeOf(() => validateImage(new Uint8Array(0), "image/png", MAX)), "INVALID_IMAGE");
    const big = new Uint8Array(MAX + 1);
    big.set(makePng().subarray(0, 8));
    assert.equal(codeOf(() => validateImage(big, "image/png", MAX)), "PAYLOAD_TOO_LARGE");
  });

  it("rejects truncated or damaged files (readability)", () => {
    const png = makePng();
    assert.equal(codeOf(() => validateImage(png.subarray(0, png.length - 20), "image/png", MAX)), "INVALID_IMAGE");
    const webp = makeWebp();
    assert.equal(codeOf(() => validateImage(webp.subarray(0, 24), "image/webp", MAX)), "INVALID_IMAGE");
    const brokenJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]);
    assert.equal(codeOf(() => validateImage(brokenJpeg, "image/jpeg", MAX)), "INVALID_IMAGE");
  });

  it("rejects images that are too small or have absurd dimensions", () => {
    assert.equal(codeOf(() => validateImage(makePng(8, 8), "image/png", MAX)), "INVALID_IMAGE");
    assert.equal(codeOf(() => validateImage(makeJpeg(20_000, 20_000), "image/jpeg", MAX)), "INVALID_IMAGE");
  });
});
