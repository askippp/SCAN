import { z } from "zod";
import { ScanError } from "./errors.ts";
import { validateImage } from "./image-validator.ts";
import { IMAGE_FIELD_NAME } from "./limits.ts";
import { logServerError } from "./logging.ts";
import { getDefaultRateLimiter, type RateLimiter } from "../rate-limit.ts";
import { createDefaultDependencies, scanImage, scanText, scanUrl, type ScanDependencies } from "./scan-service.ts";
import { createTextRequestSchema, createUrlRequestSchema, type ScanErrorResponse } from "./schemas.ts";

export type RouteHandler = (request: Request) => Promise<Response>;

export interface HandlerOptions {
  /** Builds the dependencies for a request. Tests inject fakes here. */
  loadDeps?: () => ScanDependencies;
  /** Replace the default in-memory limiter with a shared one in production. */
  limiter?: RateLimiter;
}

type Kind = "text" | "url" | "image";

/** Cost of one request in rate-limit points (images are the most expensive). */
const RATE_COSTS: Record<Kind, number> = { text: 1, url: 1, image: 4 };

/** Multipart framing adds a little to the file itself. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

const BASE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

export function errorResponse(error: unknown): Response {
  if (error instanceof ScanError) {
    const body: ScanErrorResponse = { error: { code: error.code, message: error.message } };
    const headers: Record<string, string> = { ...BASE_HEADERS };
    if (error.retryAfterSeconds !== undefined) headers["Retry-After"] = String(error.retryAfterSeconds);
    return Response.json(body, { status: error.status, headers });
  }
  // Never log user input; only the error type.
  logServerError("api", `Unexpected error: ${error instanceof Error ? error.name : "unknown"}`);
  const body: ScanErrorResponse = {
    error: { code: "INTERNAL_ERROR", message: "Something went wrong while scanning. Please try again." },
  };
  return Response.json(body, { status: 500, headers: BASE_HEADERS });
}

/**
 * Best-effort client identity for rate limiting. Behind a trusted proxy
 * (Vercel, Cloudflare...) these headers are set by the platform. Without such
 * a proxy a client can forge them, so treat this limiter as a speed bump.
 */
export function clientKey(request: Request): string {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/**
 * Reads the request body but gives up as soon as it is larger than `maxBytes`,
 * so a client cannot make the server buffer an unlimited upload. The
 * Content-Length header is only used as an early exit; it is never trusted.
 */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () => new ScanError("PAYLOAD_TOO_LARGE", "The request is too large.", 413);

  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function requireContentType(request: Request, expected: "application/json" | "multipart/form-data"): string {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith(expected)) {
    throw new ScanError("UNSUPPORTED_MEDIA_TYPE", `This endpoint expects ${expected}.`, 415);
  }
  return contentType;
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  requireContentType(request, "application/json");
  const bytes = await readBodyWithLimit(request, maxBytes);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ScanError("INVALID_REQUEST", "The request body must be valid JSON.", 400);
  }
}

function parseWith<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const message = issue?.message ?? "Invalid request.";
  throw issue?.code === "too_big"
    ? new ScanError("PAYLOAD_TOO_LARGE", message, 413)
    : new ScanError("INVALID_REQUEST", message, 400);
}

async function guarded(
  request: Request,
  kind: Kind,
  options: HandlerOptions,
  work: (deps: ScanDependencies) => Promise<Response>,
): Promise<Response> {
  try {
    const deps = options.loadDeps ? options.loadDeps() : createDefaultDependencies();
    const { points, windowMs } = deps.config.rateLimit;
    const limiter = options.limiter ?? getDefaultRateLimiter(points, windowMs);

    const rate = await limiter.check(clientKey(request), RATE_COSTS[kind]);
    if (!rate.allowed) {
      throw new ScanError("RATE_LIMITED", "Too many scans in a short time. Please wait a moment and try again.", 429, {
        retryAfterSeconds: rate.retryAfterSeconds,
      });
    }
    return await work(deps);
  } catch (error) {
    return errorResponse(error);
  }
}

const ok = (body: unknown): Response => Response.json(body, { headers: BASE_HEADERS });

/** POST /api/analyze  { "text": string } */
export function createTextHandler(options: HandlerOptions = {}): RouteHandler {
  return (request) =>
    guarded(request, "text", options, async (deps) => {
      const { inputMaxChars } = deps.config.limits;
      const body = await readJson(request, inputMaxChars * 6 + 4096);
      const { text } = parseWith(createTextRequestSchema(inputMaxChars), body);
      return ok(await scanText(text, deps));
    });
}

/** POST /api/check-url  { "url": string } */
export function createUrlHandler(options: HandlerOptions = {}): RouteHandler {
  return (request) =>
    guarded(request, "url", options, async (deps) => {
      const { urlMaxChars } = deps.config.limits;
      const body = await readJson(request, urlMaxChars * 6 + 1024);
      const { url } = parseWith(createUrlRequestSchema(urlMaxChars), body);
      return ok(await scanUrl(url, deps));
    });
}

/** POST /api/analyze-image  multipart/form-data with one file field named "image" */
export function createImageHandler(options: HandlerOptions = {}): RouteHandler {
  return (request) =>
    guarded(request, "image", options, async (deps) => {
      const { imageMaxBytes } = deps.config.limits;
      const contentType = requireContentType(request, "multipart/form-data");
      const bytes = await readBodyWithLimit(request, imageMaxBytes + MULTIPART_OVERHEAD_BYTES);

      let form: FormData;
      try {
        form = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
      } catch {
        throw new ScanError("INVALID_REQUEST", "The upload could not be read.", 400);
      }

      const file = form.get(IMAGE_FIELD_NAME);
      if (typeof file !== "object" || file === null || !("arrayBuffer" in file)) {
        throw new ScanError("INVALID_REQUEST", "Please attach an image to scan.", 400);
      }

      const image = validateImage(new Uint8Array(await file.arrayBuffer()), file.type, imageMaxBytes);
      return ok(await scanImage(image, deps));
    });
}
