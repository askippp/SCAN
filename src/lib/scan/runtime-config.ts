import { DEFAULT_LIMITS } from "./limits.ts";
import { getScoringConfig, type ScoringConfig } from "./config.ts";
import { ScanError } from "./errors.ts";
import { HARD_INPUT_CEILING } from "./schemas.ts";
import { logServerError } from "./logging.ts";
import { DEFAULT_GEMINI_LIMITER_CONFIG, assertValidGeminiLimiterConfig, type GeminiLimiterConfig } from "./gemini-limiter.ts";

/**
 * Pinned default. Google recommends Gemini 3.8 Flash (or 3.5 Flash-Lite) for new
 * projects. Override with GEMINI_MODEL, but use a pinned ID, never "-latest".
 */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export interface RuntimeConfig {
  gemini: {
    /** Server-side secret. Never copy this into a response or a log line. */
    apiKey: string | undefined;
    model: string;
    requestTimeoutMs: number;
    imageRequestTimeoutMs: number;
    maxRetries: number;
    concurrency: number;
    totalDeadlineMs: number;
    preflightModelCheck: boolean;
  };
  safeBrowsing: {
    apiKey: string | undefined;
    timeoutMs: number;
  };
  limits: {
    inputMaxChars: number;
    chunkSizeChars: number;
    chunkOverlapChars: number;
    imageMaxBytes: number;
    urlMaxChars: number;
    minAnalyzableChars: number;
    maxUrlsPerInput: number;
  };
  rateLimit: {
    /** Points a client may spend per window (text/URL cost 1, image costs 4). */
    points: number;
    windowMs: number;
  };
  scoring: ScoringConfig;
  geminiLimiter: GeminiLimiterConfig;
}

type Env = Record<string, string | undefined>;

class ConfigReader {
  readonly problems: string[] = [];
  private readonly env: Env;

  constructor(env: Env) {
    this.env = env;
  }

  int(name: string, fallback: number, min: number, max: number): number {
    const raw = this.env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      this.problems.push(`${name} must be an integer between ${min} and ${max}`);
      return fallback;
    }
    return value;
  }

  bool(name: string, fallback: boolean): boolean {
    const raw = this.env[name]?.trim().toLowerCase();
    if (!raw) return fallback;
    if (["1", "true", "yes"].includes(raw)) return true;
    if (["0", "false", "no"].includes(raw)) return false;
    this.problems.push(`${name} must be true or false`);
    return fallback;
  }
}

const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/i;

/** Returns the model ID or a problem description. Exported for tests. */
export function validateModelId(raw: string | undefined): { model: string; problem?: string } {
  const model = raw?.trim() || DEFAULT_GEMINI_MODEL;
  if (!MODEL_ID_PATTERN.test(model)) {
    return { model: DEFAULT_GEMINI_MODEL, problem: "GEMINI_MODEL is not a valid model ID" };
  }
  if (/latest/i.test(model)) {
    return {
      model: DEFAULT_GEMINI_MODEL,
      problem: "GEMINI_MODEL must be a pinned model ID, not a moving '-latest' alias",
    };
  }
  return { model };
}

/**
 * Reads and validates all runtime settings from the environment in ONE place.
 * Throws a ScanError (CONFIGURATION_ERROR) when something is invalid; the
 * details go to the server log, the user only sees a generic message.
 */
export function loadRuntimeConfig(env: Env = process.env): RuntimeConfig {
  const reader = new ConfigReader(env);
  const { model, problem } = validateModelId(env.GEMINI_MODEL);
  if (problem) reader.problems.push(problem);

  const limits = {
    inputMaxChars: reader.int("SCAN_INPUT_MAX_CHARS", DEFAULT_LIMITS.inputMaxChars, 500, HARD_INPUT_CEILING),
    chunkSizeChars: reader.int("SCAN_CHUNK_SIZE_CHARS", DEFAULT_LIMITS.chunkSizeChars, 500, 12_000),
    chunkOverlapChars: reader.int("SCAN_CHUNK_OVERLAP_CHARS", DEFAULT_LIMITS.chunkOverlapChars, 0, 2_000),
    imageMaxBytes: reader.int("SCAN_IMAGE_MAX_BYTES", DEFAULT_LIMITS.imageMaxBytes, 10_000, 10 * 1024 * 1024),
    urlMaxChars: DEFAULT_LIMITS.urlMaxChars,
    minAnalyzableChars: DEFAULT_LIMITS.minAnalyzableChars,
    maxUrlsPerInput: reader.int("SCAN_MAX_URLS", DEFAULT_LIMITS.maxUrlsPerInput, 1, 50),
  };
  if (limits.chunkOverlapChars >= limits.chunkSizeChars / 2) {
    reader.problems.push("SCAN_CHUNK_OVERLAP_CHARS must be smaller than half of SCAN_CHUNK_SIZE_CHARS");
  }

  const capacityRaw = env.GEMINI_LIMITER_CAPACITY?.trim();
  if (capacityRaw && capacityRaw !== "1") {
    reader.problems.push("GEMINI_LIMITER_CAPACITY must be exactly 1");
  }

  const geminiLimiter = {
    ...DEFAULT_GEMINI_LIMITER_CONFIG,
    capacity: 1,
    rpm: reader.int("GEMINI_LIMITER_RPM", DEFAULT_GEMINI_LIMITER_CONFIG.rpm, 1, 1000),
    rpd: reader.int("GEMINI_LIMITER_RPD", DEFAULT_GEMINI_LIMITER_CONFIG.rpd, 1, 100000),
    maxWaiters: reader.int("GEMINI_LIMITER_MAX_WAITERS", DEFAULT_GEMINI_LIMITER_CONFIG.maxWaiters, 0, 100),
    queueTimeoutMs: reader.int("GEMINI_LIMITER_QUEUE_TIMEOUT_MS", DEFAULT_GEMINI_LIMITER_CONFIG.queueTimeoutMs, 100, 120000),
  };
  try {
    assertValidGeminiLimiterConfig(geminiLimiter);
  } catch (error) {
    reader.problems.push(error instanceof Error ? error.message : "Invalid Gemini limiter configuration.");
  }

  const config: RuntimeConfig = {
    gemini: {
      apiKey: env.GEMINI_API_KEY?.trim() || undefined,
      model,
      requestTimeoutMs: reader.int("GEMINI_REQUEST_TIMEOUT_MS", 20_000, 1_000, 120_000),
      imageRequestTimeoutMs: reader.int("GEMINI_IMAGE_TIMEOUT_MS", 30_000, 1_000, 120_000),
      maxRetries: reader.int("GEMINI_MAX_RETRIES", 2, 0, 5),
      concurrency: reader.int("GEMINI_CONCURRENCY", 3, 1, 8),
      totalDeadlineMs: reader.int("SCAN_TOTAL_DEADLINE_MS", 45_000, 5_000, 300_000),
      preflightModelCheck: reader.bool("GEMINI_PREFLIGHT_MODEL_CHECK", true),
    },
    safeBrowsing: {
      apiKey: env.GOOGLE_SAFE_BROWSING_API_KEY?.trim() || undefined,
      timeoutMs: reader.int("SAFE_BROWSING_TIMEOUT_MS", 5_000, 500, 30_000),
    },
    limits,
    rateLimit: {
      points: reader.int("SCAN_RATE_LIMIT_POINTS", 20, 1, 10_000),
      windowMs: reader.int("SCAN_RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 3_600_000),
    },
    scoring: getScoringConfig(env),
    geminiLimiter,
  };

  if (reader.problems.length > 0) {
    logServerError("config", `Invalid configuration: ${reader.problems.join("; ")}`);
    throw new ScanError("CONFIGURATION_ERROR", "The analysis service is not configured correctly.", 500);
  }
  return config;
}
