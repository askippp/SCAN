import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { ScanError } from "../../src/lib/scan/errors.ts";
import { createGeminiTransport, resetModelCheckCache, type GeminiClientLike } from "../../src/lib/scan/gemini-client.ts";
import { createGeminiLimiter, resetDefaultGeminiLimiter } from "../../src/lib/scan/gemini-limiter.ts";
import { validateModelId, loadRuntimeConfig } from "../../src/lib/scan/runtime-config.ts";
import { TEST_GEMINI_KEY } from "./helpers.ts";

type Step = { text: string } | Error;
const apiError = (status: number, message = "provider error"): Error => Object.assign(new Error(message), { status });

function makeClient(steps: Step[], extra: Partial<GeminiClientLike["models"]> = {}) {
  const state = { calls: 0, configs: [] as Array<Record<string, unknown>> };
  const client: GeminiClientLike = {
    models: {
      async generateContent(params) {
        state.configs.push(params.config);
        const step = steps[Math.min(state.calls, steps.length - 1)];
        state.calls += 1;
        if (step instanceof Error) throw step;
        return { text: step?.text };
      },
      ...extra,
    },
  };
  return { client, state };
}

const request = (signal?: AbortSignal) => ({
  contents: "hi",
  systemInstruction: "sys",
  responseJsonSchema: { type: "object" },
  timeoutMs: 1000,
  signal,
});

function transport(client: GeminiClientLike, overrides: Partial<Parameters<typeof createGeminiTransport>[0]> = {}, delays: number[] = []) {
  return createGeminiTransport(
    { apiKey: TEST_GEMINI_KEY, model: "gemini-3.8-flash", maxRetries: 2, preflightModelCheck: false, ...overrides },
    {
      client,
      sleep: async (ms) => void delays.push(ms),
      random: () => 1,
      limiter: createGeminiLimiter({ capacity: 1, rpm: 1000, rpd: 100000, maxWaiters: 100, queueTimeoutMs: 120000 }),
    },
  );
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ScanError) return error.code;
    throw error;
  }
  return "OK";
}

beforeEach(() => {
  resetModelCheckCache();
  resetDefaultGeminiLimiter();
});

describe("Gemini transport: retries only temporary errors", () => {
  it("retries 503 with growing backoff and then succeeds", async () => {
    const { client, state } = makeClient([apiError(503), apiError(503), { text: '{"ok":true}' }]);
    const delays: number[] = [];
    assert.equal(await transport(client, {}, delays).generateJson(request()), '{"ok":true}');
    assert.equal(state.calls, 3);
    assert.deepEqual(delays, [500, 1000]);
  });

  it("retries 429, 500 and network errors", async () => {
    for (const first of [apiError(429), apiError(500), new TypeError("fetch failed")]) {
      const { client, state } = makeClient([first, { text: "{}" }]);
      await transport(client).generateJson(request());
      assert.equal(state.calls, 2);
    }
  });

  it("maps exhausted 429/503 to AI_BUSY (503 + Retry-After) and 5xx/network to AI_UNAVAILABLE", async () => {
    const busy = makeClient([apiError(429)]);
    await assert.rejects(transport(busy.client).generateJson(request()), (error) => error instanceof ScanError && error.code === "AI_BUSY" && error.status === 503 && error.retryAfterSeconds === 30);
    assert.equal(busy.state.calls, 3);

    const overloaded = makeClient([apiError(503)]);
    assert.equal(await codeOf(transport(overloaded.client).generateJson(request())), "AI_BUSY");

    const down = makeClient([apiError(500)]);
    assert.equal(await codeOf(transport(down.client).generateJson(request())), "AI_UNAVAILABLE");
    const network = makeClient([new TypeError("fetch failed")]);
    assert.equal(await codeOf(transport(network.client).generateJson(request())), "AI_UNAVAILABLE");
  });

  it("does NOT retry 404, 401/403, 400 or an empty response", async () => {
    for (const [step, expected] of [
      [apiError(404, "model not found"), "CONFIGURATION_ERROR"],
      [apiError(403), "CONFIGURATION_ERROR"],
      [apiError(401), "CONFIGURATION_ERROR"],
      [apiError(400, "API key not valid. Please pass a valid API key."), "CONFIGURATION_ERROR"],
      [apiError(400, "Invalid argument"), "AI_UNAVAILABLE"],
      [{ text: "" }, "AI_INVALID_RESPONSE"],
    ] as const) {
      const { client, state } = makeClient([step]);
      assert.equal(await codeOf(transport(client).generateJson(request())), expected);
      assert.equal(state.calls, 1, `${String(expected)} must not be retried`);
    }
  });

  it("honours maxRetries = 0", async () => {
    const { client, state } = makeClient([apiError(503)]);
    await codeOf(transport(client, { maxRetries: 0 }).generateJson(request()));
    assert.equal(state.calls, 1);
  });

  it("strips code fences around JSON", async () => {
    const { client } = makeClient([{ text: '```json\n{"a":1}\n```' }]);
    assert.equal(await transport(client).generateJson(request()), '{"a":1}');
  });

  it("asks for structured JSON and passes a per-attempt abort signal", async () => {
    const { client, state } = makeClient([{ text: "{}" }]);
    await transport(client).generateJson(request());
    const config = state.configs[0] ?? {};
    assert.equal(config.responseMimeType, "application/json");
    assert.ok(config.abortSignal instanceof AbortSignal);
  });
});

describe("Gemini transport: deadline", () => {
  it("does nothing when the deadline has already passed", async () => {
    const { client, state } = makeClient([{ text: "{}" }]);
    const controller = new AbortController();
    controller.abort();
    assert.equal(await codeOf(transport(client).generateJson(request(controller.signal))), "TIMEOUT");
    assert.equal(state.calls, 0);
  });

  it("stops retrying when the deadline expires during the backoff wait", async () => {
    const { client, state } = makeClient([apiError(503)]);
    const controller = new AbortController();
    const slow = createGeminiTransport(
      { apiKey: TEST_GEMINI_KEY, model: "m-model", maxRetries: 5, preflightModelCheck: false },
      {
        client,
        sleep: async () => {
          controller.abort();
          throw new Error("aborted");
        },
      },
    );
    assert.equal(await codeOf(slow.generateJson(request(controller.signal))), "TIMEOUT");
    assert.equal(state.calls, 1);
  });
});

describe("Gemini transport: model preflight", () => {
  it("fails fast with a configuration error when the model does not exist (404)", async () => {
    const { client, state } = makeClient([{ text: "{}" }], { get: async () => { throw apiError(404); } });
    assert.equal(await codeOf(transport(client, { preflightModelCheck: true }).generateJson(request())), "CONFIGURATION_ERROR");
    assert.equal(state.calls, 0);
  });

  it("fails when the model does not support generateContent", async () => {
    const { client } = makeClient([{ text: "{}" }], { get: async () => ({ supportedActions: ["embedContent"] }) });
    assert.equal(await codeOf(transport(client, { preflightModelCheck: true }).generateJson(request())), "CONFIGURATION_ERROR");
  });

  it("passes and caches when generateContent is supported", async () => {
    let gets = 0;
    const { client } = makeClient([{ text: "{}" }], { get: async () => { gets += 1; return { supportedActions: ["generateContent", "countTokens"] }; } });
    const t = transport(client, { preflightModelCheck: true });
    await t.generateJson(request());
    await t.generateJson(request());
    assert.equal(gets, 1);
  });

  it("does not block the scan when the model cannot be checked (network, permissions)", async () => {
    const { client, state } = makeClient([{ text: "{}" }], { get: async () => { throw apiError(403); } });
    await transport(client, { preflightModelCheck: true }).generateJson(request());
    assert.equal(state.calls, 1);
  });
});

describe("Gemini transport: secrets", () => {
  it("fails with a configuration error when there is no API key, without calling anything", async () => {
    const t = createGeminiTransport({ apiKey: undefined, model: "gemini-3.8-flash", maxRetries: 1, preflightModelCheck: false });
    assert.equal(await codeOf(t.generateJson(request())), "CONFIGURATION_ERROR");
  });

  it("never writes the API key to the logs, even if the provider echoes it", async () => {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.join(" "));
    try {
      const { client } = makeClient([apiError(403, `Request failed for key=${TEST_GEMINI_KEY} (${TEST_GEMINI_KEY})`)]);
      await codeOf(transport(client).generateJson(request()));
    } finally {
      console.error = original;
    }
    assert.ok(logged.length > 0);
    assert.ok(!logged.join("\n").includes(TEST_GEMINI_KEY));
  });
});

describe("model configuration", () => {
  it("defaults to a pinned Gemini 3.8 Flash and accepts a pinned override", () => {
    assert.equal(validateModelId(undefined).model, "gemini-3.8-flash");
    assert.equal(validateModelId("gemini-3.5-flash-lite").problem, undefined);
  });

  it("rejects moving '-latest' aliases and malformed IDs", () => {
    assert.ok(validateModelId("gemini-flash-latest").problem);
    assert.ok(validateModelId("models/../etc").problem);
    assert.throws(() => loadRuntimeConfig({ GEMINI_MODEL: "gemini-flash-latest" }), (error) => error instanceof ScanError && error.code === "CONFIGURATION_ERROR");
  });

  it("validates numeric limits and keeps defaults sensible", () => {
    const config = loadRuntimeConfig({});
    assert.deepEqual(
      [config.limits.inputMaxChars, config.limits.chunkSizeChars, config.limits.chunkOverlapChars, config.limits.imageMaxBytes],
      [20_000, 4_000, 400, 5 * 1024 * 1024],
    );
    assert.throws(() => loadRuntimeConfig({ SCAN_CHUNK_SIZE_CHARS: "abc" }));
    assert.throws(() => loadRuntimeConfig({ SCAN_CHUNK_OVERLAP_CHARS: "3000", SCAN_CHUNK_SIZE_CHARS: "4000" }));
    assert.throws(() => loadRuntimeConfig({ SCAN_INPUT_MAX_CHARS: "9999999" }));
    assert.equal(loadRuntimeConfig({ SCAN_INPUT_MAX_CHARS: "30000" }).limits.inputMaxChars, 30_000);
    assert.equal(loadRuntimeConfig({}).geminiLimiter.capacity, 1);
    assert.throws(() => loadRuntimeConfig({ GEMINI_LIMITER_CAPACITY: "2" }), (error) => error instanceof ScanError && error.code === "CONFIGURATION_ERROR");
  });
});
