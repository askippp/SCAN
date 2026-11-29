import { deflateSync } from "node:zlib";
import type { TextChunk } from "../../src/lib/scan/chunker.ts";
import { loadRuntimeConfig, type RuntimeConfig } from "../../src/lib/scan/runtime-config.ts";
import type { ScanDependencies } from "../../src/lib/scan/scan-service.ts";
import type { TextAnalysis } from "../../src/lib/scan/gemini-analyzer.ts";
import type { ImageEnvelope, ScamType } from "../../src/lib/scan/schemas.ts";
import type { UrlReputation } from "../../src/lib/scan/safe-browsing.ts";

export const TEST_GEMINI_KEY = "AQ.test-gemini-key-do-not-leak-0123456789";
export const TEST_SB_KEY = "AIzaTestSafeBrowsingKeyDoNotLeak012345";

export function makeConfig(env: Record<string, string> = {}): RuntimeConfig {
  return loadRuntimeConfig({
    GEMINI_API_KEY: TEST_GEMINI_KEY,
    GOOGLE_SAFE_BROWSING_API_KEY: TEST_SB_KEY,
    GEMINI_PREFLIGHT_MODEL_CHECK: "false",
    ...env,
  });
}

export const clear: UrlReputation = { status: "clear", threats: new Map() };
export const unavailable: UrlReputation = { status: "unavailable", threats: new Map() };

export interface FakeFinding {
  category: string;
  evidence: string;
  explanation?: string;
  confidence?: string;
}

/** An analyzer that answers for the whole text as one chunk. */
export function fakeText(findings: FakeFinding[], scamType: ScamType = "none") {
  return async (text: string): Promise<TextAnalysis> => {
    const chunk: TextChunk = { index: 0, start: 0, end: text.length, text };
    const withDefaults = findings.map((item) => ({ explanation: "Because.", confidence: "high", ...item }));
    return { outcomes: [{ chunk, envelope: { findings: withDefaults, scamType }, error: null }] };
  };
}

export function fakeImage(partial: Partial<ImageEnvelope> = {}) {
  return async (): Promise<ImageEnvelope> => ({
    readability: "clear",
    extractedText: "",
    findings: [],
    urls: [],
    scamType: "none",
    ...partial,
  });
}

export function makeDeps(overrides: Partial<ScanDependencies> = {}, env: Record<string, string> = {}): ScanDependencies {
  return {
    analyzeText: fakeText([]),
    analyzeImage: fakeImage(),
    checkUrls: async () => clear,
    config: makeConfig(env),
    ...overrides,
  };
}

/* ----------------------------- image fixtures ---------------------------- */

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A real, decodable PNG made of black pixels. */
export function makePng(width = 64, height = 64): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", header),
      pngChunk("IDAT", deflateSync(rows)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** A JPEG with valid markers and size header (pixel data is a stub). */
export function makeJpeg(width = 64, height = 64): Uint8Array {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const jfif = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00]);
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, sof, sos, Buffer.alloc(32), Buffer.from([0xff, 0xd9])]));
}

/** A WebP (VP8X) with a valid RIFF size and canvas size. */
export function makeWebp(width = 64, height = 64): Uint8Array {
  const payload = Buffer.alloc(10);
  payload.writeUIntLE(width - 1, 4, 3);
  payload.writeUIntLE(height - 1, 7, 3);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write("VP8X", 0, "ascii");
  chunkHeader.writeUInt32LE(payload.length, 4);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(4 + chunkHeader.length + payload.length, 4);
  riff.write("WEBP", 8, "ascii");
  return new Uint8Array(Buffer.concat([riff, chunkHeader, payload]));
}
