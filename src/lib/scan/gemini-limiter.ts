import { ScanError } from "./errors.ts";

export interface GeminiLimiterConfig {
  capacity: number;
  rpm: number;
  rpd: number;
  maxWaiters: number;
  queueTimeoutMs: number;
}

export const DEFAULT_GEMINI_LIMITER_CONFIG: GeminiLimiterConfig = {
  capacity: 1,
  rpm: 4,
  rpd: 15,
  maxWaiters: 5,
  queueTimeoutMs: 10_000,
};

export interface GeminiLimiterMetrics {
  activeProviderSlots: number;
  queueLength: number;
  queueWaitTimeMs: number;
  providerAttempts: number;
  /** Deprecated compatibility total. Prefer transportRetryCount and schemaRetryCount. */
  retryCount: number;
  transportRetryCount: number;
  schemaRetryCount: number;
  rpmUsage: number;
  rpdUsage: number;
  queueRejections: number;
  queueTimeouts: number;
}

interface Waiter {
  resolve: (lease: GeminiProviderLease) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  timer: ReturnType<typeof setTimeout> | null;
  removeAbortListener: (() => void) | null;
  queuedAt: number;
  settled: boolean;
}

interface GeminiProviderLease {
  release: () => void;
}

export interface GeminiLimiter {
  execute<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T>;
  /** Deprecated compatibility; use recordTransportRetry. */
  recordRetry(): void;
  recordTransportRetry(): void;
  recordSchemaRetry(): void;
  getMetrics(): GeminiLimiterMetrics;
}

interface LimiterDeps {
  now?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
}

function rpmLimitError(): ScanError {
  return new ScanError("GEMINI_RPM_LIMIT", "The Gemini request rate limit is temporarily reached.", 429, {
    retryAfterSeconds: 60,
  });
}

function rpdLimitError(): ScanError {
  return new ScanError("GEMINI_RPD_LIMIT", "The daily Gemini request limit is reached.", 429, {
    retryAfterSeconds: 300,
  });
}

function queueFullError(): ScanError {
  return new ScanError("GEMINI_QUEUE_FULL", "The Gemini request queue is full. Please try again shortly.", 503, {
    retryAfterSeconds: 5,
  });
}

function queueTimeoutError(): ScanError {
  return new ScanError("GEMINI_QUEUE_TIMEOUT", "The Gemini request waited too long in the queue.", 504);
}

/** Validates limiter settings once, in the runtime config layer. */
export function assertValidGeminiLimiterConfig(config: GeminiLimiterConfig): void {
  if (!Number.isInteger(config.capacity) || config.capacity !== 1) {
    throw new Error("Gemini limiter capacity must be exactly 1.");
  }
  if (!Number.isInteger(config.rpm) || config.rpm < 1 || config.rpm > 1000) {
    throw new Error("Gemini limiter RPM must be an integer from 1 to 1000.");
  }
  if (!Number.isInteger(config.rpd) || config.rpd < 1 || config.rpd > 100000) {
    throw new Error("Gemini limiter RPD must be an integer from 1 to 100000.");
  }
  if (!Number.isInteger(config.maxWaiters) || config.maxWaiters < 0 || config.maxWaiters > 100) {
    throw new Error("Gemini limiter max waiters must be an integer from 0 to 100.");
  }
  if (!Number.isInteger(config.queueTimeoutMs) || config.queueTimeoutMs < 100 || config.queueTimeoutMs > 120000) {
    throw new Error("Gemini limiter queue timeout must be an integer from 100 to 120000 ms.");
  }
}

/** Creates an isolated limiter for tests or for a testable transport instance. */
export function createGeminiLimiter(config: GeminiLimiterConfig = DEFAULT_GEMINI_LIMITER_CONFIG, deps: LimiterDeps = {}): GeminiLimiter {
  assertValidGeminiLimiterConfig(config);

  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimeout ?? setTimeout;
  const clearTimer = deps.clearTimeout ?? clearTimeout;
  const queue: Waiter[] = [];
  const rpmAttempts: number[] = [];
  const rpdAttempts: number[] = [];

  let activeSlots = 0;
  let providerAttempts = 0;
  let transportRetryCount = 0;
  let schemaRetryCount = 0;
  let queueRejections = 0;
  let queueTimeouts = 0;
  let totalQueueWaitMs = 0;
  let completedQueueWaits = 0;

  function purgeAttempts(list: number[], windowMs: number): void {
    const cutoff = now() - windowMs;
    while (list.length > 0 && (list[0] as number) <= cutoff) list.shift();
  }

  function removeWaiter(waiter: Waiter): void {
    const index = queue.indexOf(waiter);
    if (index >= 0) queue.splice(index, 1);
  }

  function cancelWaiter(waiter: Waiter, error: unknown): void {
    if (waiter.settled) return;
    waiter.settled = true;
    if (waiter.timer) clearTimer(waiter.timer);
    if (waiter.removeAbortListener) waiter.removeAbortListener();
    removeWaiter(waiter);
    waiter.reject(error);
    drainQueue();
  }

  function quotaAvailable(): boolean {
    purgeAttempts(rpmAttempts, 60_000);
    purgeAttempts(rpdAttempts, 24 * 60 * 60 * 1000);
    return rpmAttempts.length < config.rpm && rpdAttempts.length < config.rpd;
  }

  function startLease(waiter: Waiter): void {
    if (waiter.settled) return;
    waiter.settled = true;
    if (waiter.timer) clearTimer(waiter.timer);
    waiter.removeAbortListener?.();

    purgeAttempts(rpmAttempts, 60_000);
    purgeAttempts(rpdAttempts, 24 * 60 * 60 * 1000);

    if (rpmAttempts.length >= config.rpm) {
      waiter.reject(rpmLimitError());
      drainQueue();
      return;
    }
    if (rpdAttempts.length >= config.rpd) {
      waiter.reject(rpdLimitError());
      drainQueue();
      return;
    }

    activeSlots += 1;
    const startedAt = now();
    totalQueueWaitMs += startedAt - waiter.queuedAt;
    completedQueueWaits += 1;

    let released = false;
    const lease: GeminiProviderLease = {
      release: () => {
        if (released) return;
        released = true;
        activeSlots = Math.max(0, activeSlots - 1);
        drainQueue();
      },
    };
    waiter.resolve(lease);
  }

  function drainQueue(): void {
    if (activeSlots >= config.capacity) return;
    if (queue.length === 0) return;

    const waiter = queue.shift() as Waiter;
    if (waiter.settled) {
      drainQueue();
      return;
    }
    if (waiter.signal?.aborted) {
      cancelWaiter(waiter, waiter.signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    startLease(waiter);
  }

  function acquire(signal?: AbortSignal): Promise<GeminiProviderLease> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }

    purgeAttempts(rpmAttempts, 60_000);
    purgeAttempts(rpdAttempts, 24 * 60 * 60 * 1000);

    if (rpmAttempts.length >= config.rpm) {
      return Promise.reject(rpmLimitError());
    }
    if (rpdAttempts.length >= config.rpd) {
      return Promise.reject(rpdLimitError());
    }

    if (activeSlots < config.capacity && quotaAvailable()) {
      activeSlots += 1;
      let released = false;
      const lease: GeminiProviderLease = {
        release: () => {
          if (released) return;
          released = true;
          activeSlots = Math.max(0, activeSlots - 1);
          drainQueue();
        },
      };
      return Promise.resolve(lease);
    }

    if (queue.length >= config.maxWaiters) {
      queueRejections += 1;
      return Promise.reject(queueFullError());
    }

    return new Promise<GeminiProviderLease>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        timer: null,
        removeAbortListener: null,
        queuedAt: now(),
        settled: false,
      };

      const onAbort = () => cancelWaiter(waiter, signal?.reason ?? new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      waiter.removeAbortListener = () => signal?.removeEventListener("abort", onAbort);

      waiter.timer = setTimer(() => {
        if (waiter.settled) return;
        waiter.settled = true;
        waiter.removeAbortListener?.();
        removeWaiter(waiter);
        queueTimeouts += 1;
        waiter.reject(queueTimeoutError());
        drainQueue();
      }, config.queueTimeoutMs);

      queue.push(waiter);
      drainQueue();
    });
  }

  return {
    async execute<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
      const lease = await acquire(signal);

      if (signal?.aborted) {
        lease.release();
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }

      const timestamp = now();
      rpmAttempts.push(timestamp);
      rpdAttempts.push(timestamp);
      providerAttempts += 1;

      let providerPromise: Promise<T>;
      try {
        providerPromise = Promise.resolve(operation());
      } catch (error) {
        lease.release();
        throw error;
      }

      let settled = false;
      const settledProvider = new Promise<T>((resolve, reject) => {
        providerPromise.then(
          (value) => {
            if (!settled) {
              settled = true;
              lease.release();
              resolve(value);
            }
          },
          (error) => {
            if (!settled) {
              settled = true;
              lease.release();
              reject(error);
            }
          },
        );
      });

      if (!signal) return settledProvider;

      if (signal.aborted) {
        const immediate = signal.reason ?? new DOMException("Aborted", "AbortError");
        return Promise.reject(immediate);
      }

      return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
        settledProvider.then(
          (value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          (error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          },
        );
      });
    },

    recordRetry(): void {
      transportRetryCount += 1;
    },

    recordTransportRetry(): void {
      transportRetryCount += 1;
    },

    recordSchemaRetry(): void {
      schemaRetryCount += 1;
    },

    getMetrics(): GeminiLimiterMetrics {
      purgeAttempts(rpmAttempts, 60_000);
      purgeAttempts(rpdAttempts, 24 * 60 * 60 * 1000);
      return {
        activeProviderSlots: activeSlots,
        queueLength: queue.length,
        queueWaitTimeMs: completedQueueWaits > 0 ? Math.round(totalQueueWaitMs / completedQueueWaits) : 0,
        providerAttempts,
        retryCount: transportRetryCount + schemaRetryCount,
        transportRetryCount,
        schemaRetryCount,
        rpmUsage: rpmAttempts.length,
        rpdUsage: rpdAttempts.length,
        queueRejections,
        queueTimeouts,
      };
    },
  };
}

let processLimiter: GeminiLimiter | null = null;
let processLimiterConfig: GeminiLimiterConfig | null = null;

export function getDefaultGeminiLimiter(config: GeminiLimiterConfig = DEFAULT_GEMINI_LIMITER_CONFIG): GeminiLimiter {
  const sameConfig = processLimiterConfig !== null
    && processLimiterConfig.capacity === config.capacity
    && processLimiterConfig.rpm === config.rpm
    && processLimiterConfig.rpd === config.rpd
    && processLimiterConfig.maxWaiters === config.maxWaiters
    && processLimiterConfig.queueTimeoutMs === config.queueTimeoutMs;
  if (!processLimiter || !sameConfig) {
    processLimiter = createGeminiLimiter(config);
    processLimiterConfig = { ...config };
  }
  return processLimiter;
}

export function resetDefaultGeminiLimiter(): void {
  processLimiter = null;
  processLimiterConfig = null;
}
