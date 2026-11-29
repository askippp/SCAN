import { IMAGE_FIELD_NAME } from "@/lib/scan/limits";
import { classifyInput } from "@/lib/scan/input-classifier";
import { ScanErrorResponseSchema, ScanResultSchema, type ScanResult } from "@/lib/scan/schemas";

export type ScanErrorKind = "invalid_input" | "api_unavailable" | "timeout" | "rate_limited" | "general";

const KIND_BY_CODE: Record<string, ScanErrorKind> = {
  INVALID_REQUEST: "invalid_input",
  INVALID_URL: "invalid_input",
  INVALID_IMAGE: "invalid_input",
  UNSUPPORTED_MEDIA_TYPE: "invalid_input",
  PAYLOAD_TOO_LARGE: "invalid_input",
  RATE_LIMITED: "rate_limited",
  TIMEOUT: "timeout",
  AI_UNAVAILABLE: "api_unavailable",
  AI_INVALID_RESPONSE: "api_unavailable",
  AI_BUSY: "api_unavailable",
  CONFIGURATION_ERROR: "api_unavailable",
  NETWORK_ERROR: "api_unavailable",
  GEMINI_RPM_LIMIT: "api_unavailable",
  GEMINI_RPD_LIMIT: "api_unavailable",
  GEMINI_QUEUE_FULL: "api_unavailable",
  GEMINI_QUEUE_TIMEOUT: "timeout",
};

export function kindForCode(code: string): ScanErrorKind {
  return KIND_BY_CODE[code] ?? "general";
}

export class ScanClientError extends Error {
  readonly code: string;
  readonly kind: ScanErrorKind;
  readonly retryAfterSeconds: number | undefined;

  constructor(message: string, code = "CLIENT_ERROR", retryAfterSeconds?: number) {
    super(message);
    this.name = "ScanClientError";
    this.code = code;
    this.kind = kindForCode(code);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A little longer than the server's own deadline, so the server answers first. */
const CLIENT_TIMEOUT_MS = 90_000;

function timeoutClientError(): ScanClientError {
  return new ScanClientError("The analysis took too long and was stopped. Try a shorter input or try again.", "TIMEOUT");
}

function errorFromPayload(payload: unknown, retryAfter: string | null): ScanClientError {
  const parsed = ScanErrorResponseSchema.safeParse(payload);
  const seconds = retryAfter !== null && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) : undefined;
  if (parsed.success) return new ScanClientError(parsed.data.error.message, parsed.data.error.code, seconds);
  return new ScanClientError("The server could not process your request.", "HTTP_ERROR", seconds);
}

function resultFromPayload(payload: unknown): ScanResult {
  const parsed = ScanResultSchema.safeParse(payload);
  if (!parsed.success) throw new ScanClientError("The server returned an unexpected response.", "INVALID_RESPONSE");
  return parsed.data;
}

async function postJson(path: string, body: unknown, signal?: AbortSignal): Promise<ScanResult> {
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: combined,
    });
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) throw timeoutClientError();
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ScanClientError("Could not reach the server. Check your connection and try again.", "NETWORK_ERROR");
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw errorFromPayload(payload, response.headers.get("Retry-After"));
  return resultFromPayload(payload);
}

/** Text detection: POST /api/analyze */
export function requestTextScan(text: string, signal?: AbortSignal): Promise<ScanResult> {
  return postJson("/api/analyze", { text }, signal);
}

/** URL detection: POST /api/check-url */
export function requestUrlScan(url: string, signal?: AbortSignal): Promise<ScanResult> {
  return postJson("/api/check-url", { url }, signal);
}

export interface ImageScanOptions {
  signal?: AbortSignal;
  /** 0-100 while the file is being sent. */
  onUploadProgress?: (percent: number) => void;
  /** Called once the whole file has reached the server (analysis starts). */
  onUploadComplete?: () => void;
}

/** Image detection: POST /api/analyze-image. Uses XHR because fetch cannot report upload progress. */
export function requestImageScan(file: File, options: ImageScanOptions = {}): Promise<ScanResult> {
  return new Promise<ScanResult>((resolve, reject) => {
    const { signal } = options;
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/analyze-image");
    xhr.timeout = CLIENT_TIMEOUT_MS;

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onUploadProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.upload.onload = () => options.onUploadComplete?.();

    xhr.onload = () => {
      cleanup();
      let payload: unknown = null;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // handled below
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(errorFromPayload(payload, xhr.getResponseHeader("Retry-After")));
        return;
      }
      try {
        resolve(resultFromPayload(payload));
      } catch (error) {
        reject(error);
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new ScanClientError("Could not reach the server. Check your connection and try again.", "NETWORK_ERROR"));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(timeoutClientError());
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };

    const form = new FormData();
    form.append(IMAGE_FIELD_NAME, file, file.name);
    xhr.send(form);
  });
}

export type ScanSubmission = { kind: "text"; text: string } | { kind: "image"; file: File };

/** Sends a submission to the right endpoint: image, URL or message. */
export function submitScan(submission: ScanSubmission, options: ImageScanOptions = {}): Promise<ScanResult> {
  if (submission.kind === "image") return requestImageScan(submission.file, options);
  const { type, value } = classifyInput(submission.text);
  return type === "url" ? requestUrlScan(value, options.signal) : requestTextScan(submission.text, options.signal);
}
