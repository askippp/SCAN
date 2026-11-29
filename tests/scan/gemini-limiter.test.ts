import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGeminiLimiter, getDefaultGeminiLimiter, resetDefaultGeminiLimiter, type GeminiLimiterConfig } from "../../src/lib/scan/gemini-limiter.ts";
import { ScanError } from "../../src/lib/scan/errors.ts";
import type { GeminiClientLike } from "../../src/lib/scan/gemini-client.ts";
import { createDefaultDependencies, scanImage, scanText } from "../../src/lib/scan/scan-service.ts";
import { validateImage } from "../../src/lib/scan/image-validator.ts";
import { makeConfig, makePng } from "./helpers.ts";

const config = (overrides: Partial<GeminiLimiterConfig> = {}): GeminiLimiterConfig => ({
  capacity: 1,
  rpm: 4,
  rpd: 15,
  maxWaiters: 5,
  queueTimeoutMs: 1000,
  ...overrides,
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ScanError ? error.code : error instanceof Error ? error.name : "UNKNOWN";
  }
  return "OK";
}

describe("Gemini limiter: process primitives", () => {
  it("rejects semaphore capacity other than 1", () => {
    assert.throws(() => createGeminiLimiter(config({ capacity: 2 })));
  });

  it("allows only one provider operation at a time", async () => {
    const limiter = createGeminiLimiter(config());
    let release!: () => void;
    const first = limiter.execute(undefined, () => new Promise<string>((resolve) => {
      release = () => resolve("first");
    }));
    let secondStarted = false;
    const second = limiter.execute(undefined, async () => {
      secondStarted = true;
      return "second";
    });

    await Promise.resolve();
    assert.equal(secondStarted, false);
    release();
    assert.equal(await first, "first");
    assert.equal(await second, "second");
  });

  it("drains the FIFO queue in arrival order", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let releaseThird!: () => void;
    const starts: string[] = [];

    const first = limiter.execute(undefined, () => new Promise<string>((resolve) => {
      starts.push("first");
      releaseFirst = () => resolve("first");
    }));
    const second = limiter.execute(undefined, () => new Promise<string>((resolve) => {
      starts.push("second");
      releaseSecond = () => resolve("second");
    }));
    const third = limiter.execute(undefined, () => new Promise<string>((resolve) => {
      starts.push("third");
      releaseThird = () => resolve("third");
    }));

    await Promise.resolve();
    assert.deepEqual(starts, ["first"]);
    releaseFirst();
    assert.equal(await first, "first");
    await Promise.resolve();
    assert.deepEqual(starts, ["first", "second"]);
    releaseSecond();
    assert.equal(await second, "second");
    await Promise.resolve();
    assert.deepEqual(starts, ["first", "second", "third"]);
    releaseThird();
    assert.equal(await third, "third");
  });

  it("rejects queue-full requests and does not count them", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20, maxWaiters: 1 }));
    let release!: () => void;
    const active = limiter.execute(undefined, () => new Promise<string>((resolve) => { release = () => resolve("active"); }));

    await Promise.resolve();
    const waiting = limiter.execute(undefined, async () => "waiting");
    await Promise.resolve();
    assert.equal(await codeOf(limiter.execute(undefined, async () => "overflow")), "GEMINI_QUEUE_FULL");
    release();
    await active;
    await waiting;
    assert.equal(limiter.getMetrics().providerAttempts, 2);
  });

  it("times out a queued waiter and continues draining", async () => {
    const now = 0;
    const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20, queueTimeoutMs: 100 }), {
      now: () => now,
      setTimeout: ((callback: () => void) => { const handle = {} as ReturnType<typeof setTimeout>; timers.set(handle, callback); return handle; }) as typeof setTimeout,
      clearTimeout: ((handle: ReturnType<typeof setTimeout>) => { timers.delete(handle); }) as typeof clearTimeout,
    });

    let release!: () => void;
    const active = limiter.execute(undefined, () => new Promise<string>((resolve) => { release = () => resolve("active"); }));
    const timedOut = limiter.execute(undefined, async () => "late");

    for (const callback of [...timers.values()]) callback();
    assert.equal(await codeOf(timedOut), "GEMINI_QUEUE_TIMEOUT");
    release();
    await active;
    assert.equal(limiter.getMetrics().queueTimeouts, 1);
  });

  it("enforces a rolling RPM window", async () => {
    let now = 0;
    const limiter = createGeminiLimiter(config({ rpm: 2, rpd: 20 }), { now: () => now });

    await limiter.execute(undefined, async () => "one");
    await limiter.execute(undefined, async () => "two");
    assert.equal(await codeOf(limiter.execute(undefined, async () => "three")), "GEMINI_RPM_LIMIT");
    assert.equal(limiter.getMetrics().rpmUsage, 2);

    now = 60_001;
    assert.equal(await limiter.execute(undefined, async () => "three"), "three");
  });

  it("enforces a rolling RPD window", async () => {
    let now = 0;
    const limiter = createGeminiLimiter(config({ rpm: 20, rpd: 2 }), { now: () => now });

    await limiter.execute(undefined, async () => "one");
    await limiter.execute(undefined, async () => "two");
    assert.equal(await codeOf(limiter.execute(undefined, async () => "three")), "GEMINI_RPD_LIMIT");

    now = 24 * 60 * 60 * 1000 + 1;
    assert.equal(await limiter.execute(undefined, async () => "three"), "three");
  });

  it("handles exact RPM rolling boundaries", async () => {
    let now = 0;
    const exact = createGeminiLimiter(config({ rpm: 1, rpd: 20 }), { now: () => now });
    await exact.execute(undefined, async () => "first");
    now = 59_999;
    assert.equal(await codeOf(exact.execute(undefined, async () => "one millisecond before cutoff")), "GEMINI_RPM_LIMIT");
    now = 60_000;
    assert.equal(await exact.execute(undefined, async () => "exact cutoff"), "exact cutoff");

    now = 0;
    const after = createGeminiLimiter(config({ rpm: 1, rpd: 20 }), { now: () => now });
    await after.execute(undefined, async () => "first");
    now = 60_001;
    assert.equal(await after.execute(undefined, async () => "one millisecond after cutoff"), "one millisecond after cutoff");
  });

  it("handles exact RPD rolling boundaries", async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    let now = 0;
    const exact = createGeminiLimiter(config({ rpm: 20, rpd: 1 }), { now: () => now });
    await exact.execute(undefined, async () => "first");
    now = dayMs - 1;
    assert.equal(await codeOf(exact.execute(undefined, async () => "one millisecond before cutoff")), "GEMINI_RPD_LIMIT");
    now = dayMs;
    assert.equal(await exact.execute(undefined, async () => "exact cutoff"), "exact cutoff");

    now = 0;
    const after = createGeminiLimiter(config({ rpm: 20, rpd: 1 }), { now: () => now });
    await after.execute(undefined, async () => "first");
    now = dayMs + 1;
    assert.equal(await after.execute(undefined, async () => "one millisecond after cutoff"), "one millisecond after cutoff");
  });

  it("keeps retry and provider accounting compatible", () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    limiter.recordRetry();
    assert.equal(limiter.getMetrics().retryCount, 1);
  });

  it("keeps a slot held until the provider promise settles after application abort", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    const controller = new AbortController();
    let releaseProvider!: () => void;

    const first = limiter.execute(controller.signal, () => new Promise<string>((resolve) => { releaseProvider = () => resolve("provider"); }));
    await Promise.resolve();
    const second = limiter.execute(undefined, async () => "second");

    controller.abort(new DOMException("application timeout", "AbortError"));
    assert.equal(await codeOf(first), "AbortError");
    assert.equal(limiter.getMetrics().activeProviderSlots, 1);

    releaseProvider();
    await Promise.resolve();
    assert.equal(await second, "second");
    await Promise.resolve();
    assert.equal(limiter.getMetrics().activeProviderSlots, 0);
  });

  it("cancels an aborted queued waiter without blocking the next waiter", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    let release!: () => void;
    const active = limiter.execute(undefined, () => new Promise<string>((resolve) => { release = () => resolve("active"); }));

    const controller = new AbortController();
    const canceled = limiter.execute(controller.signal, async () => "canceled");
    const next = limiter.execute(undefined, async () => "next");
    controller.abort();

    assert.equal(await codeOf(canceled), "AbortError");
    release();
    await active;
    assert.equal(await next, "next");
  });

  it("release exactly once", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    await limiter.execute(undefined, async () => "ok");
    await limiter.execute(undefined, async () => "ok again");
    assert.equal(limiter.getMetrics().activeProviderSlots, 0);
  });

  it("shares one semaphore and counters across text and image scan service paths", async () => {
    resetDefaultGeminiLimiter();
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    const resolvers: Array<(value: { text: string }) => void> = [];
    const client: GeminiClientLike = {
      models: {
        generateContent: () => new Promise<{ text: string }>((resolve) => {
          resolvers.push(resolve);
        }),
      },
    };

    const deps = createDefaultDependencies(makeConfig(), { client, limiter });
    const textScan = scanText("Halo, rapat tim dipindah ke jam 3 sore.", deps);
    await Promise.resolve();

    assert.equal(limiter.getMetrics().activeProviderSlots, 1);
    const imageScan = scanImage(validateImage(makePng(), "image/png", 5 * 1024 * 1024), deps);
    await Promise.resolve();
    assert.equal(limiter.getMetrics().activeProviderSlots, 1);
    assert.equal(limiter.getMetrics().queueLength, 1);

    resolvers[0]?.({ text: '{"findings":[],"scamType":"none"}' });
    await textScan;
    await Promise.resolve();
    assert.equal(limiter.getMetrics().activeProviderSlots, 1);

    resolvers[1]?.({ text: '{"readability":"clear","extractedText":"Rapat tim.","findings":[],"urls":[],"scamType":"none"}' });
    await imageScan;

    assert.equal(limiter.getMetrics().providerAttempts, 2);
    assert.equal(limiter.getMetrics().rpmUsage, 2);
    assert.equal(limiter.getMetrics().rpdUsage, 2);
    assert.equal(limiter.getMetrics().activeProviderSlots, 0);
  });

  it("uses a process singleton and can reset it", () => {
    resetDefaultGeminiLimiter();
    const settings = config();
    const first = getDefaultGeminiLimiter(settings);
    const second = getDefaultGeminiLimiter(settings);
    assert.equal(first, second);
    resetDefaultGeminiLimiter();
    assert.notEqual(getDefaultGeminiLimiter(settings), first);
  });

  it("counts synchronous throw as a provider attempt and releases the slot", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    limiter.recordTransportRetry();
    await assert.rejects(limiter.execute(undefined, () => { throw new Error("sync provider throw"); }));

    assert.equal(limiter.getMetrics().transportRetryCount, 1);
    assert.equal(limiter.getMetrics().providerAttempts, 1);
    assert.equal(limiter.getMetrics().rpmUsage, 1);
    assert.equal(limiter.getMetrics().rpdUsage, 1);
    assert.equal(limiter.getMetrics().activeProviderSlots, 0);

    assert.equal(await limiter.execute(undefined, async () => "following provider"), "following provider");
    assert.equal(limiter.getMetrics().providerAttempts, 2);
  });

  it("does not count an abort before provider invocation", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(limiter.execute(controller.signal, async () => "not started"), { name: "AbortError" });
    assert.equal(limiter.getMetrics().providerAttempts, 0);
    assert.equal(limiter.getMetrics().rpmUsage, 0);
    assert.equal(limiter.getMetrics().rpdUsage, 0);
  });

  it("does not count queue rejections as provider attempts", async () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20, maxWaiters: 0 }));
    let release!: () => void;
    const active = limiter.execute(undefined, () => new Promise<string>((resolve) => { release = () => resolve("active"); }));

    await Promise.resolve();
    assert.equal(await codeOf(limiter.execute(undefined, async () => "overflow")), "GEMINI_QUEUE_FULL");
    assert.equal(limiter.getMetrics().providerAttempts, 1);
    assert.equal(limiter.getMetrics().queueRejections, 1);

    release();
    await active;
  });

  it("separates transport and schema retry metrics", () => {
    const limiter = createGeminiLimiter(config({ rpm: 10, rpd: 20 }));
    limiter.recordTransportRetry();
    limiter.recordSchemaRetry();
    limiter.recordRetry();

    const metrics = limiter.getMetrics();
    assert.equal(metrics.transportRetryCount, 2);
    assert.equal(metrics.schemaRetryCount, 1);
    assert.equal(metrics.retryCount, 3);
  });
});
