export type ScanErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_URL"
  | "INVALID_IMAGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "CONFIGURATION_ERROR"
  | "AI_UNAVAILABLE"
  | "AI_INVALID_RESPONSE"
  | "AI_BUSY"
  | "GEMINI_RPM_LIMIT"
  | "GEMINI_RPD_LIMIT"
  | "GEMINI_QUEUE_FULL"
  | "GEMINI_QUEUE_TIMEOUT"
  | "TIMEOUT"
  | "INTERNAL_ERROR";

export interface ScanErrorOptions {
  /** Seconds the client should wait before retrying (sent as Retry-After). */
  retryAfterSeconds?: number;
}

/** Error with a code and HTTP status that is safe to show to the user. */
export class ScanError extends Error {
  readonly code: ScanErrorCode;
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: ScanErrorCode, message: string, status: number, options: ScanErrorOptions = {}) {
    super(message);
    this.name = "ScanError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function timeoutError(): ScanError {
  return new ScanError(
    "TIMEOUT",
    "The analysis took too long and was stopped. Try a shorter input or try again.",
    504,
  );
}
