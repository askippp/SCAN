import { GoogleGenAI } from "@google/genai";
import { sleep } from "./concurrency.ts";
import { ScanError, timeoutError } from "./errors.ts";
import { logServerError } from "./logging.ts";
import { getDefaultGeminiLimiter, type GeminiLimiter } from "./gemini-limiter.ts";

/** Minimal surface of the SDK that we use, so tests can supply a fake. */
export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: unknown;
      config: Record<string, unknown>;
    }): Promise<{ text?: string }>;
    get?(params: { model: string }): Promise<{ supportedActions?: string[] }>;
  };
}

export interface TransportSettings {
  apiKey: string | undefined;
  model: string;
  maxRetries: number;
  /** Check once (and cache) that the model exists and supports generateContent. */
  preflightModelCheck: boolean;
}

export interface JsonRequest {
  /** A prompt string or a list of multimodal parts, in the SDK's format. */
  contents: unknown;
  systemInstruction: string;
  responseJsonSchema: Record<string, unknown>;
  /** Timeout of ONE attempt. */
  timeoutMs: number;
  /** Total deadline of the whole scan. When it aborts nothing more is attempted. */
  signal?: AbortSignal;
}

export interface GeminiTransport {
  /** Returns the raw JSON text produced by the model. */
  generateJson(request: JsonRequest): Promise<string>;
  /** Records a schema retry decision made by text/image analyzer, without starting provider work. */
  recordSchemaRetry?: () => void;
}

export interface TransportDeps {
  client?: GeminiClientLike;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  limiter?: GeminiLimiter;
}

interface Classified {
  retryable: boolean;
  final: ScanError;
  logLine: string;
}

const MODEL_CHECK_TTL_MS = 10 * 60_000;
const MODEL_CHECK_TIMEOUT_MS = 5_000;
const verifiedModels = new Map<string, number>();

/** Test helper: forget which models were already verified. */
export function resetModelCheckCache(): void {
  verifiedModels.clear();
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

const MISCONFIGURED = new ScanError(
  "CONFIGURATION_ERROR",
  "The analysis service is not configured correctly.",
  500,
);

/**
 * Decides whether an error is temporary (worth retrying) and which
 * user-safe error to surface if it is final.
 */
export function classifyGeminiError(error: unknown, model: string): Classified {
  if (error instanceof ScanError) {
    return { retryable: false, final: error, logLine: `${error.code}: ${error.message}` };
  }

  const status = statusOf(error);
  const detail = `status ${status ?? "n/a"} - ${messageOf(error)}`;

  if (status === 404) {
    return {
      retryable: false,
      final: MISCONFIGURED,
      logLine: `${detail}. Model "${model}" was not found for this API key. Set GEMINI_MODEL to a pinned model your project can access (for example gemini-3.8-flash).`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      retryable: false,
      final: MISCONFIGURED,
      logLine: `${detail}. The API key was rejected. Check GEMINI_API_KEY and that the Gemini API is enabled for it.`,
    };
  }
  if (status === 400) {
    const keyProblem = /api key|api_key|credential/i.test(messageOf(error));
    return {
      retryable: false,
      final: keyProblem
        ? MISCONFIGURED
        : new ScanError("AI_UNAVAILABLE", "The AI service could not process this request.", 502),
      logLine: detail,
    };
  }
  if (status === 429 || status === 503) {
    return {
      retryable: true,
      final: new ScanError("AI_BUSY", "The AI service is busy right now. Please try again in a moment.", 503, {
        retryAfterSeconds: 30,
      }),
      logLine: `${detail}. ${status === 429 ? "Rate limit or quota reached." : "Service overloaded."}`,
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      retryable: true,
      final: new ScanError("AI_UNAVAILABLE", "The AI analysis service is unavailable right now. Please try again shortly.", 502),
      logLine: detail,
    };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { retryable: true, final: timeoutError(), logLine: "request timed out" };
  }
  // No HTTP status: network failure (DNS, connection reset, offline...).
  return {
    retryable: true,
    final: new ScanError("AI_UNAVAILABLE", "The AI analysis service is unavailable right now. Please try again shortly.", 502),
    logLine: detail,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1] ?? trimmed;
}

/**
 * Creates the Gemini transport. It owns everything about talking to the API:
 * key handling, model preflight, timeouts, deadline, retry of temporary errors
 * and error mapping. It knows nothing about phishing.
 */
export function createGeminiTransport(settings: TransportSettings, deps: TransportDeps = {}): GeminiTransport {
  const wait = deps.sleep ?? sleep;
  const random = deps.random ?? Math.random;
  let client = deps.client;
  const limiter = deps.limiter ?? getDefaultGeminiLimiter();

  function getClient(): GeminiClientLike {
    if (client) return client;
    if (!settings.apiKey) {
      logServerError("gemini", "GEMINI_API_KEY is not set");
      throw MISCONFIGURED;
    }
    client = new GoogleGenAI({ apiKey: settings.apiKey }) as unknown as GeminiClientLike;
    return client;
  }

  async function ensureModelUsable(active: GeminiClientLike): Promise<void> {
    if (!settings.preflightModelCheck || !active.models.get) return;
    const verifiedAt = verifiedModels.get(settings.model);
    if (verifiedAt !== undefined && Date.now() - verifiedAt < MODEL_CHECK_TTL_MS) return;

    try {
      const info = await withTimeout(active.models.get({ model: settings.model }), MODEL_CHECK_TIMEOUT_MS);
      if (info.supportedActions && !info.supportedActions.includes("generateContent")) {
        logServerError("gemini", `Model "${settings.model}" does not list generateContent in supportedActions.`, [settings.apiKey]);
        throw MISCONFIGURED;
      }
      verifiedModels.set(settings.model, Date.now());
    } catch (error) {
      if (error instanceof ScanError) throw error;
      if (statusOf(error) === 404) {
        logServerError("gemini", `Model "${settings.model}" was not found. Set GEMINI_MODEL to a pinned model your project can access.`, [settings.apiKey]);
        throw MISCONFIGURED;
      }
      // Could not verify (network, permissions...): do not block the scan, the real call will tell.
      logServerError("gemini", `Model preflight skipped: ${messageOf(error)}`, [settings.apiKey]);
    }
  }

  function backoffMs(attempt: number): number {
    return Math.min(4_000, 500 * 2 ** attempt) * (0.5 + random() * 0.5);
  }

  return {
    recordSchemaRetry(): void {
      limiter.recordSchemaRetry();
    },
    async generateJson(request) {
      const active = getClient();
      if (request.signal?.aborted) throw timeoutError();
      await ensureModelUsable(active);

      for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
        if (request.signal?.aborted) throw timeoutError();

        try {
          const attemptSignal = request.signal
            ? AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)])
            : AbortSignal.timeout(request.timeoutMs);

          const response = await limiter.execute(attemptSignal, () =>
            active.models.generateContent({
              model: settings.model,
              contents: request.contents,
              config: {
                systemInstruction: request.systemInstruction,
                responseMimeType: "application/json",
                responseJsonSchema: request.responseJsonSchema,
                abortSignal: attemptSignal,
              },
            }),
          );

          const text = response.text;
          if (!text || text.trim() === "") {
            throw new ScanError("AI_INVALID_RESPONSE", "The AI returned an empty analysis. Please try again.", 502);
          }
          return stripFences(text);
        } catch (error) {
          if (request.signal?.aborted) throw timeoutError();

          const classified = classifyGeminiError(error, settings.model);
          logServerError("gemini", `attempt ${attempt + 1}/${settings.maxRetries + 1} failed: ${classified.logLine}`, [settings.apiKey]);
          if (!classified.retryable || attempt === settings.maxRetries) throw classified.final;

          limiter.recordRetry();
          limiter.recordTransportRetry();
          try {
            await wait(backoffMs(attempt), request.signal);
          } catch {
            throw timeoutError();
          }
        }
      }
      throw new ScanError("AI_UNAVAILABLE", "The AI analysis service is unavailable right now.", 502);
    },
  };
}
