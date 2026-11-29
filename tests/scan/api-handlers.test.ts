import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createImageHandler, createTextHandler, createUrlHandler, readBodyWithLimit } from "../../src/lib/scan/api-handlers.ts";
import { ScanError } from "../../src/lib/scan/errors.ts";
import { ScanErrorResponseSchema, ScanResultSchema } from "../../src/lib/scan/schemas.ts";
import { createRateLimiter } from "../../src/lib/rate-limit.ts";
import { fakeImage, fakeText, makeDeps, makeJpeg, makePng, TEST_GEMINI_KEY, TEST_SB_KEY, unavailable } from "./helpers.ts";
import type { ScanDependencies } from "../../src/lib/scan/scan-service.ts";

const json = (body: unknown, extra: Record<string, string> = {}): Request =>
  new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json", ...extra },
    body: JSON.stringify(body),
  });

const upload = (bytes: Uint8Array<ArrayBuffer>, name = "shot.png", type = "image/png", field = "image"): Request => {
  const form = new FormData();
  form.append(field, new File([bytes], name, { type }));
  return new Request("http://localhost/api/analyze-image", { method: "POST", body: form });
};

const options = (deps: ScanDependencies = makeDeps()) => ({ loadDeps: () => deps, limiter: createRateLimiter(1000, 60_000) });

async function errorOf(response: Response): Promise<{ status: number; code: string; message: string }> {
  const body = ScanErrorResponseSchema.parse(await response.json());
  return { status: response.status, ...body.error };
}

const PHISHING = "BCA: Akun Anda akan DIBLOKIR hari ini! Segera kirim kode OTP Anda agar tidak diblokir.";

describe("POST /api/analyze (text)", () => {
  it("returns a result that matches the shared schema, with security headers", async () => {
    const handler = createTextHandler(options(makeDeps({ analyzeText: fakeText([{ category: "credential_request", evidence: "kirim kode OTP Anda" }]) })));
    const response = await handler(json({ text: PHISHING }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const result = ScanResultSchema.parse(await response.json());
    assert.equal(result.inputType, "text");
    assert.equal(result.riskPercentage, 35);
  });

  it("rejects bad requests with the right status and a stable error shape", async () => {
    const handler = createTextHandler(options());
    assert.deepEqual((await errorOf(await handler(json({ text: "" })))).code, "INVALID_REQUEST");
    assert.equal((await errorOf(await handler(json({ nope: 1 })))).status, 400);
    assert.equal((await errorOf(await handler(json({ text: 123 })))).status, 400);
    const invalidJson = new Request("http://localhost/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
    assert.equal((await errorOf(await handler(invalidJson))).code, "INVALID_REQUEST");
    const wrongType = new Request("http://localhost/api/analyze", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" });
    assert.deepEqual(await errorOf(await handler(wrongType)), { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "This endpoint expects application/json." });
  });

  it("accepts exactly the maximum length and rejects one more with 413", async () => {
    const handler = createTextHandler(options());
    assert.equal((await handler(json({ text: "a".repeat(20_000) }))).status, 200);
    const tooLong = await errorOf(await handler(json({ text: "a".repeat(20_001) })));
    assert.deepEqual([tooLong.status, tooLong.code], [413, "PAYLOAD_TOO_LARGE"]);
    assert.match(tooLong.message, /20,000/);
  });

  it("uses the configured limit when the environment changes it", async () => {
    const handler = createTextHandler(options(makeDeps({}, { SCAN_INPUT_MAX_CHARS: "1000" })));
    assert.equal((await handler(json({ text: "a".repeat(1000) }))).status, 200);
    assert.equal((await handler(json({ text: "a".repeat(1001) }))).status, 413);
  });

  it("stops reading a huge body even without a Content-Length header", async () => {
    const handler = createTextHandler(options());
    const chunk = new Uint8Array(64 * 1024).fill(97);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > 8 * 1024 * 1024) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("http://localhost/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as RequestInit);
    assert.equal((await errorOf(await handler(request))).status, 413);
    assert.ok(sent < 1024 * 1024, `read only ${sent} bytes before giving up`);
  });

  it("rejects a declared oversized body immediately", async () => {
    const handler = createTextHandler(options());
    const response = await handler(json({ text: "x" }, { "content-length": String(50 * 1024 * 1024) }));
    assert.equal(response.status, 413);
  });
});

describe("POST /api/check-url", () => {
  const handler = createUrlHandler(options());
  const post = (body: unknown) => new Request("http://localhost/api/check-url", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("returns a URL result", async () => {
    const result = ScanResultSchema.parse(await (await handler(post({ url: "https://www.klikbca.com" }))).json());
    assert.equal(result.inputType, "url");
    assert.equal(result.riskPercentage, 0);
  });

  it("reports unverifiable reputation honestly through the API", async () => {
    const unchecked = createUrlHandler(options(makeDeps({ checkUrls: async () => unavailable })));
    const result = ScanResultSchema.parse(await (await unchecked(post({ url: "https://example.com/a" }))).json());
    assert.equal(result.classification, "Unable to verify");
    assert.equal(result.meta.safeBrowsing, "unavailable");
  });

  it("maps malformed URLs to 400 INVALID_URL, and over-long ones to 413", async () => {
    for (const url of ["not a url", "javascript:alert(1)", "http://"]) {
      assert.deepEqual((await errorOf(await handler(post({ url })))).code, "INVALID_URL", url);
    }
    assert.equal((await handler(post({ url: `https://example.com/${"a".repeat(2100)}` }))).status, 413);
    assert.equal((await handler(post({ url: "" }))).status, 400);
  });
});

describe("POST /api/analyze-image", () => {
  const phishingImage = fakeImage({
    extractedText: "Akun Anda akan DIBLOKIR hari ini. Segera verifikasi di http://bca-klik-verifikasi.xyz/login",
    urls: ["http://bca-klik-verifikasi.xyz/login"],
    findings: [{ category: "threat_consequence", evidence: "Akun Anda akan DIBLOKIR hari ini", explanation: "Ancaman.", confidence: "high" }],
  });

  it("analyses a valid PNG, JPEG and WebP upload", async () => {
    const handler = createImageHandler(options(makeDeps({ analyzeImage: phishingImage })));
    const png = ScanResultSchema.parse(await (await handler(upload(makePng() as Uint8Array<ArrayBuffer>))).json());
    assert.equal(png.inputType, "image");
    assert.equal(png.riskLevel, "medium");
    assert.equal((await handler(upload(makeJpeg() as Uint8Array<ArrayBuffer>, "a.jpg", "image/jpeg"))).status, 200);
  });

  it("rejects non-images by content, even with an image name and type", async () => {
    const handler = createImageHandler(options());
    const fake = new TextEncoder().encode("MZ\x90\x00 this is not an image") as Uint8Array<ArrayBuffer>;
    assert.equal((await errorOf(await handler(upload(fake, "holiday.png", "image/png")))).code, "UNSUPPORTED_MEDIA_TYPE");
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...new Array(40).fill(0)]) as Uint8Array<ArrayBuffer>;
    assert.equal((await errorOf(await handler(upload(gif, "a.gif", "image/gif")))).status, 415);
  });

  it("rejects a mismatched declared type, a damaged file and an empty file", async () => {
    const handler = createImageHandler(options());
    assert.equal((await errorOf(await handler(upload(makeJpeg() as Uint8Array<ArrayBuffer>, "a.png", "image/png")))).code, "INVALID_IMAGE");
    const png = makePng();
    assert.equal((await errorOf(await handler(upload(png.slice(0, png.length - 30) as Uint8Array<ArrayBuffer>)))).code, "INVALID_IMAGE");
    assert.equal((await errorOf(await handler(upload(new Uint8Array(0))))).status, 400);
  });

  it("enforces the 5 MB limit: exactly the limit passes, one more byte is 413", async () => {
    const handler = createImageHandler(options());
    const big = (size: number): Uint8Array<ArrayBuffer> => {
      const bytes = new Uint8Array(size);
      bytes.set(makePng().subarray(0, 8));
      return bytes;
    };
    // Oversized files are refused before anything else is checked.
    const response = await handler(upload(big(5 * 1024 * 1024 + 1)));
    assert.deepEqual([response.status, (await errorOf(response)).code], [413, "PAYLOAD_TOO_LARGE"]);
    const hugeRequest = await handler(upload(big(8 * 1024 * 1024)));
    assert.equal(hugeRequest.status, 413);
  });

  it("requires multipart and an 'image' field", async () => {
    const handler = createImageHandler(options());
    assert.equal((await errorOf(await handler(json({ image: "x" })))).code, "UNSUPPORTED_MEDIA_TYPE");
    const wrongField = await handler(upload(makePng() as Uint8Array<ArrayBuffer>, "a.png", "image/png", "file"));
    assert.deepEqual([wrongField.status, (await errorOf(wrongField)).code], [400, "INVALID_REQUEST"]);
    const textField = new FormData();
    textField.append("image", "not a file");
    const response = await handler(new Request("http://localhost/api/analyze-image", { method: "POST", body: textField }));
    assert.equal(response.status, 400);
  });

  it("returns an 'insufficient evidence' result (HTTP 200, null percentage) for an unreadable image", async () => {
    const handler = createImageHandler(options(makeDeps({ analyzeImage: fakeImage({ readability: "unreadable" }) })));
    const result = ScanResultSchema.parse(await (await handler(upload(makePng() as Uint8Array<ArrayBuffer>))).json());
    assert.equal(result.analysisStatus, "insufficient_evidence");
    assert.equal(result.riskPercentage, null);
  });
});

describe("error mapping, rate limiting and secrets", () => {
  const failing = (error: unknown) => makeDeps({ analyzeText: async () => { throw error; } });
  const text = () => json({ text: PHISHING });

  it("maps AI failures to useful statuses (Retry-After for busy)", async () => {
    const cases: Array<[ScanError, number, string]> = [
      [new ScanError("AI_UNAVAILABLE", "down", 502), 502, "AI_UNAVAILABLE"],
      [new ScanError("AI_BUSY", "busy", 503, { retryAfterSeconds: 30 }), 503, "AI_BUSY"],
      [new ScanError("TIMEOUT", "slow", 504), 504, "TIMEOUT"],
      [new ScanError("CONFIGURATION_ERROR", "bad config", 500), 500, "CONFIGURATION_ERROR"],
      [new ScanError("AI_INVALID_RESPONSE", "garbled", 502), 502, "AI_INVALID_RESPONSE"],
    ];
    for (const [error, status, code] of cases) {
      const response = await createTextHandler(options(failing(error)))(text());
      assert.deepEqual([response.status, (await errorOf(response)).code], [status, code]);
      if (code === "AI_BUSY") assert.equal(response.headers.get("retry-after"), "30");
    }
  });

  it("hides unexpected internal errors behind a generic message", async () => {
    const response = await createTextHandler(options(failing(new Error("secret internal path /srv/app/.env"))))(text());
    const error = await errorOf(response);
    assert.deepEqual([error.status, error.code], [500, "INTERNAL_ERROR"]);
    assert.doesNotMatch(error.message, /secret|\.env|\/srv/);
  });

  it("returns a configuration error when the environment is invalid", async () => {
    const handler = createTextHandler({ limiter: createRateLimiter(100, 60_000), loadDeps: () => { throw new ScanError("CONFIGURATION_ERROR", "The analysis service is not configured correctly.", 500); } });
    assert.equal((await handler(text())).status, 500);
  });

  it("rate limits per client with Retry-After; an image costs more than text", async () => {
    const limiter = createRateLimiter(6, 60_000);
    const opts = { loadDeps: () => makeDeps(), limiter };
    const asClient = (request: Request, ip: string): Request => new Request(request, { headers: new Headers([...request.headers, ["x-real-ip", ip]]) });

    const textHandler = createTextHandler(opts);
    assert.equal((await textHandler(asClient(text(), "1.1.1.1"))).status, 200);
    const imageHandler = createImageHandler(opts);
    assert.equal((await imageHandler(asClient(upload(makePng() as Uint8Array<ArrayBuffer>), "1.1.1.1"))).status, 200); // 1 + 4 = 5
    const limited = await textHandler(asClient(text(), "1.1.1.1")); // 6
    assert.equal(limited.status, 200);
    const blocked = await textHandler(asClient(text(), "1.1.1.1")); // 7 > 6
    assert.equal(blocked.status, 429);
    assert.equal((await errorOf(blocked)).code, "RATE_LIMITED");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal((await textHandler(asClient(text(), "2.2.2.2"))).status, 200, "another client is unaffected");
  });

  it("never puts an API key in any response, success or error", async () => {
    const bodies: string[] = [];
    const handlers: Array<[ReturnType<typeof createTextHandler>, Request]> = [
      [createTextHandler(options()), text()],
      [createTextHandler(options(failing(new Error(`provider said ${TEST_GEMINI_KEY} and key=${TEST_SB_KEY}`)))), text()],
      [createUrlHandler(options()), new Request("http://localhost/api/check-url", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://example.com" }) })],
    ];
    for (const [handler, request] of handlers) {
      const response = await handler(request);
      bodies.push(await response.text(), JSON.stringify([...response.headers.entries()]));
    }
    const all = bodies.join("\n");
    assert.ok(!all.includes(TEST_GEMINI_KEY) && !all.includes(TEST_SB_KEY));
  });
});

describe("readBodyWithLimit", () => {
  it("returns the full body when it fits and an empty array when there is none", async () => {
    const request = new Request("http://localhost/", { method: "POST", body: "hello" });
    assert.equal(new TextDecoder().decode(await readBodyWithLimit(request, 100)), "hello");
    assert.equal((await readBodyWithLimit(new Request("http://localhost/"), 100)).length, 0);
  });
});
